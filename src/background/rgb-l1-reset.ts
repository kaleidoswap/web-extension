import { deleteWalletStores } from "@/background/wallet-store-wipe";
import { log } from "@/lib/log";
import { setAsideUnreadableSnapshots } from "@/protocols/rgb-l1/previous-data-hold";

/**
 * True when the stored RGB-L1 snapshot cannot be decoded by this rgb-lib-wasm
 * (e.g. "Deserialize error: missing field `sequence`"). A failed IndexedDB
 * open or read is not one: the data may be fine on the next try.
 */
export function isRgbPersistenceError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? "");
  return (
    msg.includes("Deserialize error") || (msg.includes("missing field") && msg.includes("line"))
  );
}

/**
 * Makes room for a new wallet after `isRgbPersistenceError`. RGB state exists
 * nowhere else unless a cloud backup is current, so the snapshot is kept; the
 * next connect then finds it and pauses sends and backup uploads
 * (see previous-data-hold.ts).
 */
export async function keepUnreadableRgbL1Store(network: string): Promise<void> {
  const kept = await setAsideUnreadableSnapshots(network);
  log.warn(`[RGB-L1] Unreadable wallet data kept (${kept.length} snapshots); opening a new wallet`);
}

// Kept in IndexedDB, not chrome.storage, because the popup clears chrome.storage
// right after a reset returns.
const WIPE_PENDING_DB = "kaleido-wallet-wipe-pending";

/** Records that a reset still owes a store delete; survives worker restarts. */
export function markStoreWipePending(): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(WIPE_PENDING_DB);
    req.onsuccess = () => {
      req.result.close();
      resolve();
    };
    req.onerror = () => reject(req.error);
  });
}

/** Checks for the marker without creating it: a missing database aborts its creation. */
export function isStoreWipePending(): Promise<boolean> {
  return new Promise((resolve, reject) => {
    let existed = true;
    const req = indexedDB.open(WIPE_PENDING_DB);
    req.onupgradeneeded = () => {
      existed = false;
      req.transaction?.abort();
    };
    req.onsuccess = () => {
      req.result.close();
      resolve(existed);
    };
    req.onerror = () => (existed ? reject(req.error) : resolve(false));
  });
}

/** Deletes every wallet store, then clears the pending marker. */
export async function completeStoreWipe(): Promise<string[]> {
  const { deleted, verified } = await deleteWalletStores({ keep: [WIPE_PENDING_DB] });
  // An unverified wipe already deleted every known name and a later run could
  // do no better; a marker left behind would wipe the next wallet's stores.
  if (!verified) log.warn("[Reset] Wallet store wipe could not be verified");
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(WIPE_PENDING_DB);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
  return deleted;
}
