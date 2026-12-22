import { deleteRgbCopiesExcept } from "@/background/rgb-local-copies";
import { log } from "@/lib/log";
import { createSerialQueue } from "@/lib/runtime/serial-queue";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import {
  pruneRgbBackupHistory,
  readRgbBackupHistory,
  type RgbBackupEntry,
} from "@/lib/wallet/rgb-backup-history";

interface RgbBackupSyncState {
  /** Changes not uploaded that rgb-lib no longer reports, after a file export. */
  owed?: boolean;
  /** Networks where an older state was restored: the server may hold a newer one. */
  held?: string[];
  failures?: number;
  /** Store and server version of the conflict the user was told about. */
  conflictNotified?: string;
  fileReminderAt?: number;
}

const writes = createSerialQueue();

export async function readRgbBackupSync(): Promise<RgbBackupSyncState> {
  const key = STORAGE_KEYS.RGB_L1_BACKUP_SYNC;
  return { ...((await chrome.storage.local.get(key))[key] as RgbBackupSyncState | undefined) };
}

export function updateRgbBackupSync(change: Partial<RgbBackupSyncState>): Promise<void> {
  return writes(async () => {
    const state = { ...(await readRgbBackupSync()), ...change };
    await chrome.storage.local.set({ [STORAGE_KEYS.RGB_L1_BACKUP_SYNC]: state });
  });
}

/** Uploads on this network wait for the user's choice, or no longer do. */
export function setRgbUploadsHeld(network: string, held: boolean): Promise<void> {
  return writes(async () => {
    const state = await readRgbBackupSync();
    const others = (state.held ?? []).filter((name) => name !== network);
    const next = { ...state, held: held ? [...others, network] : others };
    await chrome.storage.local.set({ [STORAGE_KEYS.RGB_L1_BACKUP_SYNC]: next });
  });
}

/** Adds or replaces entries, then drops what exceeds the limits. Best-effort. */
export function updateRgbBackupHistory(
  change: (entries: RgbBackupEntry[]) => RgbBackupEntry[],
): Promise<void> {
  return writes(() => applyHistory(change)).catch((error) =>
    log.warn("[RGB backup] Could not update the history:", error),
  );
}

/** Saves a copy and lists it in one step: an update in between would delete it as unlisted. */
export function addRgbBackupCopy(entry: RgbBackupEntry, save: () => Promise<void>): Promise<void> {
  return writes(async () => {
    await save();
    await applyHistory((entries) => [entry, ...entries]);
  });
}

async function applyHistory(change: (entries: RgbBackupEntry[]) => RgbBackupEntry[]) {
  const entries = pruneRgbBackupHistory(change(await readRgbBackupHistory()));
  await chrome.storage.local.set({ [STORAGE_KEYS.RGB_L1_BACKUP_HISTORY]: entries });
  const kept = new Set(entries.filter((e) => e.hasCopy).map((e) => e.id));
  await deleteRgbCopiesExcept(kept);
}
