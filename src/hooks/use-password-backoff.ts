import { useEffect, useState } from "react";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import {
  getRemainingBackoffMs,
  parsePasswordBackoffState,
  readPasswordBackoffState,
} from "@/lib/wallet/password-throttle";

export interface PasswordBackoffHookState {
  remainingMs: number;
  remainingSeconds: number;
  isLockedOut: boolean;
}

/**
 * Tracks the shared persisted password backoff timer from chrome.storage.local
 * so any password prompt disables submit and shows a live countdown.
 */
export function usePasswordBackoff(): PasswordBackoffHookState {
  const [lockedUntil, setLockedUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let active = true;

    void readPasswordBackoffState().then((state) => {
      if (!active) return;
      setLockedUntil(state.lockedUntil);
      setNow(Date.now());
    });

    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName !== "local" || !(STORAGE_KEYS.UNLOCK_THROTTLE in changes)) return;
      const next = parsePasswordBackoffState(changes[STORAGE_KEYS.UNLOCK_THROTTLE]?.newValue);
      setLockedUntil(next.lockedUntil);
      setNow(Date.now());
    };

    chrome.storage?.onChanged?.addListener(onChanged);
    return () => {
      active = false;
      chrome.storage?.onChanged?.removeListener(onChanged);
    };
  }, []);

  const remainingMs = getRemainingBackoffMs({ failures: 0, lockedUntil }, now);
  const isLockedOut = remainingMs > 0;

  useEffect(() => {
    if (!isLockedOut) return;
    const id = window.setInterval(() => {
      setNow(Date.now());
    }, 250);
    return () => window.clearInterval(id);
  }, [isLockedOut, lockedUntil]);

  return {
    remainingMs,
    remainingSeconds: isLockedOut ? Math.max(1, Math.ceil(remainingMs / 1000)) : 0,
    isLockedOut,
  };
}
