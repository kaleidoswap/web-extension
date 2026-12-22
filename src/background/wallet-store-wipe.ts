/**
 * Wallet data the extension and its wallet libraries keep outside
 * chrome.storage. Every IndexedDB database of the extension origin belongs to a
 * wallet: rgb-lib-wasm (`rgb_lib_wallet`, `rgb-l1-*`), bark (`bark-*`), the
 * Arkade SDK (`arkade-wallet-*`, `arkade-batches`, `arkade-service-worker`),
 * Arkade intents (`arkade-intents`), the encrypted RGB copies
 * (`kaleido-rgb-copies`) and the session wrap key (`kaleidoswap-session`). Spark and LWK keep nothing in browser storage.
 */
const KNOWN_DATABASES = [
  "rgb_lib_wallet",
  ...["signetcustom", "signet", "regtest", "testnet", "mainnet"].map((net) => `rgb-l1-${net}`),
  ...["bitcoin", "mainnet", "signet", "mutinynet", "testnet", "regtest"].map(
    (net) => `bark-${net}`,
  ),
  "arkade-batches",
  "arkade-service-worker",
  "arkade-intents",
  "kaleidoswap-session",
  "kaleido-rgb-copies",
];

/**
 * Kept across a reset: the retired Boltz swap store can still hold the claim or
 * refund data of a swap whose funds are locked on chain, and those can be
 * recovered after restoring the seed. wallet-engine keeps it for the same reason.
 */
export const RECOVERY_DATABASES = ["kaleidoswap-arkade-swaps"] as const;

async function listDatabases(): Promise<string[] | null> {
  if (typeof indexedDB.databases !== "function") return null;
  const dbs = await indexedDB.databases();
  return dbs.flatMap(({ name }) => (name ? [name] : []));
}

function deleteDatabase(name: string, blockedTimeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(name);
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`Deleting ${name} is blocked by an open connection`));
    }, blockedTimeoutMs);
    req.onsuccess = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    req.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(req.error ?? new Error(`Deleting ${name} failed`));
    };
  });
}

async function clearCacheStorage(): Promise<void> {
  if (typeof caches === "undefined") return;
  const names = await caches.keys();
  await Promise.all(names.map((name) => caches.delete(name)));
}

type OpfsDirectory = FileSystemDirectoryHandle & { keys(): AsyncIterable<string> };

async function clearOriginPrivateFileSystem(): Promise<void> {
  const storage = typeof navigator === "undefined" ? undefined : navigator.storage;
  if (typeof storage?.getDirectory !== "function") return;
  const root = (await storage.getDirectory()) as OpfsDirectory;
  const names: string[] = [];
  for await (const name of root.keys()) names.push(name);
  for (const name of names) await root.removeEntry(name, { recursive: true });
}

/**
 * Deletes every IndexedDB database except `keep` and {@link RECOVERY_DATABASES},
 * the Cache Storage and the origin private file system, and rejects unless all
 * databases are gone. `verified` is false when the browser cannot list its
 * databases: per-wallet names such as `arkade-wallet-*` are then unknown and
 * the result cannot be checked. Run only after the wallet adapters are closed:
 * an open connection blocks the delete until `blockedTimeoutMs` elapses.
 */
export async function deleteWalletStores({
  keep = [],
  blockedTimeoutMs = 3_000,
}: { keep?: readonly string[]; blockedTimeoutMs?: number } = {}): Promise<{
  deleted: string[];
  verified: boolean;
}> {
  const kept = new Set([...keep, ...RECOVERY_DATABASES]);
  const listed = await listDatabases();
  const names = (listed ?? KNOWN_DATABASES).filter((name) => !kept.has(name));
  const failures: unknown[] = [];
  for (const name of names) {
    await deleteDatabase(name, blockedTimeoutMs).catch((error) => failures.push(error));
  }
  await clearCacheStorage().catch((error) => failures.push(error));
  await clearOriginPrivateFileSystem().catch((error) => failures.push(error));

  const remaining = await listDatabases();
  const left = remaining?.filter((name) => !kept.has(name)) ?? [];
  if (left.length > 0 || failures.length > 0) {
    throw new AggregateError(
      failures,
      left.length > 0
        ? `Wallet stores still present: ${left.join(", ")}`
        : "Deleting the wallet stores failed",
    );
  }
  return { deleted: names, verified: remaining !== null };
}
