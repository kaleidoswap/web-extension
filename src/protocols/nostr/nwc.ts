import { claimNwcRequest, NwcReplayQuotaError } from "./nwc-replay";
import { log } from "@/lib/log";
import { getWalletMnemonic } from "@/background/session";
import { isWalletLocked } from "@/background/accounts";
import {
  deriveEncryptionKey,
  encryptData,
  decryptData,
  generateSalt,
  type EncryptedPayload,
} from "@/lib/wallet/crypto";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { getDefaultRgbL1Indexer } from "@/lib/config";
import { arkadeClientManager } from "@/protocols/arkade/client-manager";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import type { DecodedInvoice, PaymentResult } from "@/protocols/types/base";
import { encrypt as nip04Encrypt, decrypt as nip04Decrypt } from "nostr-tools/nip04";
import {
  getConversationKey,
  encrypt as nip44Encrypt,
  decrypt as nip44Decrypt,
} from "nostr-tools/nip44";
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent } from "nostr-tools/pure";
import type { Event } from "nostr-tools/core";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { colors } from "kaleido-ui/tokens";
import { assertSitePayableInvoice } from "@/background/webln-messages";
import { resolveSiteWallet, siteWalletNotConnectedError } from "@/background/site-wallet-restore";
import { decodeBolt11Locally, decodeInvoiceWithFallback } from "@/lib/transfers/invoice-decode";
import { findRecentZapRequest, validateZapReceiptForRequest } from "@/protocols/nostr/zap-context";
import type { ZapRequestContext } from "@/protocols/nostr/zap-context";
import {
  previewInvoice,
  recordNostrDappActivity,
  updateNostrDappActivityZapReceipt,
  type NostrDappActivityEntry,
} from "@/protocols/nostr/dapp-activity";
import {
  approveWebAppOrigin,
  getOriginPermission,
  releaseSpend,
  revokeWebAppOrigin,
  BTC_ALLOWANCE_ASSET,
  type GrantableCapability,
  type SpendReservation,
} from "@/background/permission-store";
import { isRgbProtocolValue } from "@/lib/wallet/routing";
import { signWithActiveProtocol } from "@/lib/wallet/ln-message-sign";
import { invoicePaymentStatusLookup, releaseSpendIfNotSent } from "@/background/spend-refund";
import {
  awaitPaymentSettlement,
  invoiceRgbAsset,
  lightningFeeCapSats,
  PAYMENT_PENDING_MESSAGE,
  PAYMENT_UNPROVEN_MESSAGE,
  reserveLightningSpend,
  settleReservedFee,
} from "@/background/site-lightning-payment";
import { issueNwcInvoice } from "@/protocols/nostr/nwc-invoices";
import {
  listNwcTransactions,
  lookupNwcInvoice,
  reportedNwcFeeMsat,
  resolveNwcPaymentResult,
} from "@/protocols/nostr/nwc-history";

const RELAY_CONNECT_TIMEOUT_MS = 10_000;
const CHAIN_TIP_CACHE_MS = 30_000;
type ChainTip = { height: number; hash: string };
const cachedChainTips = new Map<string, { until: number; result: Promise<ChainTip | undefined> }>();

type NwcConfirmation = (data: {
  type: string;
  domain: string;
  params: Record<string, unknown>;
}) => Promise<{ approved: boolean; timedOut?: boolean; closed?: boolean }>;

// NIP-47 Nostr Wallet Connect — wallet-service side.
//
// Encryption (NIP-47, current spec):
//   Wallet advertises `encryption` tag on its kind-13194 info event,
//   e.g. `["encryption", "nip04 nip44_v2"]`. Clients send requests with
//   matching `encryption` tag; if absent, the wallet MUST default to
//   NIP-04. Responses use the algorithm of the originating request.
//
// Events:
//   13194 — info / capability advertisement (replaceable, content = methods)
//   23194 — request   (e/p tags + encrypted content)
//   23195 — response  (e=request-id, p=client-pubkey + tags)
//   23196 — notification (push, e.g. payment_received)  — not implemented

const NWC_KIND_INFO = 13194;
const NWC_KIND_REQUEST = 23194;
const NWC_KIND_RESPONSE = 23195;
const MAX_INVOICE_DESCRIPTION_BYTES = 639;
const MAX_INVOICE_EXPIRY_SECONDS = 24 * 60 * 60;

const BASE_SUPPORTED_METHODS = [
  "get_info",
  "get_balance",
  "make_invoice",
  "pay_invoice",
  "lookup_invoice",
  "list_transactions",
  "sign_message",
  "multi_pay_invoice",
] as const;

const SUPPORTED_ENCRYPTIONS = ["nip04", "nip44_v2"] as const;

/** Capabilities a new NWC scope starts with; the Connected Sites toggles edit them. */
const NWC_DEFAULT_CAPABILITIES = [
  "readWallet",
  "sendPayment",
  "makeInvoice",
  "signMessage",
] as const;

const NWC_METHOD_CAPABILITY: Partial<Record<string, GrantableCapability>> = {
  get_balance: "readWallet",
  lookup_invoice: "readWallet",
  list_transactions: "readWallet",
  pay_invoice: "sendPayment",
  pay_keysend: "sendPayment",
  make_invoice: "makeInvoice",
  sign_message: "signMessage",
};
const NWC_SPEC_VERSION = "1.0";

/** Prefix for per-client permission scopes. NWC requests arrive over relays,
 * not a browser tab, so unaffiliated connections need their own stable budget
 * key instead of pretending to be a website origin. */
export const NWC_SCOPE_PREFIX = "nwc:";

export function nwcPermissionScope(clientPubkey: string): string {
  return `${NWC_SCOPE_PREFIX}${clientPubkey}`;
}

export interface NwcConnection {
  /** Wallet-service public key. This is the pubkey in the NWC URI path. */
  pubkey: string;
  /** Authorized client public key derived from the URI secret. */
  clientPubkey: string;
  relay: string;
  /** Wallet-service private key. Do not expose this in the NWC URI. */
  secret: string;
  connectedAt: number;
  /** User-facing name when the connection is not tied to a browser origin. */
  label?: string;
  /** Optional user-chosen browser origin whose budget should cover this client. */
  attributedOrigin?: string;
}

/**
 * Persisted shape: the wallet-service private key is stored AES-GCM-encrypted
 * under a mnemonic-derived key (same posture as the RLN JWT in
 * credential-store) — never plaintext. `secret` survives only as the legacy
 * plaintext field, migrated to the encrypted form on restore.
 */
export interface StoredNwcConnection extends Omit<NwcConnection, "secret"> {
  /** Legacy plaintext secret — migrated to secretEncrypted then removed. */
  secret?: string;
  /** JSON-encoded EncryptedPayload of the wallet-service private key. */
  secretEncrypted?: string;
  /** Hex salt for the mnemonic-derived encryption key. */
  secretSalt?: string;
}

export interface NwcConnectionView {
  pubkey: string;
  clientPubkey: string;
  relay: string;
  connectedAt: number;
  label?: string;
  attributedOrigin?: string;
  permissionScope: string;
  /**
   * Live relay state in this service worker: "connected" while the
   * subscription is up, "reconnecting" while it is being reopened.
   */
  status: NwcConnectionStatus;
}

export type NwcConnectionStatus = "connected" | "reconnecting";

type Encryption = "nip04" | "nip44_v2";

interface ActiveConnection {
  relay: NwcRelay;
  unsubscribe: () => void;
  secret: string;
  servicePubkey: string;
  clientPubkey: string;
  closed: boolean;
}

const active = new Map<string, ActiveConnection>();

/**
 * The current open attempt for each wallet-service pubkey. A relay socket
 * that finishes opening after its token was replaced or released (revoke,
 * lock, a newer open) is closed instead of subscribed, so it can never
 * answer requests for a connection the user removed.
 */
const openTokens = new Map<string, symbol>();

function claimOpenToken(servicePubkey: string): symbol {
  const token = Symbol(servicePubkey);
  openTokens.set(servicePubkey, token);
  return token;
}

function isOpenTokenCurrent(servicePubkey: string, token: symbol): boolean {
  return openTokens.get(servicePubkey) === token;
}

function releaseOpenToken(servicePubkey: string, token: symbol): void {
  if (isOpenTokenCurrent(servicePubkey, token)) openTokens.delete(servicePubkey);
}

const RELAY_HEALTH_CHECK_MS = 15_000;
const RECONNECT_BASE_DELAY_MS = 5_000;
const RECONNECT_MAX_DELAY_MS = 5 * 60_000;

/** Exponential reconnect delay: 5 s, 10 s, 20 s … capped at 5 minutes. */
export function nwcReconnectDelayMs(failures: number): number {
  const exponent = Math.max(0, Math.min(failures - 1, 16));
  return Math.min(RECONNECT_BASE_DELAY_MS * 2 ** exponent, RECONNECT_MAX_DELAY_MS);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * True while any NWC wallet-service connection is live in this service-worker
 * instance. Sync and in-memory on purpose: the background keep-alive loop uses
 * it to decide whether the worker must stay awake for relay subscriptions —
 * the storage-backed connection list (saved ≠ live) must not be consulted.
 */
export function hasLiveNwcSubscriptions(): boolean {
  for (const connection of active.values()) {
    if (!connection.closed) return true;
  }
  // A connection waiting to reconnect also needs the worker: its retry timer
  // lives in this worker.
  return openTokens.size > 0;
}

function connectionStatus(servicePubkey: string): NwcConnectionStatus {
  const conn = active.get(servicePubkey);
  return conn && !conn.closed && conn.relay.connected ? "connected" : "reconnecting";
}

let connectionMutation: Promise<unknown> = Promise.resolve();
function mutateConnections<T>(operation: () => Promise<T>): Promise<T> {
  const next = connectionMutation.then(operation);
  connectionMutation = next.catch(() => undefined);
  return next;
}
export function nwcConnect(
  ...args: Parameters<typeof nwcConnectInternal>
): ReturnType<typeof nwcConnectInternal> {
  return mutateConnections(() => nwcConnectInternal(...args));
}
export function nwcUpdateConnection(
  ...args: Parameters<typeof nwcUpdateConnectionInternal>
): ReturnType<typeof nwcUpdateConnectionInternal> {
  return mutateConnections(() => nwcUpdateConnectionInternal(...args));
}
/**
 * Close every live wallet-service subscription without forgetting the saved
 * connections (wallet lock). `nwcRestoreConnections` reopens them on unlock.
 */
export function nwcCloseAll(): Promise<void> {
  openTokens.clear();
  return mutateConnections(async () => {
    openTokens.clear();
    for (const conn of active.values()) {
      conn.closed = true;
      try {
        conn.unsubscribe();
      } catch {
        /* ignore */
      }
    }
    active.clear();
  });
}
export function nwcRestoreConnections(
  ...args: Parameters<typeof nwcRestoreConnectionsInternal>
): ReturnType<typeof nwcRestoreConnectionsInternal> {
  return mutateConnections(() => nwcRestoreConnectionsInternal(...args));
}

async function nwcConnectInternal(params: {
  relayUrl?: string;
  protocolManager: ProtocolManager;
  showUserConfirmation: NwcConfirmation;
}): Promise<{ success: boolean; uri: string; connection: NwcConnectionView }> {
  const relayUrl = normalizeRelayUrl(params.relayUrl || "wss://relay.getalby.com/v1");
  const { uri, connection } = generateConnectionMaterial(relayUrl);

  await openConnection({
    servicePubkey: connection.pubkey,
    clientPubkey: connection.clientPubkey,
    relayUrl,
    secret: connection.secret,
    protocolManager: params.protocolManager,
    showUserConfirmation: params.showUserConfirmation,
    creating: true,
  });

  let permissionCreated = false;
  try {
    const existing = await getNwcConnections();
    const updated = [
      ...existing.filter((c) => c.pubkey !== connection.pubkey),
      await toStoredConnection(connection),
    ];
    // Surface the NWC client in Connected Apps so its standalone budget is
    // manageable even before the user attributes it to a browser origin.
    await ensureNwcPermissionScope(connection.clientPubkey);
    permissionCreated = true;
    await chrome.storage.local.set({ [STORAGE_KEYS.NWC_CONNECTIONS]: updated });

    return { success: true, uri, connection: toView(connection) };
  } catch (error) {
    openTokens.delete(connection.pubkey);
    const opened = active.get(connection.pubkey);
    if (opened) {
      opened.closed = true;
      opened.unsubscribe();
      active.delete(connection.pubkey);
    }
    if (permissionCreated) {
      await revokeWebAppOrigin(nwcPermissionScope(connection.clientPubkey)).catch((err) =>
        log.warn("[NWC] Could not roll back a failed connection:", err),
      );
    }
    throw error;
  }
}

export function nwcDisconnect(
  ...args: Parameters<typeof nwcDisconnectInternal>
): ReturnType<typeof nwcDisconnectInternal> {
  // Stop reconnects at once, before waiting behind other connection changes.
  openTokens.delete(args[0]);
  return mutateConnections(() => nwcDisconnectInternal(...args));
}

async function nwcDisconnectInternal(servicePubkey: string): Promise<{ success: boolean }> {
  openTokens.delete(servicePubkey);
  const conn = active.get(servicePubkey);
  if (conn) {
    conn.closed = true;
    try {
      conn.unsubscribe();
    } catch {
      /* ignore */
    }
    active.delete(servicePubkey);
  }
  const existing = await getNwcConnections();
  const removed = existing.find((c) => c.pubkey === servicePubkey);
  const updated = existing.filter((c) => c.pubkey !== servicePubkey);
  await chrome.storage.local.set({ [STORAGE_KEYS.NWC_CONNECTIONS]: updated });
  if (removed?.clientPubkey) {
    await revokeWebAppOrigin(nwcPermissionScope(removed.clientPubkey)).catch((err) =>
      log.warn("[NWC] failed to revoke permission-store scope:", err),
    );
  }
  return { success: true };
}

export async function nwcGetConnections(): Promise<NwcConnectionView[]> {
  const connections = await getNwcConnections();
  return connections
    .filter((connection) => !!connection.clientPubkey)
    .map(({ pubkey, clientPubkey, relay, connectedAt, label, attributedOrigin }) => ({
      pubkey,
      clientPubkey,
      relay,
      connectedAt,
      label,
      attributedOrigin,
      permissionScope: resolveNwcPermissionScope({ clientPubkey, attributedOrigin }),
      status: connectionStatus(pubkey),
    }));
}

async function nwcUpdateConnectionInternal(
  servicePubkey: string,
  patch: { label?: string; attributedOrigin?: string | null },
): Promise<{ success: boolean; connection?: NwcConnectionView }> {
  const connections = await getNwcConnections();
  const index = connections.findIndex((connection) => connection.pubkey === servicePubkey);
  if (index === -1) return { success: false };

  const current = connections[index];
  const label = typeof patch.label === "string" ? sanitizeLabel(patch.label) : current.label;
  const attributedOrigin =
    patch.attributedOrigin === null
      ? undefined
      : typeof patch.attributedOrigin === "string"
        ? sanitizeOrigin(patch.attributedOrigin)
        : current.attributedOrigin;

  const updated: StoredNwcConnection = {
    ...current,
    ...(label ? { label } : {}),
    ...(attributedOrigin ? { attributedOrigin } : {}),
  };
  if (!label) delete updated.label;
  if (!attributedOrigin) delete updated.attributedOrigin;

  connections[index] = updated;
  await chrome.storage.local.set({ [STORAGE_KEYS.NWC_CONNECTIONS]: connections });
  return { success: true, connection: toView(updated) };
}

/**
 * Restore previously-saved NWC connections on service-worker boot. MV3
 * service workers can be terminated at any time; without this, every
 * saved connection is dead until the user re-opens settings.
 */
async function nwcRestoreConnectionsInternal(args: {
  protocolManager: ProtocolManager;
  showUserConfirmation: NwcConfirmation;
}): Promise<void> {
  const saved = await getNwcConnections();
  let migrated = false;
  for (let i = 0; i < saved.length; i++) {
    const c = saved[i];
    if (!c.clientPubkey) {
      log.warn("[NWC] skipping legacy connection without client pubkey", c.pubkey);
      continue;
    }
    let secret: string;
    try {
      secret = await resolveStoredSecret(c);
    } catch (err) {
      log.warn("[NWC] cannot decrypt stored connection secret", c.pubkey, err);
      continue;
    }
    // Migrate legacy plaintext secrets to the encrypted-at-rest form.
    if (c.secret) {
      saved[i] = await toStoredConnection({ ...c, secret } as NwcConnection);
      migrated = true;
    }
    if (active.has(c.pubkey)) continue;
    try {
      await openConnection({
        servicePubkey: c.pubkey,
        clientPubkey: c.clientPubkey,
        relayUrl: c.relay,
        secret,
        protocolManager: args.protocolManager,
        showUserConfirmation: args.showUserConfirmation,
      });
    } catch (err) {
      log.warn("[NWC] failed to restore connection", c.pubkey, err);
    }
  }
  if (migrated) {
    await chrome.storage.local.set({ [STORAGE_KEYS.NWC_CONNECTIONS]: saved });
  }
}

// ---------------------------------------------------------------------------
// Connection management
// ---------------------------------------------------------------------------

async function openConnection(args: {
  servicePubkey: string;
  clientPubkey: string;
  relayUrl: string;
  secret: string;
  protocolManager: ProtocolManager;
  showUserConfirmation: NwcConfirmation;
  creating?: boolean;
  /** Reuse the token of the attempt being retried; a fresh open claims a new one. */
  token?: symbol;
}): Promise<void> {
  const token = args.token ?? claimOpenToken(args.servicePubkey);
  if (!isOpenTokenCurrent(args.servicePubkey, token)) throw new Error("NWC connection was closed");
  // Tear down any prior live connection for this pubkey so we don't leak
  // relays / subscriptions when the user reconnects.
  const prior = active.get(args.servicePubkey);
  if (prior) {
    prior.closed = true;
    try {
      prior.unsubscribe();
    } catch {
      /* ignore */
    }
    active.delete(args.servicePubkey);
  }

  let relay: NwcRelay;
  try {
    relay = await connectRelay(args.relayUrl);
  } catch (error) {
    // A new connection reports the failure to the user. A saved one being
    // restored keeps retrying; a retry already in a loop is rescheduled there.
    if (args.creating) releaseOpenToken(args.servicePubkey, token);
    else if (!args.token && isOpenTokenCurrent(args.servicePubkey, token)) {
      watchRelay({ ...args, token }, 1);
    }
    throw error;
  }
  if (!isOpenTokenCurrent(args.servicePubkey, token)) {
    // Revoked, locked or superseded while the socket was opening.
    relay.close();
    throw new Error("NWC connection was closed");
  }

  const sub = relay.subscribe([{ kinds: [NWC_KIND_REQUEST], "#p": [args.servicePubkey] }], {
    async onevent(event: Event) {
      try {
        await handleNwcEvent({
          event,
          secret: args.secret,
          servicePubkey: args.servicePubkey,
          clientPubkey: args.clientPubkey,
          protocolManager: args.protocolManager,
          showUserConfirmation: args.showUserConfirmation,
        });
      } catch (err) {
        log.error("[NWC] handler threw:", err);
      }
    },
  });

  const conn: ActiveConnection = {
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
    secret: args.secret,
    servicePubkey: args.servicePubkey,
    clientPubkey: args.clientPubkey,
    closed: false,
  };
  active.set(args.servicePubkey, conn);

  // Publish the capability advertisement (kind 13194). Replaceable event
  // — clients re-query it on every reconnect.
  try {
    await publishInfoEvent({
      relay,
      secret: args.secret,
      protocolManager: args.protocolManager,
    });
  } catch (error) {
    if (args.creating) {
      conn.closed = true;
      conn.unsubscribe();
      active.delete(args.servicePubkey);
      releaseOpenToken(args.servicePubkey, token);
      throw new Error("The NWC relay did not accept the connection advertisement.", {
        cause: error,
      });
    }
    log.warn("[NWC] failed to publish info event:", error);
  }

  // Keep the subscription alive across relay disconnects.
  watchRelay({ ...args, creating: false, token });
}

/**
 * Health check and reconnect loop for one open attempt. A failed reconnect is
 * retried with exponential backoff for as long as the attempt's token is
 * current; revoking, locking or reopening the connection ends the loop.
 */
function watchRelay(
  args: Parameters<typeof openConnection>[0] & { token: symbol },
  initialFailures = 0,
): void {
  let failures = initialFailures;
  const tick = async () => {
    if (!isOpenTokenCurrent(args.servicePubkey, args.token)) return;
    const conn = active.get(args.servicePubkey);
    if (conn && !conn.closed && conn.relay.connected) {
      setTimeout(tick, RELAY_HEALTH_CHECK_MS);
      return;
    }
    log.info("[NWC] relay dropped, reconnecting:", args.relayUrl);
    try {
      // On success the new connection starts its own watch loop.
      await openConnection(args);
    } catch (err) {
      if (!isOpenTokenCurrent(args.servicePubkey, args.token)) return;
      failures += 1;
      const delay = nwcReconnectDelayMs(failures);
      log.warn(`[NWC] reconnect failed, retrying in ${Math.round(delay / 1000)} s:`, err);
      setTimeout(tick, delay);
    }
  };
  setTimeout(tick, failures > 0 ? nwcReconnectDelayMs(failures) : RELAY_HEALTH_CHECK_MS);
}

// ---------------------------------------------------------------------------
// Info event
// ---------------------------------------------------------------------------

async function publishInfoEvent(args: {
  relay: NwcRelay;
  secret: string;
  protocolManager: ProtocolManager;
}): Promise<void> {
  const secretBytes = hexToBytes(args.secret);
  const event = finalizeEvent(
    {
      kind: NWC_KIND_INFO,
      created_at: Math.floor(Date.now() / 1000),
      tags: [["encryption", SUPPORTED_ENCRYPTIONS.join(" ")]],
      content: getSupportedNwcMethods(args.protocolManager).join(" "),
    },
    secretBytes,
  );
  await args.relay.publish(event);
}

// ---------------------------------------------------------------------------
// Minimal Nostr relay transport
// ---------------------------------------------------------------------------

export interface NwcSubscription {
  close: () => void;
}

export interface NwcRelay {
  readonly connected: boolean;
  publish: (event: Event) => Promise<void>;
  subscribe: (
    filters: Array<Record<string, unknown>>,
    handlers: { onevent: (event: Event) => void | Promise<void> },
  ) => NwcSubscription;
  close: () => void;
}

interface PendingPublish {
  resolve: () => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}

export async function connectRelay(url: string): Promise<NwcRelay> {
  const socket = new WebSocket(url);
  const subscriptions = new Map<string, { onevent: (event: Event) => void | Promise<void> }>();
  const pendingPublishes = new Map<string, PendingPublish>();
  let connected = false;
  let nextSubscriptionId = 0;

  const send = (message: unknown[]): void => {
    if (socket.readyState !== WebSocket.OPEN) {
      throw new Error("NWC relay socket is not open");
    }
    socket.send(JSON.stringify(message));
  };

  const relay: NwcRelay = {
    get connected() {
      return connected;
    },
    async publish(event: Event): Promise<void> {
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          pendingPublishes.delete(event.id);
          reject(new Error("NWC relay publish timed out"));
        }, 10_000);

        pendingPublishes.set(event.id, { resolve, reject, timeout });
        try {
          send(["EVENT", event]);
        } catch (err) {
          clearTimeout(timeout);
          pendingPublishes.delete(event.id);
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    },
    subscribe(filters, handlers): NwcSubscription {
      const subscriptionId = `nwc-${Date.now()}-${nextSubscriptionId++}`;
      subscriptions.set(subscriptionId, handlers);
      send(["REQ", subscriptionId, ...filters]);

      return {
        close: () => {
          subscriptions.delete(subscriptionId);
          try {
            send(["CLOSE", subscriptionId]);
          } catch {
            /* socket already closed */
          }
        },
      };
    },
    close: () => {
      subscriptions.clear();
      for (const pending of pendingPublishes.values()) {
        clearTimeout(pending.timeout);
        pending.reject(new Error("NWC relay socket closed"));
      }
      pendingPublishes.clear();
      socket.close();
    },
  };

  socket.addEventListener("message", (message) => {
    if (typeof message.data !== "string") return;

    let payload: unknown;
    try {
      payload = JSON.parse(message.data);
    } catch {
      return;
    }
    if (!Array.isArray(payload)) return;

    const [type, first, second, third] = payload;
    if (type === "EVENT" && typeof first === "string" && second) {
      const subscription = subscriptions.get(first);
      if (!subscription) return;
      // Relays are untrusted. A malicious/compromised relay can inject an EVENT
      // with any `pubkey`, and downstream handlers make trust decisions on it
      // (NIP-46 unlock/consent gating keys off `event.pubkey`; NWC treats it as
      // the client identity). Verify the event id + signature before handing it
      // on — a forged envelope can't carry a valid signature for the claimed
      // pubkey. Genuine NWC/NIP-46 client events are signed, so this only drops
      // forgeries. verifyEvent can throw on a malformed event, so guard it.
      const event = second as Event;
      let signatureValid: boolean;
      try {
        signatureValid = verifyEvent(event);
      } catch {
        signatureValid = false;
      }
      if (!signatureValid) {
        log.warn("[NWC] dropping relay event with invalid signature", event?.id);
        return;
      }
      Promise.resolve(subscription.onevent(event)).catch((err) =>
        log.error("[NWC] relay event handler failed:", err),
      );
      return;
    }

    if (type === "OK" && typeof first === "string") {
      const pending = pendingPublishes.get(first);
      if (!pending) return;
      clearTimeout(pending.timeout);
      pendingPublishes.delete(first);
      if (second === false) {
        pending.reject(new Error(typeof third === "string" ? third : "NWC relay rejected event"));
      } else {
        pending.resolve();
      }
    }
  });

  socket.addEventListener("close", () => {
    connected = false;
    for (const pending of pendingPublishes.values()) {
      clearTimeout(pending.timeout);
      pending.reject(new Error("NWC relay socket closed"));
    }
    pendingPublishes.clear();
  });

  await new Promise<void>((resolve, reject) => {
    const finishFailure = (message: string) => {
      cleanup();
      socket.close();
      reject(new Error(message));
    };
    const onOpen = () => {
      connected = true;
      cleanup();
      resolve();
    };
    const onError = () => finishFailure("Could not connect to the NWC relay.");
    const cleanup = () => {
      clearTimeout(timeout);
      socket.removeEventListener("open", onOpen);
      socket.removeEventListener("error", onError);
      socket.removeEventListener("close", onError);
    };
    const timeout = setTimeout(
      () => finishFailure("Connecting to the NWC relay timed out."),
      RELAY_CONNECT_TIMEOUT_MS,
    );
    socket.addEventListener("open", onOpen);
    socket.addEventListener("error", onError);
    socket.addEventListener("close", onError);
  });

  return relay;
}

function asHex(value: unknown, ...lengths: number[]): string | undefined {
  return typeof value === "string" && lengths.includes(value.length) && /^[a-f0-9]+$/i.test(value)
    ? value
    : undefined;
}

function nwcBitcoinNetwork(
  value: unknown,
): "mainnet" | "testnet" | "signet" | "regtest" | undefined {
  switch (typeof value === "string" && value.toLowerCase()) {
    case "bitcoin":
    case "mainnet":
      return "mainnet";
    case "signet":
    case "mutinynet":
      return "signet";
    case "testnet":
      return "testnet";
    case "regtest":
    case "local":
      return "regtest";
    default:
      return undefined;
  }
}

function readNwcChainTip(
  chain: string | undefined,
  network: ReturnType<typeof nwcBitcoinNetwork>,
): Promise<ChainTip | undefined> | undefined {
  // A regtest chain belongs to the configured wallet. A public explorer for
  // some other regtest chain cannot supply meaningful data for it.
  if (!network || network === "regtest") return undefined;
  const indexedNetwork = chain?.toLowerCase() === "mutinynet" ? "mutinynet" : network;
  const now = Date.now();
  const cached = cachedChainTips.get(indexedNetwork);
  if (cached && cached.until > now) return cached.result;
  const result = fetchNwcChainTip(getDefaultRgbL1Indexer(indexedNetwork).replace(/\/+$/, ""));
  cachedChainTips.set(indexedNetwork, { until: now + CHAIN_TIP_CACHE_MS, result });
  return result;
}

async function fetchNwcChainTip(esplora: string): Promise<ChainTip | undefined> {
  try {
    const request = { signal: AbortSignal.timeout(2_500), redirect: "error" as const };
    const hashResponse = await fetch(`${esplora}/blocks/tip/hash`, request);
    const hash = hashResponse.ok ? asHex((await hashResponse.text()).trim(), 64) : undefined;
    if (!hash) return undefined;
    const blockResponse = await fetch(`${esplora}/block/${hash}`, request);
    if (!blockResponse.ok) return undefined;
    const { height } = (await blockResponse.json()) as { height?: number };
    if (typeof height === "number" && Number.isSafeInteger(height) && height >= 0) {
      return { height, hash };
    }
  } catch {
    // A failed indexer lookup leaves the height unavailable.
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Request handling
// ---------------------------------------------------------------------------

interface HandleNwcEventParams {
  event: Event;
  secret: string;
  servicePubkey: string;
  clientPubkey: string;
  protocolManager: ProtocolManager;
  showUserConfirmation: NwcConfirmation;
}

async function handleNwcEvent(params: HandleNwcEventParams): Promise<void> {
  const { event, secret, clientPubkey, protocolManager, showUserConfirmation } = params;
  const secretBytes = hexToBytes(secret);

  if (event.pubkey !== clientPubkey) {
    log.warn("[NWC] dropping request from unauthorized pubkey", event.pubkey);
    return;
  }

  // NIP-40 expiration — stale requests must not be executed.
  const expiration = event.tags.find((t) => t[0] === "expiration")?.[1];
  if (expiration && Number(expiration) * 1000 < Date.now()) {
    log.warn("[NWC] dropping expired request", event.id);
    return;
  }

  // Pick encryption based on the request's tag (NIP-47). If the client
  // omits it, NIP-04 is the spec default.
  const requestedEncryption = event.tags.find((t) => t[0] === "encryption")?.[1] || "nip04";
  if (!isSupportedEncryption(requestedEncryption)) {
    await publishResponse({
      event,
      encryption: "nip04",
      secretBytes,
      clientPubkey,
      method: "unknown",
      result: null,
      error: {
        code: "UNSUPPORTED_ENCRYPTION",
        message: `Unsupported NWC encryption: ${requestedEncryption}`,
      },
    });
    return;
  }
  const encryption = requestedEncryption;

  let request: { method: string; params: Record<string, unknown> };
  try {
    const decrypted = decryptContent(encryption, secretBytes, clientPubkey, event.content);
    request = JSON.parse(decrypted) as { method: string; params: Record<string, unknown> };
  } catch (err) {
    log.error("[NWC] failed to decrypt/parse request:", err);
    // Cannot send error response if we couldn't decrypt — silently drop.
    return;
  }

  if (
    event.kind !== NWC_KIND_REQUEST ||
    !event.tags.some((tag) => tag[0] === "p" && tag[1] === params.servicePubkey)
  )
    return;
  try {
    if (!(await claimNwcRequest(event, params.servicePubkey))) return;
  } catch (err) {
    if (!(err instanceof NwcReplayQuotaError)) throw err;
    const method =
      typeof request?.method === "string" && request.method.length <= 64
        ? request.method
        : "unknown";
    await publishResponse({
      event,
      encryption,
      secretBytes,
      clientPubkey,
      method,
      result: null,
      error: { code: "RATE_LIMITED", message: err.message },
    });
    return;
  }

  if (request.method === "multi_pay_invoice") {
    await publishMultiPayInvoiceResponses({
      event,
      encryption,
      secretBytes,
      clientPubkey,
      params: request.params || {},
      protocolManager,
      showUserConfirmation,
    });
    return;
  }

  let result: unknown = null;
  let error: { code: string; message: string } | null = null;

  try {
    result = await dispatchRequest({
      method: request.method,
      params: request.params || {},
      clientPubkey,
      servicePubkey: params.servicePubkey,
      protocolManager,
      showUserConfirmation,
    });
  } catch (err) {
    const e = err as Error & { code?: string };
    error = {
      code: toNwcErrorCode(e),
      message: e.message || "Internal error",
    };
  }

  await publishResponse({
    event,
    encryption,
    secretBytes,
    clientPubkey,
    method: request.method,
    result,
    error,
  });
}

/** Methods never answered by another account while the wallet used by sites is offline. */
const NWC_SITE_WALLET_REQUIRED = new Set([
  "pay_invoice",
  "pay_keysend",
  "make_invoice",
  "get_balance",
]);

// Exported for unit tests (budget/consent behavior of pay_invoice); not part
// of the public NWC surface.
export async function dispatchRequest(args: {
  method: string;
  params: Record<string, unknown>;
  clientPubkey?: string;
  servicePubkey?: string;
  protocolManager: ProtocolManager;
  showUserConfirmation: HandleNwcEventParams["showUserConfirmation"];
}): Promise<unknown> {
  const { method, params, clientPubkey, protocolManager, showUserConfirmation } = args;
  const capability = NWC_METHOD_CAPABILITY[method];
  if (capability && clientPubkey && !(await isNwcCapabilityAllowed(clientPubkey, capability))) {
    throw codedError("RESTRICTED", `${method} is disabled for this connection`);
  }
  // Requests are served by the wallet used by sites, never by the account that
  // happened to connect first while an unlock restores it, nor by another
  // account while it is offline.
  const siteWallet = await resolveSiteWallet(protocolManager);
  if (!siteWallet.adapter && NWC_SITE_WALLET_REQUIRED.has(method)) {
    throw codedError("OTHER", siteWalletNotConnectedError(siteWallet.protocol).message);
  }
  const adapter = protocolManager.getActiveAdapter();

  switch (method) {
    case "get_info": {
      const [nodeInfo, connInfo] = await Promise.all([
        adapter.getNodeInfo().catch((): Record<string, unknown> => ({})),
        adapter.getConnectionInfo().catch(() => undefined),
      ]);
      const arkadeNetwork =
        adapter.protocolName === "ARKADE" && arkadeClientManager.isInitialized()
          ? arkadeClientManager.getWallet().network.name
          : undefined;
      const chain = arkadeNetwork ?? connInfo?.network;
      const network = nwcBitcoinNetwork(chain);
      const reportedHeight = connInfo?.blockHeight ?? nodeInfo.blockHeight ?? nodeInfo.block_height;
      const reportedHash = nodeInfo.blockHash ?? nodeInfo.block_hash;
      const tip =
        typeof reportedHeight === "number" &&
        Number.isSafeInteger(reportedHeight) &&
        reportedHeight > 0
          ? { height: reportedHeight, hash: asHex(reportedHash, 64) }
          : await readNwcChainTip(chain, network);
      // Native off-chain wallets have no Lightning node public key. Use the
      // service's actual per-connection identity in that case.
      const pubkey =
        asHex(nodeInfo.pubkey ?? nodeInfo.node_pubkey ?? nodeInfo.nodePubkey, 64, 66) ??
        asHex(args.servicePubkey, 64);
      return {
        alias: (nodeInfo.alias as string) || "KaleidoSwap",
        color: (nodeInfo.color as string) || colors.network.lightning,
        pubkey,
        network,
        block_height: tip?.height,
        block_hash: tip?.hash,
        methods: getSupportedNwcMethods(protocolManager),
        notifications: [] as string[],
      };
    }

    case "get_balance": {
      const balance = await adapter.getBtcBalance().catch(() => null);
      // NWC reports balance in msat.
      const sats = balance?.total ?? 0;
      return { balance: sats * 1000 };
    }

    case "make_invoice": {
      const amountMsat = (params.amount as number | undefined) ?? 0;
      const amountSats = Math.floor(amountMsat / 1000);
      const description = params.description ?? "";
      if (
        typeof description !== "string" ||
        description.length > MAX_INVOICE_DESCRIPTION_BYTES ||
        new TextEncoder().encode(description).byteLength > MAX_INVOICE_DESCRIPTION_BYTES
      ) {
        throw codedError(
          "OTHER",
          `Invoice description must be at most ${MAX_INVOICE_DESCRIPTION_BYTES} UTF-8 bytes`,
        );
      }
      const expiry = params.expiry ?? 3600;
      if (
        typeof expiry !== "number" ||
        !Number.isSafeInteger(expiry) ||
        expiry <= 0 ||
        expiry > MAX_INVOICE_EXPIRY_SECONDS
      ) {
        throw codedError(
          "OTHER",
          `Invoice expiry must be between 1 and ${MAX_INVOICE_EXPIRY_SECONDS} seconds`,
        );
      }
      const arkade = adapter.protocolName === "ARKADE";
      if (arkade) {
        if (!getWalletMnemonic() || (await isWalletLocked())) {
          throw codedError("RESTRICTED", "Wallet is locked");
        }
        if (amountSats <= 0) {
          throw codedError("OTHER", "make_invoice on an Arkade account requires an amount");
        }
      }
      const issued = await issueNwcInvoice(clientPubkey, async () => {
        const result = arkade
          ? await createArkadeLightningInvoice(protocolManager, amountSats, description)
          : await protocolManager.createInvoice({
              amount: amountSats,
              description,
              expirySeconds: expiry,
            });
        const decoded = decodeBolt11Locally(result.invoice);
        // Never hand out anything but a BOLT11 (e.g. an Ark address) as an invoice.
        if (!/^(?:lightning:)?ln/i.test(result.invoice.trim())) {
          throw codedError("INTERNAL", "The active wallet did not return a Lightning invoice");
        }
        const createdAt = decoded.createdAt ?? Math.floor(Date.now() / 1000);
        const expiresAt =
          decoded.expiresAt ??
          (result.expiresAt ? Math.floor(result.expiresAt / 1000) : createdAt + expiry);
        return {
          paymentHash: result.paymentHash || decoded.paymentHash || "",
          invoice: result.invoice,
          amountMsat: amountSats * 1000,
          description,
          createdAt,
          expiresAt,
        };
      });
      return {
        type: "incoming",
        state: "pending",
        invoice: issued.invoice,
        description,
        description_hash: "",
        preimage: "",
        payment_hash: issued.paymentHash,
        amount: issued.amountMsat,
        fees_paid: 0,
        created_at: issued.createdAt,
        expires_at: issued.expiresAt,
        metadata: {},
      };
    }

    case "pay_invoice":
    case "pay_keysend": {
      if (adapter.protocolName === "ARKADE") throw arkadePaymentsUnsupported();
      // NWC allowances intentionally permit promptless payments, but never while
      // the wallet is locked or its background unlock deadline has expired.
      const walletMnemonic = getWalletMnemonic();
      if (!walletMnemonic || (await isWalletLocked())) {
        throw codedError("RESTRICTED", "Wallet is locked");
      }
      const invoice = params.invoice as string | undefined;
      const pubkey = params.pubkey as string | undefined;
      let invoiceDetails: Partial<DecodedInvoice> = {};
      let invoiceAmountMsat: number | undefined;
      if (method === "pay_invoice") {
        if (typeof invoice !== "string" || !invoice) {
          throw codedError("OTHER", "pay_invoice requires invoice");
        }
        try {
          // Same checks as a site payment: an account that can pay Lightning,
          // on the invoice's network.
          const bolt11 = await assertSitePayableInvoice(protocolManager, invoice);
          if (!bolt11) throw new Error("Invalid Lightning invoice");
          invoiceAmountMsat = bolt11.amountMsat;
        } catch (error) {
          throw codedError("OTHER", errorMessage(error, "Invalid Lightning invoice"));
        }
        invoiceDetails = await decodeInvoiceWithFallback(protocolManager, invoice);
        if (invoiceRgbAsset(invoiceDetails as Partial<DecodedInvoice> & Record<string, unknown>)) {
          throw codedError(
            "NOT_IMPLEMENTED",
            "This invoice carries an RGB asset, which pay_invoice cannot settle. Pay it from the wallet, which shows the asset and amount for approval.",
          );
        }
      }
      const requestAmountMsat = positiveNumber(params.amount);
      const amount = resolveNwcPaymentAmount({
        method,
        invoiceAmountMsat,
        requestAmountMsat,
      });
      if (!Number.isSafeInteger(amount.msat) || !Number.isSafeInteger(amount.sats)) {
        throw codedError("OTHER", "Payment amount exceeds the supported range");
      }

      if (method === "pay_keysend" && !pubkey) {
        throw codedError("OTHER", "pay_keysend requires pubkey");
      }

      const context = clientPubkey
        ? await resolveNwcPaymentContext(clientPubkey)
        : {
            scope: nwcPermissionScope("test"),
            label: "Nostr Wallet Connect",
            attributedOrigin: undefined as string | undefined,
            relay: undefined as string | undefined,
          };
      const zapRequest = await findRecentZapRequest(
        context.attributedOrigin,
        method === "pay_invoice" ? invoice : undefined,
      );
      // Only the Lightning path on the native Spark adapter enforces maxFeeSats.
      // Keysend and other providers require approval regardless of the allowance.
      const reservation: SpendReservation = await reserveLightningSpend(
        context.scope,
        amount.sats,
        lightningFeeCapSats({
          protocol: adapter.protocolName,
          invoice,
          keysend: method === "pay_keysend",
        }),
      );
      const { feeCapSats } = reservation;
      const activityBase = {
        origin: context.attributedOrigin,
        label: context.label,
        method,
        clientPubkey,
        relay: context.relay,
        amountMsat: amount.msat,
        amountSats: amount.sats,
        invoicePreview: previewInvoice(invoice),
        destination: invoiceDetails.destination || pubkey || undefined,
        budget: {
          scope: context.scope,
          reserved: reservation.reserved,
          hasAllowance: reservation.hasAllowance,
          remaining: reservation.remaining,
        },
        ...(zapRequest ? { zap: zapToActivity(zapRequest) } : {}),
      } satisfies Omit<NostrDappActivityEntry, "id" | "createdAt" | "type">;
      if (!reservation.reserved) {
        await recordNostrDappActivity({
          ...activityBase,
          type: "nwc_payment_prompted",
        });
        const confirmation = await showUserConfirmation({
          type: "WEBLN_SEND_PAYMENT",
          domain: context.label,
          params: {
            invoice: invoice || `keysend:${pubkey}`,
            amount: amount.msat,
            amountSats: amount.sats,
            amountMsat: amount.msat,
            description: invoiceDetails.description || "No description",
            destination: invoiceDetails.destination || pubkey || "Unknown",
            expiryTime: invoiceDetails.expiresAt || 3600,
            layer: adapter.protocolName,
            nwc: {
              clientPubkey,
              relay: context.relay,
              attributedOrigin: context.attributedOrigin,
            },
            ...(zapRequest
              ? {
                  zapRequest: {
                    id: zapRequest.id,
                    pubkey: zapRequest.pubkey,
                    recipient: zapRequest.recipient,
                    amountSats: zapRequest.amountSats,
                    relays: zapRequest.relays,
                    lnurl: zapRequest.lnurl,
                    eventId: zapRequest.eventId,
                    addressableCoordinate: zapRequest.addressableCoordinate,
                    targetKind: zapRequest.targetKind,
                    contentPreview: zapRequest.contentPreview,
                  },
                }
              : {}),
            allowance: reservation.hasAllowance
              ? { assetId: BTC_ALLOWANCE_ASSET, remaining: reservation.remaining }
              : undefined,
          },
        });
        if (!confirmation.approved) {
          const error = confirmation.timedOut
            ? codedError("OTHER", "Payment confirmation timed out")
            : confirmation.closed
              ? codedError("RESTRICTED", "Payment confirmation closed before approval")
              : codedError("RESTRICTED", "Payment declined by user");
          await recordNostrDappActivity({
            ...activityBase,
            type: "nwc_payment_cancelled",
            error: { code: error.code, message: error.message },
          });
          throw error;
        }
      }
      // Set once the wallet returns a payment, so a failure recording activity
      // afterwards never refunds a payment that went out.
      let paid = false;
      let attempted = false;
      // Set when the wallet reports the payment failed, so its reservation is returned.
      let failedOutright = false;
      const awaitSettled = async <T extends PaymentResult>(payment: T): Promise<T> => {
        const settlement = await awaitPaymentSettlement(protocolManager, payment, {
          invoice,
          invoicePaymentHash:
            invoiceDetails.paymentHash ||
            invoiceDetails.payment_hash ||
            decodeBolt11Locally(invoice).paymentHash,
        });
        if (settlement.outcome === "settled") {
          // Settled as returned: the wallet's own report stands.
          if (
            settlement.preimage === payment.preimage &&
            payment.status !== "pending" &&
            payment.status !== "unknown"
          ) {
            return payment;
          }
          return {
            ...payment,
            preimage: settlement.preimage,
            status: "confirmed",
            ...(settlement.feePaidMsat === undefined
              ? {}
              : { fee: settlement.feePaidMsat / 1000, feeKnown: true }),
          };
        }
        if (settlement.outcome === "failed") {
          failedOutright = true;
          throw new Error(
            settlement.reason
              ? `Lightning payment failed: ${settlement.reason}`
              : "Lightning payment failed",
          );
        }
        // Possibly delivered: keep the reservation.
        paid = true;
        throw codedError(
          "OTHER",
          settlement.outcome === "pending" ? PAYMENT_PENDING_MESSAGE : PAYMENT_UNPROVEN_MESSAGE,
        );
      };
      try {
        if (
          (await isWalletLocked()) ||
          (clientPubkey && !(await isNwcCapabilityAllowed(clientPubkey, "sendPayment"))) ||
          getWalletMnemonic() !== walletMnemonic ||
          protocolManager.getActiveAdapter() !== adapter
        ) {
          throw codedError("RESTRICTED", "The wallet or connection changed before payment");
        }
        attempted = true;
        if (method === "pay_keysend") {
          if (!pubkey) {
            throw codedError("OTHER", "pay_keysend requires pubkey");
          }
          const payment = await awaitSettled(
            await protocolManager.payKeysend({
              pubkey,
              amount: amount.msat,
            }),
          );
          paid = true;
          const feeMsat = reportedNwcFeeMsat(payment);
          const activity = await recordNostrDappActivity({
            ...activityBase,
            type: "nwc_payment_paid",
            result: {
              paymentHash: payment.paymentHash,
              preimage: payment.preimage,
              feesPaidMsat: feeMsat,
            },
          });
          if (zapRequest) watchForZapReceipt(activity.id, zapRequest);
          return {
            preimage: payment.preimage || "",
            payment_hash: payment.paymentHash,
            fees_paid: feeMsat,
          };
        }
        const payment = await awaitSettled(
          await protocolManager.sendPayment({
            invoice: invoice!,
            ...(amount.fromRequest ? { amount: amount.sats } : {}),
            ...(feeCapSats === undefined ? {} : { maxFeeSats: feeCapSats }),
          }),
        );
        paid = true;
        const { settled: feeSettled, ...settled } = await resolveNwcPaymentResult(
          payment,
          invoice,
          invoiceDetails.paymentHash,
        );
        if (feeSettled) await settleReservedFee(context.scope, reservation, settled.feesPaidMsat);
        const activity = await recordNostrDappActivity({
          ...activityBase,
          type: "nwc_payment_paid",
          result: settled,
        });
        if (zapRequest) watchForZapReceipt(activity.id, zapRequest);
        return {
          preimage: settled.preimage,
          payment_hash: settled.paymentHash,
          fees_paid: settled.feesPaidMsat,
        };
      } catch (err) {
        if (reservation.reserved && !paid) {
          const reservedSats = amount.sats + (feeCapSats ?? 0);
          if (!attempted || failedOutright) {
            await releaseSpend(context.scope, BTC_ALLOWANCE_ASSET, reservedSats, reservation);
          } else {
            const hash =
              invoiceDetails.paymentHash ||
              invoiceDetails.payment_hash ||
              decodeBolt11Locally(invoice).paymentHash;
            await releaseSpendIfNotSent({
              scope: context.scope,
              assetId: BTC_ALLOWANCE_ASSET,
              amount: reservedSats,
              window: reservation,
              error: err,
              lookupPaymentStatus:
                hash && invoice ? invoicePaymentStatusLookup(adapter, invoice, hash) : undefined,
            });
          }
        }
        if (isCodedError(err)) throw err;
        await recordNostrDappActivity({
          ...activityBase,
          type: "nwc_payment_failed",
          error: { code: "PAYMENT_FAILED", message: errorMessage(err, "Payment failed") },
        });
        throw codedError("PAYMENT_FAILED", errorMessage(err, "Payment failed"));
      }
    }

    case "lookup_invoice":
      return await lookupNwcInvoice({ adapter, params, clientPubkey });

    case "list_transactions":
      return await listNwcTransactions({ adapter, params, clientPubkey });

    case "sign_message": {
      if (!getWalletMnemonic() || (await isWalletLocked())) {
        throw codedError("RESTRICTED", "Wallet is locked");
      }
      const message = params.message;
      if (typeof message !== "string" || !message) {
        throw codedError("OTHER", "sign_message requires message");
      }
      // Never promptless, whatever the connection's budget.
      const context = clientPubkey
        ? await resolveNwcPaymentContext(clientPubkey)
        : { label: "Nostr Wallet Connect" };
      const confirmation = await showUserConfirmation({
        type: "SIGN_MESSAGE",
        domain: context.label,
        params: { message },
      });
      if (!confirmation.approved) {
        if (confirmation.timedOut)
          throw codedError("OTHER", "Message signing confirmation timed out");
        throw codedError("RESTRICTED", "Message signing declined by user");
      }
      const signature = await signWithActiveProtocol(protocolManager, message, () => {
        if (
          isRgbProtocolValue(adapter.protocolName) ||
          adapter.protocolName === "RGB_L1" ||
          protocolManager.getActiveAdapter() !== adapter
        ) {
          throw codedError("NOT_IMPLEMENTED", "Message signing is unavailable for this account");
        }
        return getWalletMnemonic();
      });
      return { signature, message };
    }

    default:
      throw codedError("NOT_IMPLEMENTED", `Unsupported NWC method: ${method}`);
  }
}

// ---------------------------------------------------------------------------
// Response publishing
// ---------------------------------------------------------------------------

async function publishResponse(args: {
  event: Event;
  encryption: Encryption;
  secretBytes: Uint8Array;
  clientPubkey: string;
  method: string;
  result: unknown;
  error: { code: string; message: string } | null;
  dTag?: string;
}): Promise<void> {
  const conn = findConnectionByEvent(args.event);
  if (!conn) return;

  const payload = JSON.stringify({
    result_type: args.method,
    result: args.error ? null : args.result,
    error: args.error,
  });

  const encrypted = encryptContent(args.encryption, args.secretBytes, args.clientPubkey, payload);

  const responseEvent = finalizeEvent(
    {
      kind: NWC_KIND_RESPONSE,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ["p", args.clientPubkey],
        // `e` tag = request id — required by clients to correlate response.
        ["e", args.event.id],
        ["encryption", args.encryption],
        ["v", NWC_SPEC_VERSION],
        ...(args.dTag ? ([["d", args.dTag]] as [string, string][]) : []),
      ],
      content: encrypted,
    },
    args.secretBytes,
  );

  try {
    await conn.relay.publish(responseEvent);
  } catch (err) {
    log.warn("[NWC] failed to publish response:", err);
  }
}

/** Exported for tests — the live multi_pay_invoice fan-out (handleNwcEvent
 * routes here directly; the per-invoice amount forwarding is the part under test). */
export async function publishMultiPayInvoiceResponses(args: {
  event: Event;
  encryption: Encryption;
  secretBytes: Uint8Array;
  clientPubkey: string;
  params: Record<string, unknown>;
  protocolManager: ProtocolManager;
  showUserConfirmation: HandleNwcEventParams["showUserConfirmation"];
}): Promise<void> {
  const invoices = (args.params.invoices as Array<Record<string, unknown>> | undefined) || [];
  for (const [index, invoiceRequest] of invoices.entries()) {
    let result: unknown = null;
    let error: { code: string; message: string } | null = null;

    try {
      result = await dispatchRequest({
        method: "pay_invoice",
        // NIP-47 lets each entry in a multi_pay_invoice batch carry its own
        // `amount` override (for amountless invoices) — forward it.
        params: { invoice: invoiceRequest.invoice, amount: invoiceRequest.amount },
        clientPubkey: args.clientPubkey,
        protocolManager: args.protocolManager,
        showUserConfirmation: args.showUserConfirmation,
      });
    } catch (err) {
      const e = err as Error & { code?: string };
      error = {
        code: toNwcErrorCode(e),
        message: e.message || "Internal error",
      };
    }

    await publishResponse({
      event: args.event,
      encryption: args.encryption,
      secretBytes: args.secretBytes,
      clientPubkey: args.clientPubkey,
      method: "multi_pay_invoice",
      result,
      error,
      dTag: String(invoiceRequest.id || index),
    });
  }
}

function findConnectionByEvent(event: Event): ActiveConnection | undefined {
  // The "#p": [servicePubkey] filter means the matching service pubkey is in
  // a `p` tag on the request.
  const tagged = event.tags.find((t) => t[0] === "p")?.[1];
  const conn = tagged ? active.get(tagged) : undefined;
  if (conn && event.pubkey === conn.clientPubkey) {
    return conn;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Encryption multiplexing
// ---------------------------------------------------------------------------

function decryptContent(
  algo: Encryption,
  walletSecret: Uint8Array,
  clientPubkey: string,
  ciphertext: string,
): string {
  if (algo === "nip04") {
    return nip04Decrypt(walletSecret, clientPubkey, ciphertext);
  }
  const conv = getConversationKey(walletSecret, clientPubkey);
  return nip44Decrypt(ciphertext, conv);
}

function encryptContent(
  algo: Encryption,
  walletSecret: Uint8Array,
  clientPubkey: string,
  plaintext: string,
): string {
  if (algo === "nip04") {
    return nip04Encrypt(walletSecret, clientPubkey, plaintext);
  }
  const conv = getConversationKey(walletSecret, clientPubkey);
  return nip44Encrypt(plaintext, conv);
}

// Arkade pays Lightning through an Intents swap whose preimage the wallet never
// learns, so it cannot answer pay_invoice the way NIP-47 requires.
const ARKADE_UNSUPPORTED_METHODS = new Set(["pay_invoice", "multi_pay_invoice", "pay_keysend"]);

function arkadePaymentsUnsupported(): Error & { code: string } {
  return codedError(
    "NOT_IMPLEMENTED",
    "Lightning payments from an Arkade account are not available over NWC; pay from the wallet's Send screen",
  );
}

async function createArkadeLightningInvoice(
  protocolManager: ProtocolManager,
  amountSats: number,
  description: string,
): Promise<{ invoice: string; paymentHash?: string; expiresAt?: number }> {
  const { ensureArkadeIntentsInitialized, getActiveSolverTransport } =
    await import("@/background/arkade-intents");
  if (!(await ensureArkadeIntentsInitialized())) {
    throw codedError(
      "NOT_IMPLEMENTED",
      "Lightning invoices on an Arkade account need Arkade Intents, which is unavailable",
    );
  }
  const create = () =>
    protocolManager.createInvoice({ amount: amountSats, description, layer: "BTC_LN" });
  const transport = getActiveSolverTransport();
  const result = transport ? await transport.withFallback(create) : await create();
  const decoded = decodeBolt11Locally(result.invoice);
  if (!decoded.paymentHash || decoded.amount !== amountSats) {
    throw codedError(
      "INTERNAL",
      "Arkade Intents did not return an invoice for the requested amount",
    );
  }
  return result;
}

function getSupportedNwcMethods(protocolManager: ProtocolManager): string[] {
  const methods: string[] = [...BASE_SUPPORTED_METHODS];
  try {
    const adapter = protocolManager.getActiveAdapter();
    if (adapter.protocolName === "ARKADE") {
      return methods.filter((method) => !ARKADE_UNSUPPORTED_METHODS.has(method));
    }
    if (typeof adapter.payKeysend === "function") {
      methods.push("pay_keysend");
    }
  } catch {
    /* no active adapter */
  }
  return methods;
}

// ---------------------------------------------------------------------------
// Error helpers
// ---------------------------------------------------------------------------

const NIP47_ERROR_CODES = new Set([
  "RATE_LIMITED",
  "NOT_IMPLEMENTED",
  "INSUFFICIENT_BALANCE",
  "QUOTA_EXCEEDED",
  "RESTRICTED",
  "UNAUTHORIZED",
  "INTERNAL",
  "OTHER",
  "PAYMENT_FAILED",
  "NOT_FOUND",
  "UNSUPPORTED_ENCRYPTION",
]);

const ENGINE_ERROR_CODES: Record<string, string> = {
  NOT_SUPPORTED: "NOT_IMPLEMENTED",
  NOT_CONFIGURED: "NOT_IMPLEMENTED",
  SWAPS_NOT_READY: "NOT_IMPLEMENTED",
  INSUFFICIENT_FUNDS: "INSUFFICIENT_BALANCE",
  INSUFFICIENT_BALANCE: "INSUFFICIENT_BALANCE",
  SPEND_LIMIT_EXCEEDED: "QUOTA_EXCEEDED",
  USER_REJECTED: "RESTRICTED",
};

/** Exported for tests. Only NIP-47 codes ever reach the client. */
export function toNwcErrorCode(error: Error & { code?: string }): string {
  const code = error.code;
  if (code && NIP47_ERROR_CODES.has(code)) return code;
  if (code && ENGINE_ERROR_CODES[code]) return ENGINE_ERROR_CODES[code];
  return mapErrorCode(error.message || "");
}

function codedError(code: string, message: string): Error & { code: string } {
  const e = new Error(message) as Error & { code: string };
  e.code = code;
  return e;
}

function isCodedError(error: unknown): error is Error & { code: string } {
  return error instanceof Error && typeof (error as Error & { code?: unknown }).code === "string";
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function mapErrorCode(message: string): string {
  const m = message.toLowerCase();
  if (m.includes("not supported") || m.includes("not implemented")) return "NOT_IMPLEMENTED";
  if (m.includes("insufficient")) return "INSUFFICIENT_BALANCE";
  if (m.includes("cancel") || m.includes("denied") || m.includes("declined")) return "RESTRICTED";
  if (m.includes("payment failed") || m.includes("route") || m.includes("timeout")) {
    return "PAYMENT_FAILED";
  }
  if (m.includes("rate")) return "RATE_LIMITED";
  return "INTERNAL";
}

function positiveNumber(value: unknown): number | undefined {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? amount : undefined;
}

function msatToBudgetSats(msat: number): number {
  return Math.ceil(msat / 1000);
}

function resolveNwcPaymentAmount(args: {
  method: string;
  invoiceAmountMsat?: number;
  requestAmountMsat?: number;
}): { msat: number; sats: number; fromRequest: boolean } {
  const { invoiceAmountMsat } = args;
  if (invoiceAmountMsat !== undefined) {
    return {
      msat: invoiceAmountMsat,
      sats: msatToBudgetSats(invoiceAmountMsat),
      fromRequest: false,
    };
  }
  if (args.requestAmountMsat !== undefined) {
    if (args.method === "pay_invoice" && args.requestAmountMsat % 1000 !== 0) {
      throw codedError("OTHER", "An amountless invoice requires a whole-satoshi amount");
    }
    return {
      msat: args.requestAmountMsat,
      sats: msatToBudgetSats(args.requestAmountMsat),
      fromRequest: true,
    };
  }

  throw codedError(
    "OTHER",
    args.method === "pay_keysend"
      ? "pay_keysend requires a positive amount"
      : "pay_invoice requires an invoice amount or params.amount",
  );
}

function zapToActivity(zap: ZapRequestContext): NostrDappActivityEntry["zap"] {
  return {
    requestId: zap.id,
    senderPubkey: zap.pubkey,
    recipient: zap.recipient,
    relays: zap.relays,
    eventId: zap.eventId,
    addressableCoordinate: zap.addressableCoordinate,
    contentPreview: zap.contentPreview,
  };
}

const ZAP_RECEIPT_KIND = 9735;
const ZAP_RECEIPT_WATCH_TIMEOUT_MS = 20_000;

/**
 * Best-effort watch for the NIP-57 zap receipt (kind 9735) the recipient's
 * LNURL service is expected to publish once it settles our invoice. Answers
 * the "is the receipt actually being published, and does it reference our
 * signed request?" question by subscribing on the zap's own relay set and
 * validating whatever kind-9735 event shows up against the request we sent
 * (validateZapReceiptForRequest checks the receipt's description tag matches
 * our request id/pubkey/recipient/amount — see zap-context.ts).
 *
 * Updates the recorded activity entry to "verified" or "missing"; not
 * durable across a service-worker eviction (unlike the NIP-46 pending-request
 * store) because nothing here is safety-critical — an evicted watch just
 * leaves the entry "pending" forever, a diagnostic label only.
 */
function watchForZapReceipt(activityId: string, zapRequest: ZapRequestContext): void {
  if (zapRequest.relays.length === 0) {
    void updateNostrDappActivityZapReceipt(activityId, "missing");
    return;
  }

  void (async () => {
    let settled = false;
    let relay: NwcRelay | null = null;
    let sub: NwcSubscription | null = null;

    const finish = async (status: "verified" | "missing") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sub?.close();
      relay?.close();
      await updateNostrDappActivityZapReceipt(activityId, status);
    };

    const timer = setTimeout(() => void finish("missing"), ZAP_RECEIPT_WATCH_TIMEOUT_MS);

    try {
      relay = await connectRelay(zapRequest.relays[0]);
      const filter: Record<string, unknown> = {
        kinds: [ZAP_RECEIPT_KIND],
        "#p": [zapRequest.recipient],
        // A minute of slack for clock skew between us and the relay/service.
        since: Math.floor(zapRequest.signedAt / 1000) - 60,
      };
      if (zapRequest.eventId) filter["#e"] = [zapRequest.eventId];

      sub = relay.subscribe([filter], {
        onevent(event) {
          const validated = validateZapReceiptForRequest(event, zapRequest);
          // A receipt tagging the same recipient but a different request
          // (e.g. a concurrent unrelated zap) won't validate — keep waiting
          // for the one that actually references our signed 9734.
          if (!validated || validated.errors.length > 0) return;
          void finish("verified");
        },
      });
    } catch (err) {
      log.warn("[NWC] zap receipt watch failed to connect:", err);
      await finish("missing");
    }
  })();
}

// ---------------------------------------------------------------------------
// Storage helpers
// ---------------------------------------------------------------------------

async function getNwcConnections(): Promise<StoredNwcConnection[]> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.NWC_CONNECTIONS);
  return (stored[STORAGE_KEYS.NWC_CONNECTIONS] as StoredNwcConnection[]) || [];
}

/**
 * Encrypts the wallet-service private key for persistence. Requires the
 * unlocked mnemonic — NWC connections are only created/restored while a
 * wallet session exists, so a missing mnemonic is a hard error, never a
 * plaintext fallback.
 */
async function toStoredConnection(connection: NwcConnection): Promise<StoredNwcConnection> {
  const mnemonic = getWalletMnemonic();
  if (!mnemonic) {
    throw new Error("Wallet must be unlocked to save an NWC connection");
  }
  const salt = generateSalt();
  const key = await deriveEncryptionKey(mnemonic, salt);
  const encrypted = await encryptData(connection.secret, key);
  const { secret: _plaintext, ...rest } = connection as NwcConnection & { secret: string };
  return { ...rest, secretEncrypted: JSON.stringify(encrypted), secretSalt: salt };
}

/** Resolves a stored connection's private key: encrypted form first, legacy plaintext fallback. */
async function resolveStoredSecret(stored: StoredNwcConnection): Promise<string> {
  if (stored.secretEncrypted && stored.secretSalt) {
    const mnemonic = getWalletMnemonic();
    if (!mnemonic) {
      throw new Error("Wallet must be unlocked to decrypt an NWC connection secret");
    }
    const key = await deriveEncryptionKey(mnemonic, stored.secretSalt);
    return decryptData(JSON.parse(stored.secretEncrypted) as EncryptedPayload, key);
  }
  if (stored.secret) return stored.secret;
  throw new Error("Stored NWC connection has no secret material");
}

function toView(connection: Omit<NwcConnection, "secret">): NwcConnectionView {
  return {
    pubkey: connection.pubkey,
    clientPubkey: connection.clientPubkey,
    relay: connection.relay,
    connectedAt: connection.connectedAt,
    label: connection.label,
    attributedOrigin: connection.attributedOrigin,
    permissionScope: resolveNwcPermissionScope(connection),
    status: connectionStatus(connection.pubkey),
  };
}

function resolveNwcPermissionScope(connection: {
  clientPubkey: string;
  attributedOrigin?: string;
}): string {
  return connection.attributedOrigin || nwcPermissionScope(connection.clientPubkey);
}

/** Create the standalone scope once; never reset toggles the user changed. */
async function ensureNwcPermissionScope(clientPubkey: string): Promise<void> {
  const scope = nwcPermissionScope(clientPubkey);
  if (await getOriginPermission(scope)) return;
  await approveWebAppOrigin(scope, NWC_DEFAULT_CAPABILITIES);
}

/** Same record the Connected Sites toggles edit: attributed origin, else the standalone scope. */
async function isNwcCapabilityAllowed(
  clientPubkey: string,
  capability: GrantableCapability,
): Promise<boolean> {
  const connection = (await getNwcConnections()).find(
    (entry) => entry.clientPubkey === clientPubkey,
  );
  const standalone = nwcPermissionScope(clientPubkey);
  const scope = connection ? resolveNwcPermissionScope(connection) : standalone;
  const permission = await getOriginPermission(scope);
  return permission?.methods?.includes(capability) ?? false;
}

function sanitizeLabel(label: string): string | undefined {
  const trimmed = label.trim().replace(/\s+/g, " ").slice(0, 80);
  return trimmed || undefined;
}

function sanitizeOrigin(origin: string): string | undefined {
  const trimmed = origin.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
    return parsed.origin;
  } catch {
    return undefined;
  }
}

async function resolveNwcPaymentContext(clientPubkey: string): Promise<{
  scope: string;
  label: string;
  attributedOrigin?: string;
  relay?: string;
}> {
  const connection = (await getNwcConnections()).find(
    (entry) => entry.clientPubkey === clientPubkey,
  );
  if (!connection) {
    const scope = nwcPermissionScope(clientPubkey);
    return {
      scope,
      label: "Nostr Wallet Connect",
    };
  }

  const scope = resolveNwcPermissionScope(connection);
  const label =
    connection.label ||
    (connection.attributedOrigin ? new URL(connection.attributedOrigin).hostname : undefined) ||
    "Nostr Wallet Connect";
  return {
    scope,
    label,
    attributedOrigin: connection.attributedOrigin,
    relay: connection.relay,
  };
}

function normalizeRelayUrl(relayUrl: string): string {
  const url = new URL(relayUrl);
  // Payloads are E2E-encrypted, but plaintext ws:// still exposes metadata
  // and the relay path to MITM — require wss:// except for local dev/onion.
  if (url.protocol === "ws:" && !isPrivateRelayHost(url.hostname)) {
    throw new Error("NWC relay must use wss:// (plain ws:// is only allowed for localhost/.onion)");
  }
  if (url.protocol !== "wss:" && url.protocol !== "ws:") {
    throw new Error("NWC relay must use ws:// or wss://");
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

function generateConnectionMaterial(relayUrl: string): {
  uri: string;
  connection: NwcConnection;
} {
  const serviceSecretBytes = generateSecretKey();
  const clientSecretBytes = generateSecretKey();
  const serviceSecret = bytesToHex(serviceSecretBytes);
  const clientSecret = bytesToHex(clientSecretBytes);
  const servicePubkey = getPublicKey(serviceSecretBytes);
  const clientPubkey = getPublicKey(clientSecretBytes);
  const uri = `nostr+walletconnect://${servicePubkey}?relay=${encodeURIComponent(
    relayUrl,
  )}&secret=${clientSecret}`;

  return {
    uri,
    connection: {
      pubkey: servicePubkey,
      clientPubkey,
      relay: relayUrl,
      secret: serviceSecret,
      connectedAt: Date.now(),
    },
  };
}

function isSupportedEncryption(value: string): value is Encryption {
  return value === "nip04" || value === "nip44_v2";
}
