import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

/** What a wallet state held when it was recorded; null when it could not be read. */
export interface RgbStateSummary {
  assets: number | null;
  transfers: number | null;
}

/**
 * `local`: copy kept in this browser only. `cloud`: uploaded to the VSS server.
 * `file`: exported by the user. `beforeRestore`: the state a restore replaced.
 */
export type RgbBackupKind = "local" | "cloud" | "file" | "beforeRestore";

export interface RgbBackupEntry extends RgbStateSummary {
  id: string;
  at: number;
  kind: RgbBackupKind;
  network: string;
  /** Server version of a `cloud` entry. */
  version?: number;
  /** An encrypted copy under `id` can be restored from this browser. */
  hasCopy?: boolean;
  /** rgb-lib's time of the last wallet operation in the copy. */
  operation?: string;
}

const KINDS: readonly RgbBackupKind[] = ["local", "cloud", "file", "beforeRestore"];
const MAX_ENTRIES = 20;
const MAX_STATE_COPIES = 5;
const MAX_BEFORE_RESTORE_COPIES = 2;

/** A file export older than this, with changes since, is worth renewing. */
export const FILE_BACKUP_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export function parseRgbBackupHistory(value: unknown): RgbBackupEntry[] {
  if (!Array.isArray(value)) return [];
  return value.filter((raw): raw is RgbBackupEntry => {
    const e = raw as Partial<RgbBackupEntry> | null;
    return (
      !!e &&
      typeof e.id === "string" &&
      typeof e.at === "number" &&
      Number.isFinite(e.at) &&
      typeof e.network === "string" &&
      KINDS.includes(e.kind as RgbBackupKind)
    );
  });
}

export async function readRgbBackupHistory(): Promise<RgbBackupEntry[]> {
  const key = STORAGE_KEYS.RGB_L1_BACKUP_HISTORY;
  return parseRgbBackupHistory((await chrome.storage.local.get(key))[key]);
}

/**
 * Newest first, limited per network. The newest file export stays whatever its
 * age, since the reminder to renew it depends on it.
 */
export function pruneRgbBackupHistory(entries: readonly RgbBackupEntry[]): RgbBackupEntry[] {
  const count = new Map<string, number>();
  const take = (key: string, max: number) => {
    const used = count.get(key) ?? 0;
    count.set(key, used + 1);
    return used < max;
  };
  return [...entries]
    .sort((a, b) => b.at - a.at)
    .flatMap((entry) => {
      const { network, kind } = entry;
      const newestFile = kind === "file" && take(`${network}:file`, 1);
      if (!take(`${network}:all`, MAX_ENTRIES) && !newestFile) return [];
      if (!entry.hasCopy) return [entry];
      const keepCopy =
        kind === "beforeRestore"
          ? take(`${network}:before`, MAX_BEFORE_RESTORE_COPIES)
          : take(`${network}:state`, MAX_STATE_COPIES);
      return [keepCopy ? entry : { ...entry, hasCopy: false }];
    });
}

export function isFileBackupDue(
  entries: readonly RgbBackupEntry[],
  network: string,
  now = Date.now(),
): boolean {
  const own = entries.filter((e) => e.network === network);
  const file = own.find((e) => e.kind === "file");
  if (!file) return true;
  return now - file.at > FILE_BACKUP_MAX_AGE_MS && own.some((e) => e.at > file.at);
}
