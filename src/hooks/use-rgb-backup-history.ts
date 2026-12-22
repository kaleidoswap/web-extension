import { useEffect, useState } from "react";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import {
  parseRgbBackupHistory,
  readRgbBackupHistory,
  type RgbBackupEntry,
} from "@/lib/wallet/rgb-backup-history";

export function useRgbBackupHistory(network: string | undefined): RgbBackupEntry[] {
  const [entries, setEntries] = useState<RgbBackupEntry[]>([]);
  useEffect(() => {
    let active = true;
    const key = STORAGE_KEYS.RGB_L1_BACKUP_HISTORY;
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && changes[key]) {
        setEntries(parseRgbBackupHistory(changes[key].newValue));
      }
    };
    chrome.storage.onChanged.addListener(onChanged);
    readRgbBackupHistory()
      .then((stored) => active && setEntries(stored))
      .catch(() => undefined);
    return () => {
      active = false;
      chrome.storage.onChanged.removeListener(onChanged);
    };
  }, []);
  return entries.filter((entry) => entry.network === network);
}

export function formatAgo(at: number, language: string, now = Date.now()): string {
  const format = new Intl.RelativeTimeFormat(language, { numeric: "auto", style: "short" });
  const minutes = Math.round((at - now) / 60_000);
  if (Math.abs(minutes) < 60) return format.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return format.format(hours, "hour");
  return format.format(Math.round(hours / 24), "day");
}
