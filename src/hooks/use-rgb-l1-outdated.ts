import { useEffect, useState } from "react";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

const KEY = STORAGE_KEYS.RGB_L1_OUTDATED;

/** Whether the saved RGB-L1 state is older than the chain, which keeps the account offline. */
export function useRgbL1Outdated(): boolean {
  const [outdated, setOutdated] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let sawChange = false;
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "local" || !changes[KEY]) return;
      sawChange = true;
      setOutdated(Boolean(changes[KEY].newValue));
    };
    chrome.storage.onChanged.addListener(onChanged);
    chrome.storage.local
      .get(KEY)
      .then((stored) => {
        if (!cancelled && !sawChange) setOutdated(Boolean(stored[KEY]));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      chrome.storage.onChanged.removeListener(onChanged);
    };
  }, []);
  return outdated;
}
