import { createSerialQueue } from "@/lib/runtime/serial-queue";
import type { NostrHttpAuthTarget } from "./http-auth";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

/**
 * MV3-durable store for in-flight NIP-46 requests that are blocked on user
 * approval.
 *
 * The NIP-46 signer receives a request as a raw relay WebSocket frame, decrypts
 * it, then opens the confirmation popup and awaits the user's Allow/Deny. That
 * wait can take up to `CONFIRMATION_TIMEOUT_MS`, and — unlike a
 * content-script `chrome.runtime` call — a WebSocket frame does not keep the
 * service worker alive. So the SW can be evicted mid-wait, taking the live
 * relay handle and the in-memory confirmation resolver with it. When the user
 * finally clicks Allow, the respawned SW has no way to publish the signed reply
 * and the client hangs forever.
 *
 * We fix that by persisting everything the respawned worker needs to finish the
 * reply — keyed by the same `confirmationRequestId` the popup echoes back — so
 * `handleConfirmationResponse`'s slow path can complete the request. Only the
 * already-decrypted request params are stored (the client sent them to us in
 * the clear after decryption); the signing key is never persisted and is
 * re-derived from the unlocked wallet secret when the reply is produced.
 *
 * Storage lives in `chrome.storage.session` (cleared when the browser closes,
 * the right lifetime for an in-flight request) and falls back to
 * `chrome.storage.local` where session storage is unavailable — mirroring
 * `confirmation-store.ts`.
 */

export interface Nip46PendingAuthority {
  /** Opaque identifier of the bunker session, independent of worker lifetime. */
  sessionId: string;
  signerPubkey: string;
  walletSessionId: string;
  clientApprovalId: string;
}

export interface Nip46PendingRequest {
  /** Key: the confirmation requestId the popup echoes back on approve/deny. */
  confirmationRequestId: string;
  /** Relay URL the reply must be published to. */
  relay: string;
  /** The client (app) pubkey the reply is addressed and encrypted to. */
  clientPubkey: string;
  /** Encryption used by the originating request; the reply must match it. */
  algo: "nip44" | "nip04";
  /** The NIP-46 request id (client-chosen) echoed in the response payload. */
  requestId: string;
  /** NIP-46 method, e.g. "sign_event", "nip44_decrypt". */
  method: string;
  /** Already-decrypted request params. */
  params: string[];
  /** Set only when a sign_event popup received the complete bounded event. */
  eventReviewVersion?: 1;
  /** The exact HTTP target displayed for a NIP-98 approval. */
  httpAuthReview?: NostrHttpAuthTarget;
  timestamp: number;
  /** Absent in requests stored by versions that cannot safely recover them. */
  authority?: Nip46PendingAuthority;
}

type PendingRecord = Record<string, Nip46PendingRequest>;

const STORE_KEY = STORAGE_KEYS.NIP46_PENDING;
const withPendingQueue = createSerialQueue();

function area(): chrome.storage.StorageArea {
  try {
    return chrome.storage.session ?? chrome.storage.local;
  } catch {
    return chrome.storage.local;
  }
}

async function readRecord(): Promise<PendingRecord> {
  const stored = await area().get(STORE_KEY);
  const record = stored[STORE_KEY] as PendingRecord | undefined;
  return record && typeof record === "object" ? record : {};
}

/** Add (or replace) one pending request, keyed by its confirmationRequestId. */
export function persistNip46Pending(entry: Nip46PendingRequest): Promise<void> {
  return withPendingQueue(async () => {
    const record = await readRecord();
    record[entry.confirmationRequestId] = entry;
    await area().set({ [STORE_KEY]: record });
  });
}

/** Consume the durable approval once. If removal fails, the caller must not use it. */
export function takeNip46Pending(
  confirmationRequestId: string,
): Promise<Nip46PendingRequest | undefined> {
  return withPendingQueue(async () => {
    const record = await readRecord();
    const entry = record[confirmationRequestId];
    if (entry) {
      delete record[confirmationRequestId];
      await area().set({ [STORE_KEY]: record });
    }
    return entry;
  });
}

export async function removeNip46Pending(confirmationRequestId: string): Promise<void> {
  await takeNip46Pending(confirmationRequestId);
}

export function clearNip46Pending(): Promise<void> {
  return withPendingQueue(() => area().remove(STORE_KEY));
}

/** Drop any pending requests older than `maxAgeMs` (called from the health alarm). */
export function pruneNip46Pending(maxAgeMs: number): Promise<void> {
  return withPendingQueue(async () => {
    const record = await readRecord();
    const now = Date.now();
    let changed = false;
    for (const [id, entry] of Object.entries(record)) {
      if (now - entry.timestamp > maxAgeMs) {
        delete record[id];
        changed = true;
      }
    }
    if (changed) await area().set({ [STORE_KEY]: record });
  });
}
