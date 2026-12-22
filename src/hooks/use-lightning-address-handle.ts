import { useEffect, useState } from "react";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { isStoredHandle, type StoredHandle } from "@/lib/kaleidoswap-me-types";
import { kaleidoswapMeGetHandle } from "@/lib/runtime/background-api-protocol";

export interface LightningAddressHandleState {
  handle: StoredHandle | null;
  loaded: boolean;
}

/**
 * Live view of the wallet's kaleidoswap.me handle record.
 *
 * The record is written by the background at unpredictable times relative to
 * UI mounts: the post-import auto-link (useLightningAddressLink), the claim
 * screen's revalidation, and claim/refresh/release flows. A one-shot read at
 * mount misses all of those — an imported wallet's Dashboard/Deposit would
 * show "Claim your Lightning Address" even after its existing handle was
 * linked seconds later. Subscribing to storage keeps every surface in sync
 * with whichever context last synced the registry.
 */
export function useLightningAddressHandle(): LightningAddressHandleState {
  const [state, setState] = useState<LightningAddressHandleState>({
    handle: null,
    loaded: false,
  });

  useEffect(() => {
    let cancelled = false;
    let sawStorageChange = false;

    const onStorageChanged = (
      changes: { [key: string]: chrome.storage.StorageChange },
      area: string,
    ) => {
      if (area !== "local") return;
      const change = changes[STORAGE_KEYS.KALEIDOSWAP_ME_HANDLE];
      if (!change) return;
      sawStorageChange = true;
      setState({
        handle: isStoredHandle(change.newValue) ? change.newValue : null,
        loaded: true,
      });
    };
    chrome.storage.onChanged.addListener(onStorageChanged);

    kaleidoswapMeGetHandle()
      .then((handle) => {
        // A storage event that raced ahead of this response is newer — keep it.
        if (!cancelled && !sawStorageChange) setState({ handle, loaded: true });
      })
      .catch(() => {
        if (!cancelled && !sawStorageChange) setState({ handle: null, loaded: true });
      });

    return () => {
      cancelled = true;
      chrome.storage.onChanged.removeListener(onStorageChanged);
    };
  }, []);

  return state;
}
