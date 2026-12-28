import { decryptData, encryptData, type EncryptedPayload } from "@/lib/wallet/crypto";
import {
  SESSION_WRAP_KEY_ID,
  deleteKey,
  generateSessionWrapKey,
  getKey,
  putKey,
} from "@/lib/wallet/session-key-store";
import { log } from "@/lib/log";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { invalidateDappWalletAuthority } from "./dapp-authority";

let walletMnemonic: string | null = null;
let nostrIdentitySecret: string | null = null;
// The user removed their Nostr account: nothing signs as Nostr until one is added again.
let nostrIdentityRemoved = false;
let walletSessionAuthorizationId: string | null = null;
let isUnlocking = false;

// Ciphertext blob persisted in chrome.storage.session, wrapped by the
// non-extractable CryptoKey in IndexedDB. Replaces the old plaintext key.
const SESSION_BLOB_KEY = "session_mnemonic_ct";
// Legacy plaintext keys — purged on hydrate/clear so an upgrade-in-place
// install never leaves cleartext secrets behind in session storage.
const SESSION_MNEMONIC_KEY = "session_mnemonic";
const LEGACY_ENCRYPTED_KEY = "session_mnemonic_enc";

// Hydration gate. The async message dispatcher awaits ensureSessionHydrated()
// before any handler reads getWalletMnemonic() synchronously, so a cold SW
// start can never serve a request before the in-memory secret is restored.
let hydrated = false;
let hydrationPromise: Promise<void> | null = null;
// Bumped by every cache/clear so an in-flight cacheSession() can tell it lost
// ownership of the session (e.g. a lock cleared it mid-write).
let sessionEpoch = 0;
let cacheEpoch = 0;
let sessionMutations: Promise<void> = Promise.resolve();

function enqueueSessionMutation<T>(mutate: () => Promise<T>): Promise<T> {
  const result = sessionMutations.then(mutate);
  sessionMutations = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export function getWalletMnemonic(): string | null {
  return walletMnemonic;
}

export function setWalletMnemonic(mnemonic: string | null): void {
  if (walletMnemonic !== mnemonic) {
    invalidateWalletSessionAuthorization();
    invalidateDappWalletAuthority();
  }
  walletMnemonic = mnemonic;
}

export function getNostrIdentitySecret(): string | null {
  return nostrIdentitySecret;
}

export function setNostrIdentitySecret(secret: string | null): void {
  if (nostrIdentitySecret !== secret) {
    invalidateWalletSessionAuthorization();
    invalidateDappWalletAuthority();
  }
  nostrIdentitySecret = secret;
}

/** Whether the user removed their Nostr account (no Nostr signing at all). */
export function isNostrIdentityRemovedInSession(): boolean {
  return nostrIdentityRemoved;
}

export function setNostrIdentityRemovedInSession(removed: boolean): void {
  if (nostrIdentityRemoved !== removed) {
    invalidateWalletSessionAuthorization();
    invalidateDappWalletAuthority();
  }
  nostrIdentityRemoved = removed;
}

/** Identifies this exact encrypted unlock session across worker eviction. */
export function getWalletSessionAuthorizationId(): string | null {
  return walletSessionAuthorizationId;
}

export function invalidateWalletSessionAuthorization(): void {
  walletSessionAuthorizationId = null;
}

export function isUnlockingInProgress(): boolean {
  return isUnlocking;
}

export function setUnlockingInProgress(next: boolean): void {
  isUnlocking = next;
}

// Unlock-failure throttle. Cheap defense against an attacker that has reached
// the background message router (compromised popup context, malicious
// extension with messaging permission, etc.) and is trying password guesses in
// a loop. Mirrored to chrome.storage.local so MV3 service-worker eviction
// cannot reset the backoff; the in-memory copy keeps the getter synchronous
// for the unlock hot path, and hydrateUnlockThrottle() reloads it on boot.
const UNLOCK_THROTTLE_AFTER = 5;
const UNLOCK_THROTTLE_MAX_DELAY_MS = 30_000;
let unlockFailures = 0;
let unlockLockedUntil = 0;

// The write still in flight, and whether the last one failed: in both cases the
// in-memory counters are newer than the stored ones.
let unlockThrottleWrite: Promise<void> = Promise.resolve();
let unlockThrottleUnsaved = false;

function persistUnlockThrottle(): void {
  const state = { failures: unlockFailures, lockedUntil: unlockLockedUntil };
  unlockThrottleWrite = (async () => {
    await chrome.storage.local.set({ [STORAGE_KEYS.UNLOCK_THROTTLE]: state });
  })().then(
    () => {
      unlockThrottleUnsaved = false;
    },
    () => {
      /* best-effort: the in-memory copy still throttles this worker */
      unlockThrottleUnsaved = true;
    },
  );
}

/**
 * Reload the persisted throttle: after a service-worker restart, and to count
 * the failures the popup recorded. Never replaces counters this worker has not
 * saved yet, or a guess sent before the write lands would undo the backoff.
 */
export async function hydrateUnlockThrottle(): Promise<void> {
  await unlockThrottleWrite;
  if (unlockThrottleUnsaved) return;
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEYS.UNLOCK_THROTTLE);
    const state = stored[STORAGE_KEYS.UNLOCK_THROTTLE] as
      { failures?: unknown; lockedUntil?: unknown } | undefined;
    if (!state) return;
    if (typeof state.failures === "number" && Number.isFinite(state.failures)) {
      unlockFailures = Math.max(0, Math.floor(state.failures));
    }
    if (typeof state.lockedUntil === "number" && Number.isFinite(state.lockedUntil)) {
      unlockLockedUntil = Math.max(0, state.lockedUntil);
    }
  } catch {
    /* unreadable throttle state — keep the in-memory counters */
  }
}

export function getUnlockBackoffRemainingMs(): number {
  const now = Date.now();
  return unlockLockedUntil > now ? unlockLockedUntil - now : 0;
}

export function recordUnlockFailure(): void {
  unlockFailures += 1;
  if (unlockFailures > UNLOCK_THROTTLE_AFTER) {
    const overshoot = unlockFailures - UNLOCK_THROTTLE_AFTER;
    const delay = Math.min(1000 * 2 ** (overshoot - 1), UNLOCK_THROTTLE_MAX_DELAY_MS);
    unlockLockedUntil = Date.now() + delay;
  }
  persistUnlockThrottle();
}

export function resetUnlockFailures(): void {
  unlockFailures = 0;
  unlockLockedUntil = 0;
  persistUnlockThrottle();
}

export interface SessionSecrets {
  mnemonic: string;
  nostrIdentitySecret?: string | null;
  nostrIdentityRemoved?: boolean;
}

// Serialized shape of the encrypted session blob. Short keys keep it compact.
interface SessionBlob {
  m: string; // wallet mnemonic / funds root secret
  n?: string | null; // optional imported Nostr identity secret
  d?: boolean; // the Nostr account was removed
}

/**
 * Persist the live wallet secrets so they survive a service worker restart
 * within the same browser session — encrypted, never plaintext.
 *
 * The mnemonic and the optional imported Nostr identity are packed into a
 * single JSON blob, encrypted with a non-extractable AES-GCM key kept in
 * IndexedDB (see session-key-store.ts), and only the ciphertext is written to
 * `chrome.storage.session`. Packing both secrets in one blob makes hydration
 * atomic: we can never end up with the mnemonic restored but the identity not,
 * which would silently sign Nostr events with the wrong (derived) key.
 *
 * Also updates the in-memory vars and marks the session hydrated, since the
 * plaintext is in hand at this point.
 *
 * Resolves false (and leaves no secret behind) when the session was cleared or
 * re-cached meanwhile, or when `isCurrent` reports the caller's wallet
 * lifecycle was invalidated by a lock/reset during one of the awaits.
 */
export async function cacheSession(
  secrets: SessionSecrets,
  isCurrent: () => boolean = () => true,
): Promise<boolean> {
  const epoch = ++sessionEpoch;
  invalidateWalletSessionAuthorization();
  invalidateDappWalletAuthority();
  cacheEpoch += 1;
  walletMnemonic = secrets.mnemonic;
  nostrIdentitySecret = secrets.nostrIdentitySecret ?? null;
  nostrIdentityRemoved = secrets.nostrIdentityRemoved === true;
  const owned = () => epoch === sessionEpoch;
  const stillValid = () => owned() && isCurrent();

  let authorizationId: string | undefined;
  try {
    authorizationId = await enqueueSessionMutation(async () => {
      if (!stillValid()) return;
      let key = await getKey(SESSION_WRAP_KEY_ID);
      if (!stillValid()) return;
      if (!key) {
        key = await generateSessionWrapKey();
        if (!stillValid()) return;
        await putKey(SESSION_WRAP_KEY_ID, key);
      }
      const blob: SessionBlob = {
        m: secrets.mnemonic,
        n: secrets.nostrIdentitySecret ?? null,
        ...(secrets.nostrIdentityRemoved ? { d: true } : {}),
      };
      const ciphertext = await encryptData(JSON.stringify(blob), key);
      if (!stillValid()) return;
      await chrome.storage.session.set({ [SESSION_BLOB_KEY]: ciphertext });
      if (!stillValid()) return;
      // Publish the new cache before removing a prior lock's durable tombstone.
      await chrome.storage.local.remove(STORAGE_KEYS.WALLET_SESSION_LOCKED);
      return ciphertext.iv;
    });
  } catch (error) {
    if (owned()) {
      await clearWalletSession().catch((revocationError) =>
        log.error("[Session] Failed to revoke an incomplete cache:", revocationError),
      );
    }
    throw error;
  }
  if (!authorizationId || !stillValid()) {
    if (owned()) await clearWalletSession();
    return false;
  }
  // AES-GCM already generates a fresh, opaque identifier on every cache write.
  walletSessionAuthorizationId = authorizationId;
  hydrated = true;
  return true;
}

/**
 * Monotonic count of cacheSession() calls. Lets lock teardown tell whether a
 * fresh unlock established a session after it, without relying on whether a
 * mnemonic happens to be in memory.
 */
export function getSessionCacheEpoch(): number {
  return cacheEpoch;
}

/**
 * Idempotent hydration gate. On a cold SW start, decrypts the session blob
 * back into the in-memory vars. Concurrent callers share one in-flight
 * promise; resolves immediately once hydrated (or when locked / never
 * unlocked). Fail-closed: any decrypt/parse error wipes the session.
 */
export async function ensureSessionHydrated(): Promise<void> {
  if (hydrated) return;
  if (!hydrationPromise) {
    hydrationPromise = doHydrate().finally(() => {
      hydrationPromise = null;
    });
  }
  return hydrationPromise;
}

async function doHydrate(): Promise<void> {
  // Unlock already ran in this SW lifetime — in-memory is authoritative.
  if (walletMnemonic) {
    hydrated = true;
    return;
  }
  const epoch = sessionEpoch;
  try {
    const lockState = await chrome.storage.local.get(STORAGE_KEYS.WALLET_SESSION_LOCKED);
    if (epoch !== sessionEpoch) return;
    if (lockState[STORAGE_KEYS.WALLET_SESSION_LOCKED] !== undefined) {
      hydrated = true;
      return;
    }
    const [key, stored] = await Promise.all([
      getKey(SESSION_WRAP_KEY_ID),
      chrome.storage.session.get(SESSION_BLOB_KEY),
    ]);
    const ciphertext = stored[SESSION_BLOB_KEY] as EncryptedPayload | undefined;
    if (key && ciphertext) {
      const blob = JSON.parse(await decryptData(ciphertext, key)) as SessionBlob;
      if (epoch !== sessionEpoch) return;
      walletMnemonic = blob.m ?? null;
      nostrIdentitySecret = blob.n ?? null;
      nostrIdentityRemoved = blob.d === true;
      walletSessionAuthorizationId = walletMnemonic ? ciphertext.iv : null;
    }
    if (epoch === sessionEpoch) hydrated = true;
  } catch {
    // An unreadable lock marker or cache requires an explicit unlock.
    if (epoch === sessionEpoch) {
      await clearWalletSession().catch((error) =>
        log.error("[Session] Failed to revoke an unreadable cache:", error),
      );
    }
  }
}

/**
 * Async accessor used by lifecycle/reconnect fallbacks
 * (`walletMnemonic ?? await getSessionMnemonic()`). Hydrates on demand, then
 * returns the in-memory secret.
 */
export async function getSessionMnemonic(): Promise<string | null> {
  await ensureSessionHydrated();
  return walletMnemonic;
}

/**
 * On SW startup, pull the previously-cached secrets back into memory so the
 * wallet can reconnect protocols without prompting for the password. Purges
 * any legacy plaintext keys left by an older build.
 */
export async function restoreWalletMnemonicFromSession(): Promise<string | null> {
  await chrome.storage.session.remove([SESSION_MNEMONIC_KEY, LEGACY_ENCRYPTED_KEY]).catch(() => {});
  await ensureSessionHydrated();
  return walletMnemonic;
}

export async function clearWalletSession(): Promise<void> {
  invalidateDappWalletAuthority();
  sessionEpoch += 1;
  invalidateWalletSessionAuthorization();
  walletMnemonic = null;
  nostrIdentitySecret = null;
  nostrIdentityRemoved = false;
  // A lock is authoritative in this worker even if all persistence fails.
  hydrated = true;
  await enqueueSessionMutation(async () => {
    const sessionKeys = [SESSION_BLOB_KEY, SESSION_MNEMONIC_KEY, LEGACY_ENCRYPTED_KEY];
    const results = await Promise.allSettled([
      (async () => {
        await chrome.storage.local.set({ [STORAGE_KEYS.WALLET_SESSION_LOCKED]: true });
        const stored = await chrome.storage.local.get(STORAGE_KEYS.WALLET_SESSION_LOCKED);
        return stored[STORAGE_KEYS.WALLET_SESSION_LOCKED] === true;
      })(),
      (async () => {
        await chrome.storage.session.remove(sessionKeys);
        const stored = await chrome.storage.session.get(sessionKeys);
        return sessionKeys.every((key) => stored[key] === undefined);
      })(),
      (async () => {
        await deleteKey(SESSION_WRAP_KEY_ID);
        return (await getKey(SESSION_WRAP_KEY_ID)) === null;
      })(),
    ]);
    const verified = results.filter((result) => result.status === "fulfilled" && result.value);
    if (verified.length === 0) {
      throw new Error("Failed to durably revoke the wallet session");
    }
    if (verified.length < results.length) {
      log.warn("[Session] Wallet session revoked with incomplete cache cleanup");
    }
  });
}
