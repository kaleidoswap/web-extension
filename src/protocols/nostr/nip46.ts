import { signingEvent } from "./signing-event";
import { log } from "@/lib/log";
import { CONFIRMATION_EXPIRY_MS } from "@/lib/config";
import { isConfirmationExpired } from "@/lib/confirmation-timing";
import { getWalletSessionAuthorizationId } from "@/background/session";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import {
  assertDappAuthorityCurrent,
  getDappOriginAuthority,
  getDappWalletAuthority,
  type DappAuthority,
  type RunWithDappAuthority,
} from "@/background/dapp-authority";
import { createSerialQueue } from "@/lib/runtime/serial-queue";
import { resolveNostrKeysFromWalletSecret, DEFAULT_NOSTR_RELAYS } from "./nostr";
import {
  isFreshHttpAuthTimestamp,
  NOSTR_HTTP_AUTH_KIND,
  readHttpAuthTags,
  type NostrHttpAuthTarget,
} from "./http-auth";
import { connectRelay, type NwcRelay } from "./nwc";
import {
  persistNip46Pending,
  takeNip46Pending,
  removeNip46Pending,
  clearNip46Pending,
  pruneNip46Pending,
} from "./nip46-pending-store";
import {
  approveWebAppOrigin,
  revokeWebAppOrigin,
  isBlockedWebAppOrigin,
  getNostrConsentDecision,
  getOriginPermission,
  grantNostrConsent,
} from "@/background/permission-store";
import type { NostrConsentOp } from "@/background/permission-store";
import { encrypt as nip04Encrypt, decrypt as nip04Decrypt } from "nostr-tools/nip04";
import {
  getConversationKey,
  encrypt as nip44Encrypt,
  decrypt as nip44Decrypt,
} from "nostr-tools/nip44";
import { finalizeEvent, generateSecretKey } from "nostr-tools/pure";
import { npubEncode } from "nostr-tools/nip19";
import type { Event } from "nostr-tools/core";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";

// NIP-46 Nostr Connect (a.k.a. nsecBunker / remote signing) — signer side.
//
// We act as the *remote signer* that holds the user's Nostr key. A client app
// connects over a relay and asks us to sign events / encrypt-decrypt on the
// user's behalf. Per NIP-46, connection strings are directional:
//   - bunker://       — SIGNER-generated. We mint the secret, pick the relay,
//                       and hand the client this URI. This is the flow we issue.
//   - nostrconnect:// — CLIENT-generated. The *client* mints the secret+relay
//                       and the signer consumes that URI. The wallet must never
//                       generate or display one of these; accepting a
//                       client-provided nostrconnect URI is not implemented yet.
// Each inbound signing request surfaces the same confirmation popup as NIP-07.
//
// Spec: https://github.com/nostr-protocol/nips/blob/master/46.md
//
// Transport: kind-24133 events, NIP-44 encrypted, p-tagged to the recipient.
// We reuse the NWC relay client (connectRelay).
//
// Clients: the bunker:// secret is single-use. A new client that presents it
// is shown to the user for approval; once approved, the secret is replaced by
// a fresh one for the next client. Only approved clients are served.
//
// MV3 durability: the listener is (re)started from a chrome.alarms watchdog
// (see startNip46HealthAlarm) rather than a setTimeout chain, because the
// service worker — and any setTimeout with it — can be evicted at any time.
// In-flight requests awaiting user approval are persisted (nip46-pending-store)
// so a reply can still be published after an eviction.

const NIP46_KIND = 24133;

/**
 * Clock-skew grace (seconds) subtracted from the subscription `since` bound so
 * a legitimate request whose signer clock lags ours isn't filtered out by the
 * relay. Kept small — replays inside this window are still caught by the
 * per-event-id dedup guard.
 */
const NIP46_SINCE_GRACE_SECONDS = 120;

/**
 * Pseudo-origin key for a NIP-46 bunker client's standing Nostr consent.
 * Bunker clients are relay-addressed pubkeys, not browser origins, but the
 * permission store is generic on its string key — reusing it gives an
 * authorized bunker client the same "remember this" treatment a NIP-07 dApp
 * origin gets, instead of re-prompting on every single request forever.
 */
export function bunkerConsentOrigin(clientPubkey: string): string {
  return `nip46:${clientPubkey}`;
}

/** chrome.alarms name for the relay-connection + pending-request watchdog. */
export const NIP46_HEALTH_ALARM = "nip46Health";
const NIP46_HEALTH_INTERVAL_MINUTES = 1;

export interface Nip46ClientInfo {
  /** Name the client sent with `connect`, if any. Shown next to its npub. */
  name?: string;
  connectedAt: number;
}

export interface Nip46Session {
  /** The signer pubkey clients address — the user's Nostr identity pubkey. */
  signerPubkey: string;
  relay: string;
  /**
   * Session token: identifies the session (see getBunkerSessionId) and never
   * changes. Sessions saved before `connectSecret` existed also used it as the
   * connection secret.
   */
  secret: string;
  /**
   * Single-use secret for the next new client, embedded in the bunker URI.
   * Replaced as soon as a client that presented it is approved.
   */
  connectSecret?: string;
  createdAt: number;
  /** Client pubkeys the user approved on `connect`. */
  authorizedClients: string[];
  /** Display details of approved clients, keyed by client pubkey. */
  clients?: Record<string, Nip46ClientInfo>;
  /** Retained until all client consent has been durably revoked. */
  revocationPending?: true;
}

export interface Nip46ClientView {
  pubkey: string;
  npub: string;
  name?: string;
  connectedAt?: number;
}

export interface Nip46SessionView {
  signerPubkey: string;
  relay: string;
  createdAt: number;
  connected: boolean;
  authorizedClients: number;
  /** Public identifiers of clients that completed the NIP-46 connect handshake. */
  authorizedClientPubkeys: string[];
  /** Approved clients with their display details, for per-client revoke. */
  clients: Nip46ClientView[];
  /**
   * Always "bunker": per NIP-46 the signer only issues bunker:// strings
   * (nostrconnect:// is client-generated). Kept for client-side type compat.
   */
  flow: "bunker";
  /** The signer-issued `bunker://` connection URI to share. */
  connectionUri: string;
  /** @deprecated use connectionUri — kept for existing callers. */
  bunkerUri: string;
}

interface BunkerConfirmationData {
  type: string;
  domain: string;
  params: Record<string, unknown> & { httpAuth?: NostrHttpAuthTarget };
}

type ShowConfirmation = (
  data: BunkerConfirmationData,
  /**
   * Invoked with the generated confirmation requestId before the approval
   * popup opens. The signer uses it to persist the in-flight request so the
   * reply survives a service-worker eviction during the approval wait.
   */
  onCreated?: (requestId: string) => void | Promise<void>,
  authority?: DappAuthority,
) => Promise<{ approved: boolean; data?: Record<string, unknown> }>;

type GetWalletSecret = () => string | null;

interface ActiveSigner {
  relay: NwcRelay;
  unsubscribe: () => void;
  closed: boolean;
  sessionId: string;
}

let activeSigner: ActiveSigner | null = null;
let lifecycleEpoch = 0;
let revokingSessionId: string | null = null;
const withSessionMutation = createSerialQueue();

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function buildBunkerUri(
  session: Pick<Nip46Session, "signerPubkey" | "relay" | "secret" | "connectSecret">,
): string {
  return `bunker://${session.signerPubkey}?relay=${encodeURIComponent(session.relay)}&secret=${currentConnectSecret(session)}`;
}

/** The secret a new client must present on `connect`. */
function currentConnectSecret(session: Pick<Nip46Session, "secret" | "connectSecret">): string {
  return session.connectSecret ?? session.secret;
}

function newRandomToken(): string {
  return bytesToHex(generateSecretKey()).slice(0, 32);
}

/** Close the session durably before attempting permission-store cleanup. */
const consentRevocations = new Set<string>();

async function revokeSession(session: Nip46Session): Promise<void> {
  revokingSessionId = getBunkerSessionId(session);
  await nip46Close();
  try {
    await chrome.storage.local.remove(STORAGE_KEYS.NIP46_SESSION);
  } catch (error) {
    if (!session.revocationPending) {
      await chrome.storage.local.set({
        [STORAGE_KEYS.NIP46_SESSION]: { ...session, revocationPending: true },
      });
    }
    startNip46HealthAlarm();
    throw error;
  }
  revokingSessionId = null;
  await retryConsentRevocation(session.authorizedClients);
}

async function retryConsentRevocation(extraClients: string[] = []): Promise<boolean> {
  const key = STORAGE_KEYS.NIP46_REVOCATIONS;
  let pending: string[] = [];
  try {
    const stored = (await chrome.storage.local.get(key))[key];
    if (Array.isArray(stored)) pending = stored.filter((entry) => typeof entry === "string");
  } catch {
    log.warn("[NIP-46] Could not load pending consent removals");
  }
  const configured = await readConfiguredSession().catch(() => undefined);
  const currentClients = configured?.revocationPending ? [] : (configured?.authorizedClients ?? []);
  const remaining = new Set([...consentRevocations, ...extraClients]);
  for (const client of pending) remaining.add(client);
  if (!remaining.size) return false;
  for (const client of remaining) {
    try {
      if (configured !== undefined && !currentClients.includes(client)) {
        await revokeWebAppOrigin(bunkerConsentOrigin(client));
      } else if (configured === undefined) {
        continue;
      }
      remaining.delete(client);
    } catch {
      log.warn("[NIP-46] Consent removal will be retried");
    }
  }
  consentRevocations.clear();
  for (const client of remaining) consentRevocations.add(client);
  try {
    if (remaining.size) await chrome.storage.local.set({ [key]: [...remaining] });
    else await chrome.storage.local.remove(key);
  } catch {
    log.warn("[NIP-46] Could not update pending consent removals");
  }
  if (remaining.size) startNip46HealthAlarm();
  return remaining.size > 0;
}

function retryRevocations(): Promise<boolean> {
  return withSessionMutation(async () => {
    const configured = await readConfiguredSession();
    if (configured?.revocationPending) await revokeSession(configured);
    return retryConsentRevocation();
  }).catch(() => true);
}

/**
 * Generate (or replace) a `bunker://` session and start listening. Requires the
 * wallet to be unlocked so the signer pubkey can be derived. Returns the
 * `bunker://` URI to share with a client app.
 *
 * Note: per NIP-46 the signer only ever issues `bunker://` strings —
 * `nostrconnect://` URIs are client-generated and must not be minted here.
 */
export async function nip46Generate(args: {
  relayUrl?: string;
  getWalletSecret: GetWalletSecret;
  showUserConfirmation: ShowConfirmation;
}): Promise<{ success: boolean; uri: string; session: Nip46SessionView }> {
  const secret = args.getWalletSecret();
  if (!secret) throw new Error("Wallet is locked");
  const keys = resolveNostrKeysFromWalletSecret(secret);

  const relay = normalizeRelayUrl(args.relayUrl || DEFAULT_NOSTR_RELAYS[0]);
  const session = await withSessionMutation(async () => {
    const previousSession = await readConfiguredSession();
    if (previousSession) await revokeSession(previousSession);
    if (args.getWalletSecret() !== secret) throw new Error("Nostr signer changed");

    const replacement: Nip46Session = {
      signerPubkey: keys.publicKey,
      relay,
      secret: newRandomToken(),
      connectSecret: newRandomToken(),
      createdAt: Date.now(),
      authorizedClients: [],
    };
    await chrome.storage.local.set({ [STORAGE_KEYS.NIP46_SESSION]: replacement });
    return replacement;
  });

  if (!(await openSigner(session, args.getWalletSecret, args.showUserConfirmation))) {
    throw new Error("Bunker session changed");
  }
  startNip46HealthAlarm();

  return { success: true, uri: buildBunkerUri(session), session: await toView(session) };
}

/**
 * Stop the bunker listener but keep the saved session (wallet lock).
 * `nip46Restore` reopens it on unlock.
 */
export async function nip46Close(): Promise<void> {
  lifecycleEpoch += 1;
  if (activeSigner) {
    activeSigner.closed = true;
    try {
      activeSigner.unsubscribe();
    } catch {
      /* ignore */
    }
    activeSigner = null;
  }
  stopNip46HealthAlarm();
  await clearNip46Pending().catch((err) =>
    log.warn("[NIP-46] Pending approval cleanup failed:", err),
  );
}

export function nip46Disconnect(): Promise<{ success: boolean }> {
  return withSessionMutation(async () => {
    const session = await readConfiguredSession();
    if (session) await revokeSession(session);
    else await nip46Close();
    return { success: true };
  });
}

/**
 * Wallet lock: end every request and approval started while unlocked, but
 * keep the relay subscription. While locked, a request from an approved client
 * asks the user to unlock first (see handleRequest); nothing is decrypted or
 * signed until then.
 */
export async function nip46Suspend(): Promise<void> {
  lifecycleEpoch += 1;
  await clearNip46Pending().catch((err) =>
    log.warn("[NIP-46] Pending approval cleanup failed:", err),
  );
}

/**
 * Remove one approved client. Its requests stop being served at once, its
 * remembered choices are dropped, and it cannot connect again without the
 * current single-use secret and a new approval.
 */
export function nip46RevokeClient(clientPubkey: string): Promise<{ success: boolean }> {
  return withSessionMutation(async () => {
    const session = await readSession();
    if (!session) return { success: false };
    const { [clientPubkey]: _removed, ...clients } = session.clients ?? {};
    const updated: Nip46Session = {
      ...session,
      authorizedClients: session.authorizedClients.filter((client) => client !== clientPubkey),
      clients,
    };
    await chrome.storage.local.set({ [STORAGE_KEYS.NIP46_SESSION]: updated });
    await retryConsentRevocation([clientPubkey]);
    return { success: true };
  });
}

/** Forget any saved bunker whose URI and standing consent use another signer. */
export async function nip46DisconnectIfSignerChanged(
  getWalletSecret: GetWalletSecret,
): Promise<void> {
  const session = await readSession();
  if (session) await disconnectIfSignerChanged(session, getWalletSecret);
}

async function disconnectIfSignerChanged(
  session: Nip46Session,
  getWalletSecret: GetWalletSecret,
): Promise<boolean> {
  const secret = getWalletSecret();
  if (!secret || resolveNostrKeysFromWalletSecret(secret).publicKey === session.signerPubkey) {
    return false;
  }
  await withSessionMutation(async () => {
    const configured = await readConfiguredSession();
    if (configured && getBunkerSessionId(configured) === getBunkerSessionId(session)) {
      await revokeSession(configured);
    }
  });
  return true;
}

export async function nip46GetSession(): Promise<Nip46SessionView | null> {
  const session = await readSession();
  if (!session) return null;
  return toView(session);
}

/**
 * Re-open the bunker listener on service-worker boot. Safe to call even while
 * locked — the subscription opens and individual sign requests fail until the
 * wallet is unlocked.
 */
let restoreInFlight: Promise<void> | null = null;

export function nip46Restore(args: {
  getWalletSecret: GetWalletSecret;
  showUserConfirmation: ShowConfirmation;
}): Promise<void> {
  // Boot and unlock can both restore; a second concurrent open would leak a subscription.
  restoreInFlight ??= restoreSigner(args).finally(() => {
    restoreInFlight = null;
  });
  return restoreInFlight;
}

async function restoreSigner(args: {
  getWalletSecret: GetWalletSecret;
  showUserConfirmation: ShowConfirmation;
}): Promise<void> {
  if (await retryRevocations()) startNip46HealthAlarm();
  const session = await readSession();
  if (!session || (await disconnectIfSignerChanged(session, args.getWalletSecret))) return;
  // The watchdog alarm is the durable restart mechanism across SW evictions;
  // ensure it exists even if the immediate openSigner below fails.
  startNip46HealthAlarm();
  if (activeSigner) return;
  try {
    await openSigner(session, args.getWalletSecret, args.showUserConfirmation);
  } catch (err) {
    log.warn("[NIP-46] failed to restore signer:", err);
  }
}

// ---------------------------------------------------------------------------
// Listener
// ---------------------------------------------------------------------------

async function openSigner(
  session: Nip46Session,
  getWalletSecret: GetWalletSecret,
  showUserConfirmation: ShowConfirmation,
): Promise<boolean> {
  const openEpoch = lifecycleEpoch;
  const sessionId = getBunkerSessionId(session);
  const relay = await connectRelay(session.relay);
  const configured = await readSession().catch(() => null);
  if (!configured || getBunkerSessionId(configured) !== sessionId || openEpoch !== lifecycleEpoch) {
    relay.close();
    return false;
  }

  if (activeSigner) {
    activeSigner.closed = true;
    try {
      activeSigner.unsubscribe();
    } catch {
      /* ignore */
    }
    activeSigner = null;
  }

  // Only accept events created at/after (roughly) when we start listening.
  // `created_at` is covered by the event signature, so a relay replaying an old
  // captured event cannot backdate it past this bound to slip through.
  // Complements the in-memory per-event-id replay guard in handleRequest, and
  // covers events replayed across a service-worker restart (each restart raises
  // the bound). A grace window absorbs client/signer clock skew so a legitimate
  // fresh request isn't dropped; the in-session dedup still blocks replays
  // inside that window.
  const sinceSeconds = Math.floor(Date.now() / 1000) - NIP46_SINCE_GRACE_SECONDS;
  const sub = relay.subscribe(
    [{ kinds: [NIP46_KIND], "#p": [session.signerPubkey], since: sinceSeconds }],
    {
      async onevent(event: Event) {
        try {
          await handleRequest(event, getWalletSecret, showUserConfirmation, relay);
        } catch (err) {
          log.error("[NIP-46] handler threw:", err);
        }
      },
    },
  );

  const signer: ActiveSigner = {
    relay,
    unsubscribe: () => {
      try {
        sub.close();
      } catch {
        /* ignore */
      }
      try {
        relay.close();
      } catch {
        /* ignore */
      }
    },
    closed: false,
    sessionId,
  };
  activeSigner = signer;
  return true;
}

// ---------------------------------------------------------------------------
// MV3 watchdog (chrome.alarms). setTimeout does not survive service-worker
// eviction; a periodic alarm does.
// ---------------------------------------------------------------------------

export function startNip46HealthAlarm(): void {
  // chrome.alarms deduplicates by name, so this is safe to call repeatedly.
  chrome.alarms.create(NIP46_HEALTH_ALARM, {
    delayInMinutes: NIP46_HEALTH_INTERVAL_MINUTES,
    periodInMinutes: NIP46_HEALTH_INTERVAL_MINUTES,
  });
}

export function stopNip46HealthAlarm(): void {
  chrome.alarms.clear(NIP46_HEALTH_ALARM);
}

/**
 * Watchdog tick: ensure the relay listener is alive, and expire abandoned
 * pending requests. Reconnects (idempotently) whenever the signer is missing or
 * its relay dropped — this is what makes the bunker resilient to SW eviction.
 */
export async function handleNip46HealthAlarm(
  getWalletSecret: GetWalletSecret,
  showUserConfirmation: ShowConfirmation,
): Promise<void> {
  await pruneNip46Pending(CONFIRMATION_EXPIRY_MS).catch(() => {});

  const revocationsPending = await retryRevocations();
  const session = await readSession();
  if (!session) {
    // No session configured — nothing to watch; drop the alarm.
    if (!revocationsPending) stopNip46HealthAlarm();
    return;
  }

  if (await disconnectIfSignerChanged(session, getWalletSecret)) return;

  if (!activeSigner || activeSigner.closed || !activeSigner.relay.connected) {
    log.info("[NIP-46] health alarm: (re)opening signer for", session.relay);
    try {
      await openSigner(session, getWalletSecret, showUserConfirmation);
    } catch (err) {
      log.warn("[NIP-46] health alarm reconnect failed (will retry):", err);
    }
  }
}

// ---------------------------------------------------------------------------
// Request handling
// ---------------------------------------------------------------------------

export interface Nip46Request {
  id: string;
  method: string;
  params: string[];
}

/**
 * A confirmation callback bound to one request. Checks standing per-client
 * consent first (see `bunkerConsentOrigin`) and only persists + prompts when
 * there's no standing decision; records a "remember" response from the popup
 * the same way messages.ts's `confirmNostrOp` does for NIP-07 origins.
 */
export type ConfirmFn = (op: NostrConsentOp, data: BunkerConfirmationData) => Promise<boolean>;

/**
 * Resolve one bunker confirmation: short-circuits on standing per-client
 * consent (see `bunkerConsentOrigin`), otherwise prompts and — on a
 * "remember" response — records the decision the same way messages.ts's
 * `confirmNostrOp` does for NIP-07 origins. Exported standalone (rather than
 * only as a closure inside `handleRequest`) so the consent logic is testable
 * without a relay/event round trip.
 */
export async function resolveBunkerConfirmation(args: {
  consentOrigin: string;
  op: NostrConsentOp;
  data: BunkerConfirmationData;
  showUserConfirmation: ShowConfirmation;
  onCreated?: (requestId: string) => void | Promise<void>;
  signerPubkey?: string;
  sessionId?: string;
  isCurrent?: () => boolean;
}): Promise<boolean> {
  const {
    consentOrigin,
    op,
    data,
    showUserConfirmation,
    onCreated,
    signerPubkey,
    sessionId,
    isCurrent,
  } = args;
  if (isCurrent && !isCurrent()) return false;
  const requiresReview = op.type === "sign" && op.kind === NOSTR_HTTP_AUTH_KIND;
  const decision = await getNostrConsentDecision(consentOrigin, op, signerPubkey, sessionId);
  if (isCurrent && !isCurrent()) return false;
  if (decision === "allow" && !requiresReview) return true;
  if (decision === "deny") return false;

  const { approved, data: responseData } = await showUserConfirmation(data, onCreated);
  if (isCurrent && !isCurrent()) return false;
  if (responseData?.remember === true && !requiresReview) {
    const scope = approved && responseData.rememberScope === "all" ? "all" : "op";
    await grantNostrConsent(consentOrigin, op, scope, {
      action: approved ? "allow" : "deny",
      ttlMs:
        typeof responseData.rememberTtlMs === "number" ? responseData.rememberTtlMs : undefined,
      nip46SignerPubkey: signerPubkey,
      nip46SessionId: sessionId,
      isCurrent,
    });
  }
  return approved && (!isCurrent || isCurrent());
}

// Replay guard. A relay can re-deliver a previously captured (validly signed)
// request event; standing per-client consent would then let that replay be
// serviced silently. Track event ids we've already acted on and drop repeats.
// This in-memory set is the fast path; claimNip46Request below keeps the ids
// of approved clients' requests across a service-worker restart. Exported for
// tests.
const servicedEventIds = new Set<string>();
const SERVICED_EVENT_CAP = 1000;
export function claimNip46EventId(id: string): boolean {
  if (!id) return true; // no id to dedup on — let downstream validation handle it
  if (servicedEventIds.has(id)) return false;
  servicedEventIds.add(id);
  if (servicedEventIds.size > SERVICED_EVENT_CAP) {
    const oldest = servicedEventIds.values().next().value;
    if (oldest !== undefined) servicedEventIds.delete(oldest);
  }
  return true;
}

/** Requests older than this are not served, so a stored claim can expire. */
export const NIP46_REQUEST_MAX_AGE_SECONDS = 10 * 60;
const NIP46_REQUEST_MAX_FUTURE_SECONDS = NIP46_SINCE_GRACE_SECONDS;
const NIP46_REQUEST_CLAIMS_KEY = "nip46RequestClaims";
const MAX_CLAIMS_PER_CLIENT = 1024;
const MAX_CLAIMS = 4096;
const withClaimLedger = createSerialQueue();

/**
 * Record a request event as answered before acting on it, in storage, so a
 * relay re-delivering it after a service-worker restart is not served (or
 * prompted) again. Like the NWC ledger, a full or unwritable ledger refuses
 * the request rather than risk answering it twice.
 */
export function claimNip46Request(event: Event, clientPubkey: string): Promise<boolean> {
  return withClaimLedger(async () => {
    const now = Math.floor(Date.now() / 1000);
    if (
      !Number.isSafeInteger(event.created_at) ||
      event.created_at > now + NIP46_REQUEST_MAX_FUTURE_SECONDS ||
      event.created_at < now - NIP46_REQUEST_MAX_AGE_SECONDS ||
      !event.id
    ) {
      return false;
    }
    const stored = (await chrome.storage.local.get(NIP46_REQUEST_CLAIMS_KEY))[
      NIP46_REQUEST_CLAIMS_KEY
    ];
    const claims: Record<string, number> = {};
    let inScope = 0;
    const scope = `${clientPubkey}:`;
    if (stored && typeof stored === "object" && !Array.isArray(stored)) {
      for (const [key, until] of Object.entries(stored as Record<string, unknown>)) {
        if (typeof until !== "number" || until < now) continue;
        claims[key] = until;
        if (key.startsWith(scope)) inScope += 1;
      }
    }
    const id = `${scope}${event.id}`;
    if (Object.hasOwn(claims, id)) return false;
    if (inScope >= MAX_CLAIMS_PER_CLIENT || Object.keys(claims).length >= MAX_CLAIMS) {
      log.warn("[NIP-46] request ledger is full; refusing request from", clientPubkey);
      return false;
    }
    claims[id] = Math.max(event.created_at, now) + NIP46_REQUEST_MAX_AGE_SECONDS;
    try {
      await chrome.storage.local.set({ [NIP46_REQUEST_CLAIMS_KEY]: claims });
    } catch (err) {
      log.warn("[NIP-46] could not record request; refusing it:", err);
      return false;
    }
    return true;
  }).catch(() => false);
}

/** Short npub for prompts and lists: `npub1abcdefgh…uvwxyz`. */
export function shortNpub(pubkey: string): string {
  try {
    const npub = npubEncode(pubkey);
    return `${npub.slice(0, 13)}…${npub.slice(-6)}`;
  } catch {
    return pubkey.length > 20 ? `${pubkey.slice(0, 10)}…${pubkey.slice(-8)}` : pubkey;
  }
}

/**
 * How prompts name a client: its own name (from connect) next to its short
 * npub, or the npub alone. The name is chosen by the client, so the npub is
 * always shown with it.
 */
export function nip46ClientLabel(clientPubkey: string, name?: string): string {
  const npub = shortNpub(clientPubkey);
  return name ? `${name} (${npub})` : npub;
}

function nip46PromptDomain(clientPubkey: string, name?: string): string {
  return `Nostr Connect: ${nip46ClientLabel(clientPubkey, name)}`;
}

const CLIENT_NAME_MAX_LENGTH = 48;

/** Strip control and bidi characters, collapse whitespace, cap the length. */
function sanitizeClientName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return undefined;
  return cleaned.length > CLIENT_NAME_MAX_LENGTH
    ? `${cleaned.slice(0, CLIENT_NAME_MAX_LENGTH - 1)}…`
    : cleaned;
}

/**
 * Optional client metadata on `connect`. NIP-46 defines params as
 * [remote_signer_pubkey, secret, perms]; some clients also send a JSON object
 * with a `name`. Anything else is ignored.
 */
function readConnectClientName(params: string[]): string | undefined {
  for (const raw of params.slice(2)) {
    if (typeof raw !== "string" || !raw.trimStart().startsWith("{")) continue;
    try {
      const metadata = JSON.parse(raw) as { name?: unknown };
      const name = sanitizeClientName(metadata?.name);
      if (name) return name;
    } catch {
      /* not metadata */
    }
  }
  return undefined;
}

/** Compare secrets without an early exit on the first differing character. */
function secretsEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

/** Exported for tests — the per-relay-event entrypoint, including the
 * block-list and locked-wallet gates that run before any decryption. */
export async function handleRequest(
  event: Event,
  getWalletSecret: GetWalletSecret,
  showUserConfirmation: ShowConfirmation,
  relay: NwcRelay,
): Promise<void> {
  const requestEpoch = lifecycleEpoch;
  const session = await readSession();
  if (!session) return;
  const sessionId = getBunkerSessionId(session);

  const clientPubkey = event.pubkey;

  // The relay subscription filter is {kinds:[24133], "#p":[signerPubkey]} with
  // no `authors` restriction — signerPubkey is the user's real Nostr identity,
  // public in the bunker:// URI (and often elsewhere). Anyone on the relay can
  // publish a kind-24133 event p-tagged to it. We can't verify the sender is
  // legitimate without decrypting the event, which requires the wallet to be
  // unlocked — so an unconditional unlock prompt here would let any relay
  // participant repeatedly pop the user's wallet-password prompt on a locked
  // wallet (prompt-fatigue / phishing), even though nothing about the request
  // has been authenticated yet. `authorizedClients` membership needs no
  // decryption (it's a plain pubkey list), so gate the prompt on it: only a
  // client that already completed `connect` while unlocked may wake the
  // wallet. A brand-new client's first connect attempt while locked is
  // dropped — it retries once the user unlocks normally via the popup.
  if (await isBlockedWebAppOrigin(bunkerConsentOrigin(clientPubkey))) {
    log.warn("[NIP-46] dropping request from blocked client", clientPubkey);
    return;
  }
  const isKnownClient = session.authorizedClients.includes(clientPubkey);

  let secret = getWalletSecret();
  if (!secret) {
    if (!isKnownClient) {
      log.warn("[NIP-46] wallet locked, dropping request from unauthorized client", clientPubkey);
      return;
    }
    const { approved } = await showUserConfirmation({
      type: "UNLOCK_WALLET",
      domain: "Nostr Connect (bunker)",
      params: {
        reason: "nip46",
        clientPubkey,
      },
    });
    if (!approved) {
      log.warn("[NIP-46] unlock denied, cannot service request");
      return;
    }
    secret = getWalletSecret();
    if (!secret) {
      log.warn("[NIP-46] wallet still locked after unlock approval");
      return;
    }
  }
  const keys = resolveNostrKeysFromWalletSecret(secret);
  if (keys.publicKey !== session.signerPubkey) return;
  const signerPriv = hexToBytes(keys.privateKey);

  // Decrypt — NIP-46 uses NIP-44 by default, older clients use NIP-04.
  const decoded = tryDecrypt(signerPriv, clientPubkey, event.content);
  if (!decoded) {
    log.warn("[NIP-46] failed to decrypt request from", clientPubkey);
    return;
  }
  const { plaintext, algo } = decoded;

  let request: Nip46Request;
  try {
    const parsed = JSON.parse(plaintext) as Partial<Nip46Request>;
    request = {
      id: String(parsed.id ?? ""),
      method: String(parsed.method ?? ""),
      params: Array.isArray(parsed.params) ? parsed.params.map((p) => String(p)) : [],
    };
  } catch {
    return;
  }

  // Replay guard: this event decrypted to a valid request. Drop it if we've
  // already serviced this event id — with standing per-client consent, a
  // replayed genuine request would otherwise be re-signed/re-published with no
  // prompt. Checked post-decrypt so a locked-wallet drop or decrypt failure
  // does not consume the id and block a legitimate client retry of the event.
  if (!claimNip46EventId(event.id)) {
    log.warn("[NIP-46] dropping replayed request event", event.id);
    return;
  }

  // Confirmation wrapper: persists the in-flight request (keyed by the
  // confirmation requestId) *before* the popup opens, so a service-worker
  // eviction during the approval wait doesn't strand the reply. On the fast
  // path (this SW survives) we drop that record below so the slow-path
  // completer can't double-publish.
  let pendingConfirmationId: string | null = null;
  const consentOrigin = bunkerConsentOrigin(clientPubkey);
  const walletSessionId = getWalletSessionAuthorizationId();
  const authority: DappAuthority = [
    getDappOriginAuthority(consentOrigin),
    getDappWalletAuthority(),
  ];
  const needsClientApproval = request.method !== "connect" && request.method !== "ping";
  const clientApprovalId = needsClientApproval ? await readClientApprovalId(consentOrigin) : null;
  if (needsClientApproval && !clientApprovalId) return;
  // Approved clients only, so other relay users cannot fill the ledger. A
  // replayed connect or ping changes nothing: the connect secret is single-use.
  if (needsClientApproval && !(await claimNip46Request(event, clientPubkey))) {
    log.warn("[NIP-46] dropping already answered or expired request", event.id);
    return;
  }
  const isCurrent = () =>
    (!needsClientApproval || authority.every((signal) => !signal.aborted)) &&
    requestEpoch === lifecycleEpoch &&
    revokingSessionId !== sessionId &&
    walletSessionId === getWalletSessionAuthorizationId() &&
    secret === getWalletSecret();
  const isLive = async () => {
    const [live, approval] = await Promise.all([
      readSession(),
      readClientApprovalId(consentOrigin),
    ]);
    return (
      isCurrent() &&
      !!live &&
      getBunkerSessionId(live) === sessionId &&
      live.authorizedClients.includes(clientPubkey) &&
      approval === clientApprovalId
    );
  };
  async function runWithAuthority<T>(operation: () => T): Promise<Awaited<T>> {
    if (!(await isLive()) || secret !== getWalletSecret())
      throw new Error("Signer session changed");
    assertDappAuthorityCurrent(authority);
    return await operation();
  }
  const confirm: ConfirmFn = async (op, data) => {
    if (!(await isLive())) return false;
    return resolveBunkerConfirmation({
      consentOrigin,
      op,
      data,
      showUserConfirmation: (prompt, onCreated) =>
        showUserConfirmation(prompt, onCreated, authority),
      signerPubkey: session.signerPubkey,
      sessionId,
      isCurrent,
      onCreated: async (requestId) => {
        if (!walletSessionId || !clientApprovalId || !isCurrent()) return;
        pendingConfirmationId = requestId;
        await persistNip46Pending({
          confirmationRequestId: requestId,
          relay: session.relay,
          clientPubkey,
          algo,
          requestId: request.id,
          method: request.method,
          params: request.params,
          timestamp: Date.now(),
          ...(request.method === "sign_event" ? { eventReviewVersion: 1 as const } : {}),
          httpAuthReview: data.params.httpAuth,
          authority: {
            sessionId,
            signerPubkey: session.signerPubkey,
            walletSessionId,
            clientApprovalId,
          },
        }).catch((err) => log.warn("[NIP-46] Failed to store recoverable approval:", err));
      },
    });
  };

  const approveClient: ApproveClientFn = async ({ clientPubkey: client, name }) => {
    if (!isCurrent()) return false;
    const { approved } = await showUserConfirmation({
      type: "NIP46_CONNECT",
      domain: nip46PromptDomain(client, name),
      params: {
        clientPubkey: client,
        clientNpub: shortNpub(client),
        ...(name ? { clientName: name } : {}),
      },
    });
    return approved && isCurrent();
  };

  let result = "";
  let error = "";
  try {
    result = await dispatch({
      request,
      session,
      clientPubkey,
      keys,
      signerPriv,
      confirm,
      runWithAuthority,
      approveClient,
      isCurrent,
    });
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  } finally {
    if (pendingConfirmationId) await removeNip46Pending(pendingConfirmationId).catch(() => {});
  }

  if (!isCurrent()) return;
  await publishResponse({
    relay,
    relayUrl: session.relay,
    algo,
    signerPriv,
    clientPubkey,
    requestId: request.id,
    result,
    error,
    authorize: needsClientApproval ? isLive : async () => isCurrent(),
  });
}

/** Asks the user whether a new client may connect. */
export type ApproveClientFn = (client: { clientPubkey: string; name?: string }) => Promise<boolean>;

/**
 * `connect`: the only method an unapproved client may call. An approved
 * client may repeat it (clients reconnect on every start) and gets "ack". A
 * new client must present the current single-use secret and be approved by
 * the user; the secret is then replaced so it cannot admit another client.
 */
async function connectClient(args: {
  session: Nip46Session;
  clientPubkey: string;
  params: string[];
  approveClient?: ApproveClientFn;
  isCurrent?: () => boolean;
}): Promise<string> {
  const { session, clientPubkey, params, approveClient, isCurrent } = args;
  // params: [remote_signer_pubkey, optional secret, optional perms]
  const [requestedSigner = "", providedSecret = ""] = params;
  if (requestedSigner && requestedSigner !== session.signerPubkey) {
    throw new Error("Unknown remote signer");
  }
  const consentOrigin = bunkerConsentOrigin(clientPubkey);
  if (
    session.authorizedClients.includes(clientPubkey) &&
    (await readClientApprovalId(consentOrigin))
  ) {
    return "ack";
  }

  const expectedSecret = currentConnectSecret(session);
  if (!expectedSecret || !providedSecret || !secretsEqual(providedSecret, expectedSecret)) {
    throw new Error("Invalid connection secret");
  }
  if (!approveClient) throw new Error("User rejected the connection");
  const name = readConnectClientName(params);
  if (!(await approveClient({ clientPubkey, ...(name ? { name } : {}) }))) {
    throw new Error("User rejected the connection");
  }

  const sessionId = getBunkerSessionId(session);
  await withSessionMutation(async () => {
    const live = await readSession();
    if (
      !live ||
      getBunkerSessionId(live) !== sessionId ||
      (isCurrent && !isCurrent()) ||
      // Another client was approved with this secret while the prompt was open.
      currentConnectSecret(live) !== expectedSecret
    ) {
      throw new Error("Invalid connection secret");
    }
    const updated: Nip46Session = {
      ...live,
      connectSecret: newRandomToken(),
      authorizedClients: live.authorizedClients.includes(clientPubkey)
        ? live.authorizedClients
        : [...live.authorizedClients, clientPubkey],
      clients: {
        ...live.clients,
        [clientPubkey]: { ...(name ? { name } : {}), connectedAt: Date.now() },
      },
    };
    await chrome.storage.local.set({ [STORAGE_KEYS.NIP46_SESSION]: updated });
    // Give this client a permission record so standing Nostr consent
    // (getNostrConsentDecision/grantNostrConsent) has somewhere to live —
    // mirrors the per-origin approval a NIP-07 dApp gets on connect.
    await approveWebAppOrigin(consentOrigin, ["nostr"]);
  });
  return "ack";
}

/** Exported for tests — drives the method dispatch (incl. connect-time
 * client approval) without a relay/event round trip. */
export async function dispatch(args: {
  request: Nip46Request;
  session: Nip46Session;
  clientPubkey: string;
  keys: { privateKey: string; publicKey: string };
  signerPriv: Uint8Array;
  confirm: ConfirmFn;
  runWithAuthority?: RunWithDappAuthority;
  /** Prompts the user to approve a new client; without it, new clients are refused. */
  approveClient?: ApproveClientFn;
  isCurrent?: () => boolean;
}): Promise<string> {
  const { request, session, clientPubkey, keys, signerPriv, confirm } = args;
  const runWithAuthority: RunWithDappAuthority =
    args.runWithAuthority ?? ((operation) => Promise.resolve(operation()));
  const perform = () =>
    runWithAuthority(() => performSignerMethod({ method, params, keys, signerPriv }));
  const { method, params } = request;
  const domain = nip46PromptDomain(clientPubkey, session.clients?.[clientPubkey]?.name);

  if (method === "connect") {
    return connectClient({
      session,
      clientPubkey,
      params,
      approveClient: args.approveClient,
      isCurrent: args.isCurrent,
    });
  }

  if (method === "ping") return "pong";

  if (!session.authorizedClients.includes(clientPubkey)) {
    throw new Error("Not connected — call connect first");
  }

  // Methods that don't touch the identity key need no confirmation.
  if (method === "get_public_key") {
    return perform();
  }

  // This signer listens on one relay; tell the client to keep using it.
  if (method === "switch_relays") {
    return JSON.stringify([session.relay]);
  }

  // Everything below runs the user's identity key against client-supplied
  // input, so it must be user-confirmed first.
  switch (method) {
    case "sign_event": {
      const unsigned = parseSignerEvent(params[0]);
      const tags = Array.isArray(unsigned.tags) ? unsigned.tags : [];
      const httpAuth = getSignerEventHttpAuth(unsigned);
      const confirmed = await confirm(
        { type: "sign", kind: unsigned.kind },
        {
          type: "NOSTR_SIGN_EVENT",
          domain,
          params: {
            kind: unsigned.kind,
            content: typeof unsigned.content === "string" ? unsigned.content : "",
            tagsCount: tags.length,
            tags,
            eventCreatedAt: unsigned.created_at,
            eventSigner: keys.publicKey,
            ...(httpAuth ? { httpAuth, requireNostrReview: true } : {}),
          },
        },
      );
      if (!confirmed) throw new Error("User rejected the signing request");
      return runWithAuthority(() => signRequestedEvent(unsigned, signerPriv));
    }

    case "nip04_encrypt": {
      const [, plaintext] = params;
      await confirmOrThrow(confirm, { type: "nip04Encrypt" }, "NOSTR_NIP04_ENCRYPT", domain, {
        peer: params[0],
        preview: (plaintext || "").slice(0, 80),
      });
      return perform();
    }
    case "nip04_decrypt": {
      await confirmOrThrow(confirm, { type: "nip04Decrypt" }, "NOSTR_NIP04_DECRYPT", domain, {
        peer: params[0],
      });
      return perform();
    }
    case "nip44_encrypt": {
      const [, plaintext] = params;
      await confirmOrThrow(confirm, { type: "nip44Encrypt" }, "NOSTR_NIP44_ENCRYPT", domain, {
        peer: params[0],
        preview: (plaintext || "").slice(0, 80),
      });
      return perform();
    }
    case "nip44_decrypt": {
      await confirmOrThrow(confirm, { type: "nip44Decrypt" }, "NOSTR_NIP44_DECRYPT", domain, {
        peer: params[0],
      });
      return perform();
    }

    default:
      throw new Error(`Unsupported NIP-46 method: ${method}`);
  }
}

type SignerEvent = Parameters<typeof finalizeEvent>[0];

function parseSignerEvent(eventJson: string | undefined): SignerEvent {
  return signingEvent(JSON.parse(eventJson || "{}"));
}

function getSignerEventHttpAuth(unsigned: SignerEvent): NostrHttpAuthTarget | null {
  if (unsigned.kind !== NOSTR_HTTP_AUTH_KIND) return null;
  const target = readHttpAuthTags(Array.isArray(unsigned.tags) ? unsigned.tags : []);
  if (!target) throw new Error("HTTP authorization needs one valid URL and method.");
  assertFreshSignerEventHttpAuth(unsigned);
  return target;
}

function assertFreshSignerEventHttpAuth(unsigned: SignerEvent): void {
  if (unsigned.kind === NOSTR_HTTP_AUTH_KIND && !isFreshHttpAuthTimestamp(unsigned.created_at)) {
    throw new Error("HTTP authorization timestamp has expired.");
  }
}

function signRequestedEvent(unsigned: SignerEvent, signerPriv: Uint8Array): string {
  assertFreshSignerEventHttpAuth(unsigned);
  return JSON.stringify(
    finalizeEvent(
      {
        kind: unsigned.kind,
        content: unsigned.content,
        tags: unsigned.tags ?? [],
        created_at: unsigned.created_at,
      },
      signerPriv,
    ),
  );
}

/**
 * Pure signer crypto — no confirmation, no relay. Shared by `dispatch` (after
 * the user approves) and `nip46CompletePendingRequest` (the SW-eviction slow
 * path, where the user already approved in a prior worker lifetime).
 */
function performSignerMethod(args: {
  method: string;
  params: string[];
  keys: { privateKey: string; publicKey: string };
  signerPriv: Uint8Array;
  httpAuthReview?: NostrHttpAuthTarget;
}): string {
  const { method, params, keys, signerPriv, httpAuthReview } = args;
  switch (method) {
    case "get_public_key":
      return keys.publicKey;
    case "sign_event": {
      const unsigned = parseSignerEvent(params[0]);
      const httpAuth = getSignerEventHttpAuth(unsigned);
      if (
        httpAuth &&
        (!httpAuthReview ||
          httpAuth.url !== httpAuthReview.url ||
          httpAuth.method !== httpAuthReview.method)
      ) {
        throw new Error("HTTP authorization needs confirmation for this URL and method.");
      }
      return signRequestedEvent(unsigned, signerPriv);
    }
    case "nip04_encrypt":
      return nip04Encrypt(signerPriv, params[0], params[1]);
    case "nip04_decrypt":
      return nip04Decrypt(signerPriv, params[0], params[1]);
    case "nip44_encrypt":
      return nip44Encrypt(params[1], getConversationKey(signerPriv, params[0]));
    case "nip44_decrypt":
      return nip44Decrypt(params[1], getConversationKey(signerPriv, params[0]));
    default:
      throw new Error(`Unsupported NIP-46 method: ${method}`);
  }
}

async function confirmOrThrow(
  confirm: ConfirmFn,
  op: NostrConsentOp,
  type: string,
  domain: string,
  params: Record<string, unknown>,
): Promise<void> {
  const confirmed = await confirm(op, { type, domain, params });
  if (!confirmed) throw new Error("User rejected the request");
}

/**
 * Complete a NIP-46 request whose approval popup outlived its originating
 * service worker. Called from the confirmation slow path in messages.ts: the
 * original relay handle and in-memory resolver died with the old SW, so we
 * re-derive the key, redo the crypto, and publish over a fresh relay.
 */
export async function nip46CompletePendingRequest(
  confirmationRequestId: string,
  approved: boolean,
  getWalletSecret: GetWalletSecret,
): Promise<void> {
  const requestEpoch = lifecycleEpoch;
  const pending = await takeNip46Pending(confirmationRequestId);
  const authority = pending?.authority;
  if (!pending || !authority || isConfirmationExpired(pending.timestamp)) return;
  if (pending.method === "sign_event" && pending.eventReviewVersion !== 1) return;

  const consentOrigin = bunkerConsentOrigin(pending.clientPubkey);
  const authorizedWalletSecret = async (): Promise<string | null> => {
    const [session, clientApprovalId] = await Promise.all([
      readSession(),
      readClientApprovalId(consentOrigin),
    ]);
    if (
      requestEpoch !== lifecycleEpoch ||
      getWalletSessionAuthorizationId() !== authority.walletSessionId ||
      isConfirmationExpired(pending.timestamp) ||
      !session ||
      getBunkerSessionId(session) !== authority.sessionId ||
      session.signerPubkey !== authority.signerPubkey ||
      session.relay !== pending.relay ||
      !session.authorizedClients.includes(pending.clientPubkey) ||
      clientApprovalId !== authority.clientApprovalId
    ) {
      return null;
    }
    return getWalletSecret();
  };

  const secret = await authorizedWalletSecret();
  if (!secret) return;
  const keys = resolveNostrKeysFromWalletSecret(secret);
  if (keys.publicKey !== authority.signerPubkey) return;
  const signerPriv = hexToBytes(keys.privateKey);

  let result = "";
  let error = "";
  if (!approved) {
    error = "User rejected the request";
  } else {
    try {
      result = performSignerMethod({
        method: pending.method,
        params: pending.params,
        httpAuthReview: pending.httpAuthReview,
        keys,
        signerPriv,
      });
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }

  await publishResponse({
    relay:
      activeSigner?.sessionId === authority.sessionId && !activeSigner.closed
        ? activeSigner.relay
        : null,
    relayUrl: pending.relay,
    algo: pending.algo,
    signerPriv,
    clientPubkey: pending.clientPubkey,
    requestId: pending.requestId,
    result,
    error,
    authorize: async () => (await authorizedWalletSecret()) === secret,
  });
}

/**
 * Encrypt + sign + publish a NIP-46 response. Tries the supplied (already-open)
 * relay first, then falls back to a fresh connection — the slow path always has
 * a stale/absent relay, and even the fast path can lose its socket mid-wait.
 */
async function publishResponse(args: {
  relay: NwcRelay | null;
  relayUrl: string;
  algo: Algo;
  signerPriv: Uint8Array;
  clientPubkey: string;
  requestId: string;
  result: string;
  error: string;
  authorize?: () => Promise<boolean>;
}): Promise<void> {
  if (args.authorize && !(await args.authorize())) return;
  const payload = JSON.stringify({
    id: args.requestId,
    result: args.result,
    error: args.error || undefined,
  });
  const ciphertext = encryptWith(args.algo, args.signerPriv, args.clientPubkey, payload);
  const response = finalizeEvent(
    {
      kind: NIP46_KIND,
      created_at: Math.floor(Date.now() / 1000),
      tags: [["p", args.clientPubkey]],
      content: ciphertext,
    },
    args.signerPriv,
  );

  if (args.relay && args.relay.connected) {
    try {
      await args.relay.publish(response);
      return;
    } catch (err) {
      log.warn("[NIP-46] publish on active relay failed, reconnecting:", err);
    }
  }

  let fresh: NwcRelay | null = null;
  try {
    if (args.authorize && !(await args.authorize())) return;
    fresh = await connectRelay(args.relayUrl);
    if (args.authorize && !(await args.authorize())) return;
    await fresh.publish(response);
  } catch (err) {
    log.warn("[NIP-46] failed to publish response:", err);
  } finally {
    if (fresh) {
      try {
        fresh.close();
      } catch {
        /* ignore */
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Encryption multiplexing
// ---------------------------------------------------------------------------

type Algo = "nip44" | "nip04";

/**
 * NIP-46 transport is NIP-44 only. NIP-04 ciphertext is not accepted; `Algo`
 * keeps "nip04" so replies to requests stored by older versions still work.
 */
function tryDecrypt(
  signerPriv: Uint8Array,
  clientPubkey: string,
  content: string,
): { plaintext: string; algo: Algo } | null {
  try {
    return {
      plaintext: nip44Decrypt(content, getConversationKey(signerPriv, clientPubkey)),
      algo: "nip44",
    };
  } catch {
    return null;
  }
}

function encryptWith(
  algo: Algo,
  signerPriv: Uint8Array,
  clientPubkey: string,
  plaintext: string,
): string {
  if (algo === "nip04") {
    return nip04Encrypt(signerPriv, clientPubkey, plaintext);
  }
  return nip44Encrypt(plaintext, getConversationKey(signerPriv, clientPubkey));
}

// ---------------------------------------------------------------------------
// Storage / helpers
// ---------------------------------------------------------------------------

function getBunkerSessionId(session: Nip46Session): string {
  // Use the already unique connection token to identify a session without
  // copying the token into each recoverable request.
  return bytesToHex(
    sha256(
      utf8ToBytes(
        JSON.stringify([session.signerPubkey, session.relay, session.secret, session.createdAt]),
      ),
    ),
  );
}

async function readClientApprovalId(origin: string): Promise<string | null> {
  const [permission, blocked] = await Promise.all([
    getOriginPermission(origin),
    isBlockedWebAppOrigin(origin),
  ]);
  if (blocked || !permission?.methods?.includes("nostr")) return null;
  return permission.nip46ApprovalId ?? `legacy:${permission.approvedAt}`;
}

async function readSession(): Promise<Nip46Session | null> {
  const session = await readConfiguredSession();
  if (
    session?.revocationPending ||
    (session && getBunkerSessionId(session) === revokingSessionId)
  ) {
    return null;
  }
  return session;
}

async function readConfiguredSession(): Promise<Nip46Session | null> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.NIP46_SESSION);
  const value = stored[STORAGE_KEYS.NIP46_SESSION];
  if (!value || typeof value !== "object") return null;
  return value as Nip46Session;
}

async function toView(session: Nip46Session): Promise<Nip46SessionView> {
  const uri = buildBunkerUri(session);
  return {
    signerPubkey: session.signerPubkey,
    relay: session.relay,
    createdAt: session.createdAt,
    connected: activeSigner?.sessionId === getBunkerSessionId(session) && !activeSigner.closed,
    authorizedClients: session.authorizedClients.length,
    authorizedClientPubkeys: [...session.authorizedClients],
    clients: session.authorizedClients.map((pubkey) => {
      const info = session.clients?.[pubkey];
      return {
        pubkey,
        npub: shortNpub(pubkey),
        ...(info?.name ? { name: info.name } : {}),
        ...(info?.connectedAt ? { connectedAt: info.connectedAt } : {}),
      };
    }),
    // Signer sessions are always bunker; legacy sessions written by builds that
    // (incorrectly) issued wallet-generated nostrconnect:// URIs are presented
    // as their spec-correct bunker:// equivalent (same pubkey/relay/secret).
    flow: "bunker",
    connectionUri: uri,
    bunkerUri: uri,
  };
}

function normalizeRelayUrl(relayUrl: string): string {
  const url = new URL(relayUrl);
  // Payloads are E2E-encrypted, but plaintext ws:// still exposes metadata
  // and the relay path to MITM — require wss:// except for local dev/onion.
  if (url.protocol === "ws:" && !isPrivateRelayHost(url.hostname)) {
    throw new Error("Relay must use wss:// (plain ws:// is only allowed for localhost/.onion)");
  }
  if (url.protocol !== "wss:" && url.protocol !== "ws:") {
    throw new Error("Relay must use ws:// or wss://");
  }
  return url.toString();
}

function isPrivateRelayHost(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]" ||
    hostname === "::1" ||
    hostname.endsWith(".onion")
  );
}
