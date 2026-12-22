import { beforeEach, describe, expect, it } from "vitest";
import { applyWalletStateBroadcast } from "@/hooks/use-app-initializer";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { useWalletStore } from "@/store/wallet-store";
import type { WalletStatePayload } from "@/store/slices/types";

function payload(walletStatus: WalletStatePayload["walletStatus"]): WalletStatePayload {
  return {
    walletStatus,
    protocols: {
      spark: "unconfigured",
      arkade: "unconfigured",
      bark: "unconfigured",
      rgb: "unconfigured",
      rgbL1: "unconfigured",
      liquid: "unconfigured",
    },
    rgbConfigured: false,
    rgbL1Configured: false,
    liquidConfigured: false,
    barkConfigured: false,
    activeProtocol: null,
  } as WalletStatePayload;
}

describe("auto-lock setting", () => {
  it("persists the chosen timeout where the background reads it", async () => {
    useWalletStore.getState().setLockTimeout(-1);
    const stored = await chrome.storage.local.get([STORAGE_KEYS.LOCK_TIMEOUT]);
    expect(stored[STORAGE_KEYS.LOCK_TIMEOUT]).toBe(-1);

    useWalletStore.getState().setLockTimeout(60_000);
    const updated = await chrome.storage.local.get([STORAGE_KEYS.LOCK_TIMEOUT]);
    expect(updated[STORAGE_KEYS.LOCK_TIMEOUT]).toBe(60_000);
  });
});

describe("background lock broadcast", () => {
  beforeEach(() => {
    useWalletStore.setState({
      isLocked: false,
      walletStatus: "connected",
      masterMnemonic: "abandon ".repeat(11) + "about",
      currentView: "dashboard",
    });
  });

  it("locks the UI when the background moves to locked", () => {
    applyWalletStateBroadcast(payload("locked"));
    const state = useWalletStore.getState();
    expect(state.isLocked).toBe(true);
    expect(state.masterMnemonic).toBeNull();
    expect(state.currentView).toBe("lock-screen");
  });

  it("keeps a popup-side unlock the background hasn't processed yet", () => {
    useWalletStore.setState({ walletStatus: "locked" });
    applyWalletStateBroadcast(payload("locked"));
    expect(useWalletStore.getState().isLocked).toBe(false);
  });

  it("ignores non-lock broadcasts", () => {
    applyWalletStateBroadcast(payload("unlocking"));
    expect(useWalletStore.getState().isLocked).toBe(false);
  });
});
