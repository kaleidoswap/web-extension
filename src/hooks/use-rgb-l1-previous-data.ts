import { useCallback, useEffect, useState } from "react";

import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { acknowledgePreviousData } from "@/protocols/rgb-l1/previous-data-hold";

const KEY = STORAGE_KEYS.RGB_L1_PREVIOUS_DATA;

/** Whether earlier-version RGB data is waiting for the user, and a way to continue past it. */
export function useRgbL1PreviousData(): { pending: boolean; acknowledge: () => void } {
  const [pending, setPending] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let sawChange = false;
    const onChanged = (changes: { [key: string]: chrome.storage.StorageChange }, area: string) => {
      if (area !== "local" || !changes[KEY]) return;
      sawChange = true;
      setPending(Boolean(changes[KEY].newValue));
    };
    chrome.storage.onChanged.addListener(onChanged);
    chrome.storage.local
      .get(KEY)
      .then((stored) => {
        if (!cancelled && !sawChange) setPending(Boolean(stored[KEY]));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      chrome.storage.onChanged.removeListener(onChanged);
    };
  }, []);

  const acknowledge = useCallback(() => {
    setPending(false);
    acknowledgePreviousData().catch(() => undefined);
  }, []);

  return { pending, acknowledge };
}
