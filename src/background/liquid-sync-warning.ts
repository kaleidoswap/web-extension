import { log } from "@/lib/log";
import { sanitizeLiquidSyncWarning } from "@/lib/liquid-sync-warning";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { createSerialQueue } from "@/lib/runtime/serial-queue";

let liquidWarningGeneration = 0;
const liquidWarningStorageQueue = createSerialQueue();

function enqueueLiquidWarningStorage(operation: () => Promise<void>): Promise<void> {
  return liquidWarningStorageQueue(operation).catch((error) => {
    log.error("[Background] Failed to update Liquid sync warning state:", error);
  });
}

/**
 * Starts a new Liquid connection warning session and invalidates older callbacks.
 * The returned function is safe to retain inside a protocol adapter: callbacks
 * from obsolete connections are ignored.
 */
export async function beginLiquidSyncWarningSession(): Promise<(value: unknown) => void> {
  const generation = ++liquidWarningGeneration;
  await enqueueLiquidWarningStorage(async () => {
    await chrome.storage.local.remove(STORAGE_KEYS.LIQUID_SYNC_WARNING);
  });

  return (value: unknown): void => {
    if (generation !== liquidWarningGeneration) return;
    const warning = sanitizeLiquidSyncWarning(value);
    if (!warning) {
      log.warn("[Background] Ignored unknown Liquid sync warning");
      return;
    }

    void enqueueLiquidWarningStorage(async () => {
      // Every clear/write is serialized. Re-check immediately before writing,
      // so an obsolete callback can neither overwrite nor erase a newer warning.
      if (generation !== liquidWarningGeneration) return;
      await chrome.storage.local.set({ [STORAGE_KEYS.LIQUID_SYNC_WARNING]: warning });
      if (generation === liquidWarningGeneration) {
        log.warn(`[Background] ${warning.message}`);
      }
    });
  };
}

/** Invalidates every retained callback and clears the visible warning. */
export async function invalidateLiquidSyncWarningSession(): Promise<void> {
  liquidWarningGeneration += 1;
  await enqueueLiquidWarningStorage(async () => {
    await chrome.storage.local.remove(STORAGE_KEYS.LIQUID_SYNC_WARNING);
  });
}
