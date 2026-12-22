import { useEffect, useState } from "react";

import { isLiquidSyncWarning, type LiquidSyncWarning } from "@/lib/liquid-sync-warning";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

export function useLiquidSyncWarning(): LiquidSyncWarning | null {
  const [warning, setWarning] = useState<LiquidSyncWarning | null>(null);

  useEffect(() => {
    let cancelled = false;
    let sawStorageChange = false;

    const onStorageChanged = (
      changes: { [key: string]: chrome.storage.StorageChange },
      area: string,
    ) => {
      if (area !== "local") return;
      const change = changes[STORAGE_KEYS.LIQUID_SYNC_WARNING];
      if (!change) return;
      sawStorageChange = true;
      setWarning(isLiquidSyncWarning(change.newValue) ? change.newValue : null);
    };

    chrome.storage.onChanged.addListener(onStorageChanged);
    chrome.storage.local
      .get(STORAGE_KEYS.LIQUID_SYNC_WARNING)
      .then((stored) => {
        if (cancelled || sawStorageChange) return;
        const value = stored[STORAGE_KEYS.LIQUID_SYNC_WARNING];
        setWarning(isLiquidSyncWarning(value) ? value : null);
      })
      .catch(() => {
        if (!cancelled && !sawStorageChange) setWarning(null);
      });

    return () => {
      cancelled = true;
      chrome.storage.onChanged.removeListener(onStorageChanged);
    };
  }, []);

  return warning;
}
