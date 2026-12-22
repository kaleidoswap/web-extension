// Client for the kaleidoswap.me Lightning Address registry.
//
// Lives in the background context: the Spark wallet's identity key (used to
// sign the claim) never crosses into the popup. The signed claim message
// format is the canonical `kaleidoswap-me:<action>:<name>:<sparkAddress>:<ts>`
// the Worker's auth.ts expects (ECDSA secp256k1 via SparkWallet's
// `signMessageWithIdentityKey`).

import { sparkClientManager } from "@/protocols/spark/client-manager";
import { log } from "@/lib/log";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

export const KALEIDOSWAP_ME_BASE_URL = "https://kaleidoswap.me";
export const KALEIDOSWAP_ME_DOMAIN = "kaleidoswap.me";

const HANDLE_STORAGE_KEY = STORAGE_KEYS.KALEIDOSWAP_ME_HANDLE;

export interface AvailabilityResponse {
  available: boolean;
  valid: boolean;
  error?: string;
  record?: {
    name: string;
    lightningAddress: string;
    sparkAddress: string;
    nostrPubkey: string | null;
  };
}

export interface ClaimResult {
  ok: boolean;
  lightningAddress?: string;
  error?: string;
}

export { isStoredHandle, type StoredHandle } from "@/lib/kaleidoswap-me-types";
import { isStoredHandle, type StoredHandle } from "@/lib/kaleidoswap-me-types";

function normalizeName(name: string): string {
  return name.trim().toLowerCase();
}

export async function checkName(name: string): Promise<AvailabilityResponse> {
  const normalized = normalizeName(name);
  try {
    const res = await fetch(
      `${KALEIDOSWAP_ME_BASE_URL}/v1/names/${encodeURIComponent(normalized)}`,
    );
    if (!res.ok) {
      return { available: false, valid: false, error: `HTTP ${res.status}` };
    }
    const ct = res.headers.get("content-type") ?? "";
    if (!ct.includes("application/json")) {
      return { available: false, valid: false, error: "Registry returned non-JSON" };
    }
    return (await res.json()) as AvailabilityResponse;
  } catch (err) {
    return {
      available: false,
      valid: false,
      error: err instanceof Error ? err.message : "Network error",
    };
  }
}

export async function claimHandle(params: {
  name: string;
  nostrPubkey?: string;
}): Promise<ClaimResult> {
  let wallet;
  try {
    wallet = sparkClientManager.getWallet();
  } catch {
    return { ok: false, error: "Spark wallet is not connected — unlock first" };
  }

  const name = normalizeName(params.name);
  const sparkAddress = (await wallet.getSparkAddress()) as string;
  const identityPubkey = await wallet.getIdentityPublicKey();
  const timestamp = Date.now();
  const message = `kaleidoswap-me:register:${name}:${sparkAddress}:${timestamp}`;
  const signature = await wallet.signMessageWithIdentityKey(message);

  const body = {
    name,
    sparkAddress,
    identityPubkey,
    nostrPubkey: params.nostrPubkey,
    timestamp,
    signature,
  };

  const res = await fetch(`${KALEIDOSWAP_ME_BASE_URL}/v1/names`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as { ok?: boolean; lightningAddress?: string; error?: string };

  if (!res.ok || !json.ok || !json.lightningAddress) {
    log.warn("[kaleidoswap-me] claim failed", { status: res.status, json });
    return { ok: false, error: json.error ?? `HTTP ${res.status}` };
  }

  await chrome.storage.local.set({
    [HANDLE_STORAGE_KEY]: {
      name,
      lightningAddress: json.lightningAddress,
      sparkAddress,
      claimedAt: timestamp,
      access: "owner",
      nostrPubkey: params.nostrPubkey ?? null,
    } satisfies StoredHandle,
  });

  return { ok: true, lightningAddress: json.lightningAddress };
}

export async function getStoredHandle(): Promise<StoredHandle | null> {
  const data = await chrome.storage.local.get([HANDLE_STORAGE_KEY]);
  const value = data[HANDLE_STORAGE_KEY];
  return isStoredHandle(value) ? value : null;
}

export interface ReleaseResult {
  ok: boolean;
  error?: string;
}

/**
 * Releases the claimed handle so the wallet can claim a different name. The
 * registry deletes the row (frees both the name PK and the identity_pubkey
 * UNIQUE index). Owner-signed with the same identity key that claimed it.
 */
export async function releaseHandle(): Promise<ReleaseResult> {
  const stored = await getStoredHandle();
  if (!stored) return { ok: false, error: "No handle claimed" };
  if (stored.access === "target") {
    return { ok: false, error: "This wallet receives payments but does not own the handle" };
  }

  let wallet;
  try {
    wallet = sparkClientManager.getWallet();
  } catch {
    return { ok: false, error: "Spark wallet is not connected — unlock first" };
  }

  const identityPubkey = await wallet.getIdentityPublicKey();
  const timestamp = Date.now();
  // Signed payload must match the server-side canonical message, which uses
  // the *stored* sparkAddress (so the client can't lie about it).
  const message = `kaleidoswap-me:release:${stored.name}:${stored.sparkAddress}:${timestamp}`;
  const signature = await wallet.signMessageWithIdentityKey(message);

  const res = await fetch(
    `${KALEIDOSWAP_ME_BASE_URL}/v1/names/${encodeURIComponent(stored.name)}`,
    {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identityPubkey, timestamp, signature }),
    },
  );
  const json = (await res.json()) as { ok?: boolean; error?: string };
  if (!res.ok || !json.ok) {
    log.warn("[kaleidoswap-me] release failed", { status: res.status, json });
    return { ok: false, error: json.error ?? `HTTP ${res.status}` };
  }

  await chrome.storage.local.remove([HANDLE_STORAGE_KEY]);
  return { ok: true };
}

export interface RefreshResult {
  ok: boolean;
  updated: boolean;
  error?: string;
  sparkAddress?: string;
}

/**
 * Re-syncs the registry's target Spark address with this wallet's current
 * Spark address. No-op when they already match (the mnemonic-derived address
 * should normally be stable). Owner-signs the update with the identity key.
 */
export async function refreshTarget(): Promise<RefreshResult> {
  const stored = await getStoredHandle();
  if (!stored) return { ok: false, updated: false, error: "No handle claimed" };
  if (stored.access === "target") {
    return {
      ok: false,
      updated: false,
      error: "This wallet receives payments but does not own the handle",
    };
  }

  let wallet;
  try {
    wallet = sparkClientManager.getWallet();
  } catch {
    return { ok: false, updated: false, error: "Spark wallet is not connected — unlock first" };
  }

  const sparkAddress = (await wallet.getSparkAddress()) as string;
  const identityPubkey = await wallet.getIdentityPublicKey();

  if (sparkAddress === stored.sparkAddress) {
    return { ok: true, updated: false, sparkAddress };
  }

  const timestamp = Date.now();
  const message = `kaleidoswap-me:update:${stored.name}:${sparkAddress}:${timestamp}`;
  const signature = await wallet.signMessageWithIdentityKey(message);

  const res = await fetch(
    `${KALEIDOSWAP_ME_BASE_URL}/v1/names/${encodeURIComponent(stored.name)}/target`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: stored.name,
        sparkAddress,
        identityPubkey,
        timestamp,
        signature,
      }),
    },
  );
  const json = (await res.json()) as { ok?: boolean; error?: string };
  if (!res.ok || !json.ok) {
    log.warn("[kaleidoswap-me] refresh failed", { status: res.status, json });
    return { ok: false, updated: false, error: json.error ?? `HTTP ${res.status}` };
  }

  await chrome.storage.local.set({
    [HANDLE_STORAGE_KEY]: { ...stored, sparkAddress, claimedAt: timestamp } satisfies StoredHandle,
  });
  return { ok: true, updated: true, sparkAddress };
}

/**
 * Find and locally link the Lightning address associated with this wallet.
 * Owner identity is authoritative and checked first. If it has no record, the
 * public Spark payment target is checked as a migration fallback for wallets
 * whose derivation scheme changed while registry ownership stayed legacy.
 *
 * Both lookups return only public registry data. A target-linked handle can
 * receive payments but cannot perform owner-signed update or release actions.
 */
export async function lookupHandleByIdentity(): Promise<StoredHandle | null> {
  const existingStored = await getStoredHandle();
  let wallet;
  try {
    wallet = sparkClientManager.getWallet();
  } catch {
    return existingStored; // Wallet manager may still be finishing connection.
  }

  let identityPubkey: string;
  let sparkAddress: string;
  try {
    [identityPubkey, sparkAddress] = await Promise.all([
      wallet.getIdentityPublicKey(),
      wallet.getSparkAddress() as Promise<string>,
    ]);
  } catch {
    return existingStored;
  }

  try {
    type LookupResult =
      | { status: "found"; record: NonNullable<AvailabilityResponse["record"]> }
      | { status: "miss" }
      | { status: "error" };

    const fetchRecord = async (path: string): Promise<LookupResult> => {
      const res = await fetch(`${KALEIDOSWAP_ME_BASE_URL}${path}`);
      if (res.status === 404) return { status: "miss" };
      if (!res.ok) return { status: "error" };
      const ct = res.headers.get("content-type") ?? "";
      if (!ct.includes("application/json")) return { status: "error" };
      const json = (await res.json()) as { record?: AvailabilityResponse["record"] };
      return json.record ? { status: "found", record: json.record } : { status: "error" };
    };

    let access: NonNullable<StoredHandle["access"]> = "owner";
    const identityLookup = await fetchRecord(`/v1/identity/${encodeURIComponent(identityPubkey)}`);
    if (identityLookup.status === "error") return existingStored;

    let rec = identityLookup.status === "found" ? identityLookup.record : null;
    if (identityLookup.status === "miss") {
      access = "target";
      const targetLookup = await fetchRecord(`/v1/target/${encodeURIComponent(sparkAddress)}`);
      if (targetLookup.status === "error") return existingStored;
      rec = targetLookup.status === "found" ? targetLookup.record : null;
    }

    if (
      !rec?.name ||
      !rec.lightningAddress ||
      (access === "target" && rec.sparkAddress !== sparkAddress)
    ) {
      await chrome.storage.local.remove([HANDLE_STORAGE_KEY]);
      return null;
    }

    const stored: StoredHandle = {
      name: rec.name,
      lightningAddress: rec.lightningAddress,
      sparkAddress: rec.sparkAddress,
      claimedAt: Date.now(),
      access,
      nostrPubkey: rec.nostrPubkey ?? null,
      // Keep a known mismatch until a sync clears it.
      ...(existingStored?.nostrStale &&
      existingStored.name === rec.name &&
      existingStored.nostrPubkey === (rec.nostrPubkey ?? null)
        ? { nostrStale: true }
        : {}),
    };
    await chrome.storage.local.set({ [HANDLE_STORAGE_KEY]: stored });
    log.info("[kaleidoswap-me] linked existing handle automatically", {
      name: rec.name,
      access,
    });
    return stored;
  } catch (err) {
    log.debug("[kaleidoswap-me] automatic handle lookup failed", err);
    return existingStored;
  }
}

export interface NostrSyncResult {
  ok: boolean;
  /** The registry now points the NIP-05 record at `nostrPubkey`. */
  updated: boolean;
  /** The NIP-05 record still points at a previous Nostr key. */
  stale: boolean;
  error?: string;
}

/**
 * Point the handle's NIP-05 record at the wallet's current Nostr identity
 * after the user imports, replaces or removes it. The registry's owner-signed
 * update (POST /v1/names/:name/target) can set a new Nostr key but cannot
 * clear one, so after a removal (`nostrPubkey` null) the record is only marked
 * stale for the handle screen to show. A failed update is marked stale too.
 */
export async function syncHandleNostrPubkey(nostrPubkey: string | null): Promise<NostrSyncResult> {
  const stored = await getStoredHandle();
  // No handle, or one registered without a Nostr key: no NIP-05 record to move.
  if (!stored || stored.nostrPubkey === null) return { ok: true, updated: false, stale: false };
  // Undefined: saved before this field, so the registered key is unknown.
  if (stored.nostrPubkey === nostrPubkey) {
    if (stored.nostrStale) await saveHandle({ ...stored, nostrStale: false });
    return { ok: true, updated: false, stale: false };
  }
  const markStale = async (error?: string): Promise<NostrSyncResult> => {
    await saveHandle({ ...stored, nostrStale: true });
    return { ok: !error, updated: false, stale: true, ...(error ? { error } : {}) };
  };
  if (nostrPubkey === null) return markStale();
  if (stored.access === "target") {
    return markStale("This wallet receives payments but does not own the handle");
  }

  let wallet;
  try {
    wallet = sparkClientManager.getWallet();
  } catch {
    return markStale("Spark wallet is not connected — unlock first");
  }
  try {
    const sparkAddress = (await wallet.getSparkAddress()) as string;
    const identityPubkey = await wallet.getIdentityPublicKey();
    const timestamp = Date.now();
    const message = `kaleidoswap-me:update:${stored.name}:${sparkAddress}:${timestamp}`;
    const signature = await wallet.signMessageWithIdentityKey(message);
    const res = await fetch(
      `${KALEIDOSWAP_ME_BASE_URL}/v1/names/${encodeURIComponent(stored.name)}/target`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: stored.name,
          sparkAddress,
          identityPubkey,
          nostrPubkey,
          timestamp,
          signature,
        }),
      },
    );
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || !json.ok) {
      log.warn("[kaleidoswap-me] nostr update failed", { status: res.status, json });
      return markStale(json.error ?? `HTTP ${res.status}`);
    }
    await saveHandle({ ...stored, sparkAddress, nostrPubkey, nostrStale: false });
    return { ok: true, updated: true, stale: false };
  } catch (err) {
    return markStale(err instanceof Error ? err.message : "Network error");
  }
}

async function saveHandle(handle: StoredHandle): Promise<void> {
  await chrome.storage.local.set({ [HANDLE_STORAGE_KEY]: handle });
}
