import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

export type StoredProtocols = Record<string, Record<string, unknown>>;

let writes: Promise<unknown> = Promise.resolve();

/**
 * Read-modify-write of the stored protocols config, serialized within the
 * background so one handler's write cannot drop another's. Re-reads storage
 * each time; callers must not write back a copy read before an await.
 */
export function updateStoredProtocols(
  mutate: (protocols: StoredProtocols) => void,
): Promise<StoredProtocols> {
  const run = writes.then(async () => {
    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    const protocols = { ...((stored[STORAGE_KEYS.PROTOCOLS] ?? {}) as StoredProtocols) };
    mutate(protocols);
    await chrome.storage.local.set({ [STORAGE_KEYS.PROTOCOLS]: protocols });
    return protocols;
  });
  writes = run.catch(() => undefined);
  return run;
}
