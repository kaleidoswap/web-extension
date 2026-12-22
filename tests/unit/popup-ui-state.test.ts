import { beforeEach, describe, expect, it, vi } from "vitest";

import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage, mockStorageSet, seedStorage } from "./setup";

describe("popup UI state persistence", () => {
  beforeEach(() => {
    vi.resetModules();
    clearStorage();
    vi.clearAllMocks();
  });

  it("keeps the last recoverable unlocked view when the popup moves to lock-screen", async () => {
    const { buildPersistedPopupUiState } = await import("@/lib/popup-ui-state");

    const previous: import("@/lib/popup-ui-state").PersistedPopupUiState = {
      onboardingStep: "accounts",
      lastUnlockedView: "asset-detail",
      dashboardTab: "activity",
      depositPreSelectedAssetId: "rgb-1",
      withdrawPreSelectedAssetId: null,
      selectedAssetId: "rgb-1",
      selectedAsset: { asset_id: "rgb-1", ticker: "RGB", name: "RGB Asset", precision: 8 } as any,
    };

    const next = buildPersistedPopupUiState(
      {
        onboardingStep: "accounts",
        currentView: "lock-screen",
        dashboardTab: "activity",
        depositPreSelectedAssetId: "rgb-1",
        withdrawPreSelectedAssetId: null,
        selectedAssetId: "rgb-1",
        selectedAsset: { asset_id: "rgb-1", ticker: "RGB", name: "RGB Asset", precision: 8 } as any,
      } as any,
      previous,
    );

    expect(next.lastUnlockedView).toBe("asset-detail");
    expect(next.selectedAssetId).toBe("rgb-1");
  });

  it("restarts secret-dependent onboarding after a cold popup start", async () => {
    const { resolveOnboardingPopupUiState } = await import("@/lib/popup-ui-state");

    const recovered = resolveOnboardingPopupUiState({
      onboardingStep: "networks",
      onboardingFlow: "import",
      importNetworkSet: "test",
      lastUnlockedView: "dashboard",
      dashboardTab: "assets",
      depositPreSelectedAssetId: null,
      withdrawPreSelectedAssetId: null,
      selectedAssetId: null,
      selectedAsset: null,
    });

    expect(recovered).toEqual({
      currentView: "onboarding",
      onboardingStep: "import",
      onboardingFlow: "import",
      importNetworkSet: "test",
    });
  });

  it("falls back to dashboard when asset-detail has no asset context to recover", async () => {
    const { resolveUnlockedPopupUiState } = await import("@/lib/popup-ui-state");

    const recovered = resolveUnlockedPopupUiState({
      onboardingStep: "accounts",
      lastUnlockedView: "asset-detail",
      dashboardTab: "activity",
      depositPreSelectedAssetId: null,
      withdrawPreSelectedAssetId: null,
      selectedAssetId: null,
      selectedAsset: null,
    });

    expect(recovered.currentView).toBe("dashboard");
    expect(recovered.dashboardTab).toBe("activity");
  });

  it("persists the recovered popup snapshot into chrome storage", async () => {
    const { persistPopupUiState } = await import("@/lib/popup-ui-state");

    // persistPopupUiState now takes an already-selected PersistedPopupUiState
    // (the selection happens in the store subscribe selector, so the
    // persistor cannot read the master mnemonic / other secrets).
    await persistPopupUiState({
      onboardingStep: "accounts",
      lastUnlockedView: "settings",
      dashboardTab: "activity",
      depositPreSelectedAssetId: null,
      withdrawPreSelectedAssetId: "rgb-1",
      selectedAssetId: "rgb-1",
      selectedAsset: { asset_id: "rgb-1", ticker: "RGB", name: "RGB Asset", precision: 8 } as any,
    });

    expect(mockStorageSet).toHaveBeenCalledWith({
      [STORAGE_KEYS.POPUP_UI_STATE]: JSON.stringify({
        onboardingStep: "accounts",
        lastUnlockedView: "settings",
        dashboardTab: "activity",
        depositPreSelectedAssetId: null,
        withdrawPreSelectedAssetId: "rgb-1",
        selectedAssetId: "rgb-1",
        selectedAsset: { asset_id: "rgb-1", ticker: "RGB", name: "RGB Asset", precision: 8 },
      }),
    });
  });

  it("restores the selected import networks after the popup module is recreated", async () => {
    const state = await import("@/lib/popup-ui-state");
    await state.persistPopupUiState({
      ...state.getCachedPersistedPopupUiState(),
      onboardingFlow: "import",
      onboardingStep: "passkey",
      importNetworkSet: "test",
    });
    vi.resetModules();
    const reopened = await import("@/lib/popup-ui-state");
    const saved = await reopened.loadPersistedPopupUiState();
    expect(reopened.resolveOnboardingPopupUiState(saved, true)).toMatchObject({
      currentView: "lock-screen",
      onboardingFlow: "import",
      importNetworkSet: "test",
    });
    expect(reopened.resolveOnboardingPopupUiState(null).importNetworkSet).toBe("mainnet");
  });

  it("loads the last stored popup snapshot from chrome storage", async () => {
    seedStorage({
      [STORAGE_KEYS.POPUP_UI_STATE]: JSON.stringify({
        onboardingStep: "backup",
        lastUnlockedView: "settings",
        dashboardTab: "assets",
        depositPreSelectedAssetId: "rgb-1",
        withdrawPreSelectedAssetId: null,
        selectedAssetId: "rgb-1",
        selectedAsset: { asset_id: "rgb-1", ticker: "RGB", name: "RGB Asset", precision: 8 },
      }),
    });

    const { loadPersistedPopupUiState } = await import("@/lib/popup-ui-state");
    const loaded = await loadPersistedPopupUiState();

    expect(loaded).toEqual({
      onboardingStep: "backup",
      lastUnlockedView: "settings",
      dashboardTab: "assets",
      depositPreSelectedAssetId: "rgb-1",
      withdrawPreSelectedAssetId: null,
      selectedAssetId: "rgb-1",
      selectedAsset: { asset_id: "rgb-1", ticker: "RGB", name: "RGB Asset", precision: 8 },
    });
  });

  it("migrates the serialized pre-rename Lightning settings route", async () => {
    seedStorage({
      [STORAGE_KEYS.POPUP_UI_STATE]: JSON.stringify({
        onboardingStep: "accounts",
        lastUnlockedView: "settings-vanilla-lightning-nwc",
        dashboardTab: "assets",
      }),
    });

    const { loadPersistedPopupUiState, resolveUnlockedPopupUiState } =
      await import("@/lib/popup-ui-state");
    const loaded = await loadPersistedPopupUiState();

    expect(loaded?.lastUnlockedView).toBe("settings-lightning-nwc");
    expect(resolveUnlockedPopupUiState(loaded).currentView).toBe("settings-lightning-nwc");
  });
});
