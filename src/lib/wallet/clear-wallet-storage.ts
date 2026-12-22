import { log } from "@/lib/log";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

/** Device preferences that are not wallet data and outlive a wallet reset. */
const KEPT_ACROSS_RESET = [STORAGE_KEYS.LANGUAGE] as const;

/**
 * Clears chrome.storage.local and chrome.storage.session for a wallet reset,
 * keeping the device preferences in {@link KEPT_ACROSS_RESET}.
 */
export async function clearWalletStorage(): Promise<void> {
  const kept = await chrome.storage.local.get([...KEPT_ACROSS_RESET]).catch((error: unknown) => {
    log.warn("[Reset] Reading the preferences to keep failed:", error);
    return {} as Record<string, unknown>;
  });
  await Promise.all([chrome.storage.local.clear(), chrome.storage.session.clear()]);
  const restore = Object.fromEntries(
    Object.entries(kept).filter(([, value]) => value !== undefined && value !== null),
  );
  if (Object.keys(restore).length === 0) return;
  // Losing a preference must not abort the reset once the wallet data is gone.
  await chrome.storage.local.set(restore).catch((error: unknown) => {
    log.warn("[Reset] Restoring the kept preferences failed:", error);
  });
}
