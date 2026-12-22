import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { isRgbL1InconsistentError } from "@/lib/wallet/rgb-l1-inconsistency";

const FLAG = STORAGE_KEYS.RGB_L1_PREVIOUS_DATA;
const ACKED = STORAGE_KEYS.RGB_L1_PREVIOUS_DATA_ACKED;

const DB_NAME = "rgb_lib_wallet";
const STORE_NAME = "snapshots";

/**
 * Snapshots of this build are kept under their own data directory, so earlier
 * builds' snapshots in the same database are neither read nor overwritten.
 */
export const RGB_L1_DATA_DIR_PREFIX = "rgb-l1-b5-";

/** Where snapshots this build could not read are kept, outside the paths rgb-lib opens. */
const UNREADABLE_PREFIX = "rgb-l1-unreadable-";

/** rgb-lib's network name for a host network label; null when unknown. */
export function rgbLibNetworkName(network: string): string | null {
  switch (network.toLowerCase()) {
    case "mainnet":
    case "bitcoin":
      return "Mainnet";
    case "testnet":
      return "Testnet";
    case "signet":
      return "Signet";
    case "regtest":
      return "Regtest";
    case "signetcustom":
    case "customsignet":
    case "mutinynet":
      return "SignetCustom";
    default:
      return null;
  }
}

function rgbNetworkSlug(network: string): string | null {
  return rgbLibNetworkName(network)?.toLowerCase() ?? null;
}

export function rgbL1DataDir(network: string): string | undefined {
  const slug = rgbNetworkSlug(network);
  return slug ? `${RGB_L1_DATA_DIR_PREFIX}${slug}` : undefined;
}

/** Opens the snapshot database only if it exists: a missing one aborts its creation. */
function openExisting(): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    let existed = true;
    const req = indexedDB.open(DB_NAME);
    req.onupgradeneeded = () => {
      existed = false;
      req.transaction?.abort();
    };
    req.onsuccess = () => {
      if (existed) resolve(req.result);
      else {
        req.result.close();
        resolve(null);
      }
    };
    req.onerror = () => (existed ? reject(req.error) : resolve(null));
  });
}

async function withSnapshotStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => Promise<T>,
  empty: T,
): Promise<T> {
  const db = await openExisting();
  if (!db) return empty;
  try {
    if (!db.objectStoreNames.contains(STORE_NAME)) return empty;
    return await run(db.transaction(STORE_NAME, mode).objectStore(STORE_NAME));
  } finally {
    db.close();
  }
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function allSnapshotKeys(): Promise<string[]> {
  return withSnapshotStore(
    "readonly",
    async (store) =>
      (await request(store.getAllKeys())).filter((k): k is string => typeof k === "string"),
    [],
  );
}

/** This build's saved wallet state of one network, by snapshot key. */
export async function readRgbL1Snapshots(network: string): Promise<Record<string, string>> {
  const dir = rgbL1DataDir(network);
  if (!dir) throw new Error(`Unknown RGB network: ${network}`);
  return withSnapshotStore(
    "readonly",
    async (store) => {
      const found: Record<string, string> = {};
      for (const key of await request(store.getAllKeys())) {
        if (typeof key !== "string" || !key.startsWith(`${dir}/`)) continue;
        const value: unknown = await request(store.get(key));
        if (typeof value === "string") found[key] = value;
      }
      return found;
    },
    {},
  );
}

/** Replaces the saved state of one network in a single transaction. */
export async function replaceRgbL1Snapshots(
  network: string,
  snapshots: Record<string, string>,
): Promise<void> {
  const dir = rgbL1DataDir(network);
  const entries = Object.entries(snapshots);
  if (!dir || entries.length === 0 || entries.some(([key]) => !key.startsWith(`${dir}/`))) {
    throw new Error("The RGB state does not belong to this network");
  }
  const replaced = await withSnapshotStore(
    "readwrite",
    async (store) => {
      const committed = new Promise<void>((resolve, reject) => {
        store.transaction.oncomplete = () => resolve();
        store.transaction.onabort = () => reject(store.transaction.error);
      });
      for (const [key, value] of entries) store.put(value, key);
      await committed;
      return true;
    },
    false,
  );
  if (!replaced) throw new Error("The RGB wallet store was not found");
}

/**
 * Moves this build's snapshots of one network aside, unchanged, so a new wallet
 * can open while the data stays for a build that reads it. Copy and delete share
 * one transaction. Returns the new keys.
 */
export async function setAsideUnreadableSnapshots(network: string): Promise<string[]> {
  const dir = rgbL1DataDir(network);
  const slug = rgbNetworkSlug(network);
  if (!dir || !slug) throw new Error(`Unknown RGB network: ${network}`);
  return withSnapshotStore(
    "readwrite",
    async (store) => {
      const keys = (await request(store.getAllKeys())).filter(
        (k): k is string => typeof k === "string" && k.startsWith(`${dir}/`),
      );
      const moved: string[] = [];
      for (const key of keys) {
        const target = `${UNREADABLE_PREFIX}${slug}${key.slice(dir.length)}/${Date.now()}`;
        // add, not put: never replace a snapshot set aside before
        await request(store.add(await request(store.get(key)), target));
        await request(store.delete(key));
        moved.push(target);
      }
      return moved;
    },
    [],
  );
}

/**
 * Snapshots earlier builds saved for this wallet: `rgb-l1-<network>/<fingerprint>`,
 * with or without a trailing network name, and those set aside as unreadable.
 */
export async function findPreviousSnapshotKeys(
  network: string,
  fingerprint: string,
): Promise<string[]> {
  const slug = rgbNetworkSlug(network);
  if (!slug || !fingerprint) return [];
  const prefixes = [`rgb-l1-${slug}`, `${UNREADABLE_PREFIX}${slug}`].map(
    (dir) => `${dir}/${fingerprint}`,
  );
  return (await allSnapshotKeys()).filter((k) =>
    prefixes.some((prefix) => k === prefix || k.startsWith(`${prefix}/`)),
  );
}

/**
 * While an earlier build's data for this wallet is unacknowledged, the new
 * wallet does not know which outputs carried RGB assets: a receive, UTXO
 * creation or send could pick one and destroy the assets on it, and so could
 * a bitcoin send or a signed PSBT. Uploading a cloud backup is refused too:
 * the fresh wallet's empty state would be written over the backup that holds
 * the earlier assets (the store keeps one backup per wallet and network, which
 * a build of this wallet's earlier versions wrote under the same key). These
 * calls stay refused until a backup is restored or the user confirms there is
 * nothing to keep. A cloud restore is not among them.
 */
export const PREVIOUS_DATA_HELD_METHODS = [
  "sendAsset",
  "sendRecipients",
  "createRgbInvoice",
  "receiveRgb",
  "createRgbUtxos",
  "issueAssetNia",
  "issueAssetUda",
  "issueAssetCfa",
  "burnRgbAsset",
  "prepareInstantOfferOutput",
  "createInstantOffer",
  "cancelInstantOffer",
  "beginInstantOfferPurchase",
  "completeInstantOfferPurchase",
  "fundRgbHtlcLock",
  "acceptRgbHtlcLock",
  "prepareRgbHtlcSpend",
  "applyRgbHtlcOperation",
  "provideRgbHtlcReceive",
  "sendBtcOnchain",
  "signPsbt",
  "signRgbPsbt",
  "vssBackup",
  "ensureInitialBackup",
] as const;

export const PREVIOUS_DATA_HOLD_MESSAGE =
  "Data from an earlier version of this wallet was found and left untouched. RGB receives and " +
  "sends, bitcoin sends and cloud backup uploads from this account are paused so that data " +
  "is not overwritten. Restore your cloud backup, or continue with a new RGB wallet.";

export class RgbPreviousDataHoldError extends Error {
  readonly code = "RGB_PREVIOUS_DATA_PENDING";
  constructor() {
    super(PREVIOUS_DATA_HOLD_MESSAGE);
    this.name = "RgbPreviousDataHoldError";
  }
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/** Connects and restores that have not finished, and a hold the flag could not record. */
let checking = 0;
let unrecorded = false;

/** Fails closed: a check in progress, an unwritten hold or an unreadable flag count as held. */
export async function isPreviousDataHeld(): Promise<boolean> {
  if (checking > 0 || unrecorded) return true;
  try {
    return Boolean((await chrome.storage.local.get(FLAG))[FLAG]);
  } catch {
    return true;
  }
}

/** Refuses the held methods while `run` replaces the wallet state. */
export async function holdRgbWhile<T>(run: () => Promise<T>): Promise<T> {
  checking++;
  try {
    return await run();
  } finally {
    checking--;
  }
}

/** Records the keys as acknowledged and lifts the hold. */
export async function acknowledgePreviousData(): Promise<void> {
  const stored = await chrome.storage.local.get([FLAG, ACKED]);
  const flag = stored[FLAG] as { keys?: unknown } | undefined;
  const acked = new Set([...stringList(stored[ACKED]), ...stringList(flag?.keys)]);
  await chrome.storage.local.set({ [ACKED]: [...acked] });
  await chrome.storage.local.remove(FLAG);
  unrecorded = false;
}

/** Records snapshot keys the user chose to leave behind, so they never hold the wallet. */
export async function acknowledgeSnapshotKeys(keys: readonly string[]): Promise<void> {
  if (keys.length === 0) return;
  const acked = new Set([...stringList((await chrome.storage.local.get(ACKED))[ACKED]), ...keys]);
  await chrome.storage.local.set({ [ACKED]: [...acked] });
}

/**
 * Sets the hold when earlier snapshots exist that the user has not
 * acknowledged, and clears a stale one. A check that cannot run holds.
 */
export async function checkPreviousData(network: string, fingerprint: () => string): Promise<void> {
  const hold = async (value: Record<string, unknown>) => {
    try {
      await chrome.storage.local.set({ [FLAG]: { at: Date.now(), ...value } });
      unrecorded = false;
    } catch {
      unrecorded = true;
    }
  };
  try {
    const fp = fingerprint();
    if (!fp || !rgbNetworkSlug(network)) throw new Error("wallet identity unavailable");
    const keys = await findPreviousSnapshotKeys(network, fp);
    const acked = new Set(stringList((await chrome.storage.local.get(ACKED))[ACKED]));
    const pending = keys.filter((k) => !acked.has(k));
    if (pending.length === 0) {
      await chrome.storage.local.remove(FLAG);
      unrecorded = false;
      return;
    }
    await hold({ keys: pending });
  } catch {
    await hold({ keys: [], checkFailed: true });
  }
}

const GUARDED = Symbol("rgbPreviousDataGuarded");

/**
 * Wraps the held methods so each call checks the hold first. Call it after
 * every connect: the adapter re-defines its HTLC methods there. Methods that
 * are already wrapped, or absent, are left alone.
 */
export function guardRgbMethodsForPreviousData(
  adapter: object,
  isHeld: () => Promise<boolean> = isPreviousDataHeld,
): void {
  const target = adapter as Record<string | symbol, unknown>;
  for (const name of PREVIOUS_DATA_HELD_METHODS) {
    const original = target[name];
    if (typeof original !== "function" || (original as { [GUARDED]?: true })[GUARDED]) continue;
    const guarded = async function (this: unknown, ...args: unknown[]) {
      if (await isHeld()) throw new RgbPreviousDataHoldError();
      return (original as (...a: unknown[]) => unknown).apply(this ?? adapter, args);
    };
    Object.defineProperty(guarded, GUARDED, { value: true });
    Object.defineProperty(target, name, { value: guarded, configurable: true, writable: true });
  }
}

/** Tells the popup why the wallet stays offline. Best-effort. */
async function recordOutdated(outdated: boolean): Promise<void> {
  const key = STORAGE_KEYS.RGB_L1_OUTDATED;
  try {
    if (outdated) await chrome.storage.local.set({ [key]: { at: Date.now() } });
    else await chrome.storage.local.remove(key);
  } catch {
    /* storage unavailable */
  }
}

/**
 * Connects under this build's own data directory, then guards the adapter and
 * checks for earlier data. The hold is in place before connect returns.
 */
export function holdRgbForPreviousData(
  adapter: object,
  fingerprintOf: (config: { network?: string; mnemonic?: string }) => string,
): void {
  const target = adapter as { connect: (config: unknown) => Promise<unknown> };
  const connect = target.connect.bind(adapter);
  target.connect = async (config: unknown) => {
    const cfg = (config ?? {}) as { network?: string; mnemonic?: string; dataDir?: string };
    const dataDir = cfg.dataDir ?? (cfg.network ? rgbL1DataDir(cfg.network) : undefined);
    // Held from the start of connect until its own check has finished.
    checking++;
    try {
      const unchecked = (cfg as { skipConsistencyCheck?: boolean }).skipConsistencyCheck === true;
      const result = await connect(dataDir ? { ...cfg, dataDir } : cfg).then(
        async (value) => {
          if (!unchecked) await recordOutdated(false);
          return value;
        },
        async (error: unknown) => {
          if (isRgbL1InconsistentError(error)) await recordOutdated(true);
          throw error;
        },
      );
      guardRgbMethodsForPreviousData(adapter);
      await checkPreviousData(cfg.network ?? "", () => fingerprintOf(cfg));
      return result;
    } finally {
      checking--;
    }
  };
}
