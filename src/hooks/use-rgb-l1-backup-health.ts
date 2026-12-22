import { useEffect, useState } from "react";

import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

/** Outcome and time of the last RGB-L1 cloud backup upload, if any ran. */
export interface RgbL1BackupHealth {
  at: number;
  ok: boolean;
  /** Local state changed after the last upload, which has not run yet. */
  pending?: boolean;
}

export function parseRgbL1BackupHealth(value: unknown): RgbL1BackupHealth | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.at !== "number" || !Number.isFinite(v.at) || typeof v.ok !== "boolean") return null;
  return { at: v.at, ok: v.ok, pending: v.pending === true };
}

export function useRgbL1BackupHealth(): RgbL1BackupHealth | null {
  const [health, setHealth] = useState<RgbL1BackupHealth | null>(null);

  useEffect(() => {
    let cancelled = false;
    let sawStorageChange = false;
    const key = STORAGE_KEYS.RGB_L1_VSS_LAST_BACKUP;
    const onStorageChanged = (
      changes: { [key: string]: chrome.storage.StorageChange },
      area: string,
    ) => {
      if (area !== "local" || !changes[key]) return;
      sawStorageChange = true;
      setHealth(parseRgbL1BackupHealth(changes[key].newValue));
    };
    chrome.storage.onChanged.addListener(onStorageChanged);
    chrome.storage.local
      .get(key)
      .then((stored) => {
        if (!cancelled && !sawStorageChange) setHealth(parseRgbL1BackupHealth(stored[key]));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      chrome.storage.onChanged.removeListener(onStorageChanged);
    };
  }, []);

  return health;
}
