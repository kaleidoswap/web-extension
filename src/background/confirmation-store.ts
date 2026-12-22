import { log } from "@/lib/log";
import { createSerialQueue } from "@/lib/runtime/serial-queue";

/**
 * MV3-durable store for the pending user-confirmation queue.
 *
 * The in-memory `pendingConfirmations` Map in messages.ts holds the live
 * resolver closures, but the service worker can be evicted while an approval
 * popup is open. On eviction the Map is wiped, so the popup's later
 * approve/deny would otherwise hit an empty Map and the request would hang
 * until the page-side timeout. We mirror the request *metadata* (everything
 * except the un-serialisable resolver) into a record keyed by `requestId` so:
 *
 *   - the popup can always render the right request after a cold SW start;
 *   - concurrent connect prompts from two tabs no longer clobber each other;
 *   - `handleConfirmationResponse` can treat storage as the source of truth and
 *     clean up reliably even when the in-memory Map has drifted.
 *
 * Storage lives in `chrome.storage.session` (cleared when the browser closes,
 * which is the right lifetime for an in-flight approval) and falls back to
 * `chrome.storage.local` where session storage is unavailable.
 */

export interface PersistedConfirmation {
  type: string;
  domain: string;
  params: Record<string, unknown>;
  requestId: string;
  timestamp: number;
  origin?: string;
  dappAction?: true;
}

// Record keyed by requestId. A record (not a single key) is what lets two tabs
// queue connect prompts simultaneously without overwriting one another.
type ConfirmationRecord = Record<string, PersistedConfirmation>;

const STORE_KEY = "pendingConfirmations";
// Legacy single-key shape written by older builds; purged on first write so an
// upgrade-in-place install never confuses the popup with a stale request.
const LEGACY_KEY = "pendingConfirmation";

/**
 * Serializes every read-modify-write of the queue.
 *
 * Keying the record by requestId prevents two prompts from *overwriting* each
 * other's slot, but the mutation itself is a get→modify→set pair against async
 * storage. Two concurrent mutations both read the pre-write state and the
 * second `set` clobbers the first — a classic lost update. That is reachable
 * from a single page (`Promise.all([webln.sendPayment(a), webln.sendPayment(b)])`)
 * or from two tabs prompting at once, and the consequence is user-visible: the
 * popup opened for the dropped requestId can't find its entry and falls back to
 * rendering the newest queued request instead, while the dropped request hangs
 * until its timeout.
 *
 * Same shape as the `withLock` used by permission-store for the same reason.
 */
const withLock = createSerialQueue();

function sessionArea(): chrome.storage.StorageArea | null {
  try {
    return chrome.storage.session ?? null;
  } catch {
    return null;
  }
}

function area(): chrome.storage.StorageArea {
  return sessionArea() ?? chrome.storage.local;
}

async function readRecord(): Promise<ConfirmationRecord> {
  try {
    const stored = await area().get(STORE_KEY);
    const record = stored[STORE_KEY] as ConfirmationRecord | undefined;
    return record && typeof record === "object" ? record : {};
  } catch (error) {
    log.warn("[Confirmation] Failed to read persisted queue:", error);
    return {};
  }
}

async function writeRecord(record: ConfirmationRecord): Promise<void> {
  await area().set({ [STORE_KEY]: record });
  // Drop the legacy single-key shape so it can never shadow the queue.
  await area()
    .remove(LEGACY_KEY)
    .catch(() => {});
}

/** Add (or replace) one pending confirmation, keyed by its requestId. */
export function persistConfirmation(entry: PersistedConfirmation): Promise<void> {
  return withLock(async () => {
    const record = await readRecord();
    record[entry.requestId] = entry;
    await writeRecord(record);
  });
}

/** Remove one pending confirmation by requestId. */
export function removePersistedConfirmation(requestId: string): Promise<void> {
  return takePersistedConfirmation(requestId).then(() => undefined);
}

/** Atomically take a request so only one post-restart response can settle it. */
export function takePersistedConfirmation(
  requestId: string,
): Promise<PersistedConfirmation | undefined> {
  return withLock(async () => {
    const record = await readRecord();
    const entry = Object.hasOwn(record, requestId) ? record[requestId] : undefined;
    if (entry) {
      delete record[requestId];
      await writeRecord(record);
    }
    return entry;
  });
}

/** Look up one persisted confirmation; storage is the source of truth. */
export async function getPersistedConfirmation(
  requestId: string,
): Promise<PersistedConfirmation | undefined> {
  const record = await readRecord();
  return record[requestId];
}

/** All persisted confirmations (used for rehydration on SW startup). */
export async function listPersistedConfirmations(): Promise<PersistedConfirmation[]> {
  const record = await readRecord();
  return Object.values(record);
}

/**
 * Drop any persisted confirmations older than `maxAgeMs`. Called on rehydrate so
 * a request abandoned across an SW eviction can't linger forever in storage.
 */
export function prunePersistedConfirmations(maxAgeMs: number): Promise<void> {
  return withLock(async () => {
    const record = await readRecord();
    const now = Date.now();
    let changed = false;
    for (const [requestId, entry] of Object.entries(record)) {
      if (now - entry.timestamp > maxAgeMs) {
        delete record[requestId];
        changed = true;
      }
    }
    if (changed) await writeRecord(record);
  });
}
