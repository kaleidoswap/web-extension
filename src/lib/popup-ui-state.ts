import { log } from "@/lib/log";
import { chromeStorage } from "@/lib/runtime/chrome-storage";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import type { AssetsSlice, AuthSlice, UiSlice, WalletStore } from "@/store/slices/types";

export interface PersistedPopupUiState {
  onboardingStep: AuthSlice["onboardingStep"];
  onboardingFlow?: AuthSlice["onboardingFlow"];
  importNetworkSet?: AuthSlice["importNetworkSet"];
  lastUnlockedView: UiSlice["currentView"];
  dashboardTab: UiSlice["dashboardTab"];
  depositPreSelectedAssetId: UiSlice["depositPreSelectedAssetId"];
  withdrawPreSelectedAssetId: UiSlice["withdrawPreSelectedAssetId"];
  selectedAssetId: AssetsSlice["selectedAssetId"];
  selectedAsset: AssetsSlice["selectedAsset"];
}

const DEFAULT_PERSISTED_POPUP_UI_STATE: PersistedPopupUiState = {
  onboardingStep: "welcome",
  lastUnlockedView: "dashboard",
  dashboardTab: "assets",
  depositPreSelectedAssetId: null,
  withdrawPreSelectedAssetId: null,
  selectedAssetId: null,
  selectedAsset: null,
};

const RECOVERABLE_UNLOCKED_VIEWS = new Set<UiSlice["currentView"]>([
  "dashboard",
  "deposit",
  "withdraw",
  "swap",
  "asset-detail",
  "activity-list",
  "usdb",
  "bridge",
  "settings",
  "settings-nostr",
  "settings-nostr-account",
  "settings-lightning-nwc",
  "settings-change-password",
  "settings-passkey-login",
  "settings-backup",
  "settings-connected-sites",
  "settings-security",
  "settings-networks",
  "settings-rgb-node",
  "settings-account-rgb",
  "settings-account-rgb-l1",
  "settings-rgb-utxos",
  "settings-rgb-backup",
  "settings-rgb-issue",
  "settings-rgb-offers",
  "settings-account-liquid",
  "settings-account-bark",
  "settings-account-spark",
  "settings-account-arkade",
  "settings-experimental",
  "settings-about",
  "settings-arkade",
  "settings-arkade-intents",
]);

let cachedPersistedPopupUiState: PersistedPopupUiState = DEFAULT_PERSISTED_POPUP_UI_STATE;

function mergeWithDefaults(
  value: Partial<PersistedPopupUiState> | null | undefined,
): PersistedPopupUiState {
  return {
    ...DEFAULT_PERSISTED_POPUP_UI_STATE,
    ...(value ?? {}),
  };
}

export function isRecoverableUnlockedView(view: UiSlice["currentView"]): boolean {
  return RECOVERABLE_UNLOCKED_VIEWS.has(view);
}

export function getCachedPersistedPopupUiState(): PersistedPopupUiState {
  return cachedPersistedPopupUiState;
}

export function buildPersistedPopupUiState(
  state: WalletStore,
  previous: PersistedPopupUiState = cachedPersistedPopupUiState,
): PersistedPopupUiState {
  return {
    onboardingStep: state.onboardingStep,
    onboardingFlow: state.onboardingFlow,
    importNetworkSet: state.importNetworkSet,
    lastUnlockedView: isRecoverableUnlockedView(state.currentView)
      ? state.currentView
      : previous.lastUnlockedView,
    dashboardTab: state.dashboardTab,
    depositPreSelectedAssetId: state.depositPreSelectedAssetId,
    withdrawPreSelectedAssetId: state.withdrawPreSelectedAssetId,
    selectedAssetId: state.selectedAssetId,
    selectedAsset: state.selectedAsset,
  };
}

/**
 * Persist an already-selected UI snapshot. Accepting `PersistedPopupUiState`
 * (not the full `WalletStore`) is a hard security boundary: the caller must
 * be a selector subscription, so this function cannot accidentally read
 * `masterMnemonic` or any other secret from the store even if a future field
 * is added here by mistake.
 */
export async function persistPopupUiState(nextState: PersistedPopupUiState): Promise<void> {
  const nextSerialized = JSON.stringify(nextState);
  const previousSerialized = JSON.stringify(cachedPersistedPopupUiState);

  if (nextSerialized === previousSerialized) return;

  cachedPersistedPopupUiState = nextState;
  await chromeStorage.set({
    [STORAGE_KEYS.POPUP_UI_STATE]: nextSerialized,
  });
}

export async function loadPersistedPopupUiState(): Promise<PersistedPopupUiState | null> {
  try {
    const result = await chromeStorage.get<Record<string, unknown>>(STORAGE_KEYS.POPUP_UI_STATE);
    const raw = result[STORAGE_KEYS.POPUP_UI_STATE];
    if (typeof raw !== "string" || raw.length === 0) {
      cachedPersistedPopupUiState = DEFAULT_PERSISTED_POPUP_UI_STATE;
      return null;
    }

    const parsedRaw = JSON.parse(raw) as Record<string, unknown>;
    // Serialized UI state from the pre-rename release may point at the old
    // route. This compatibility boundary is the only reason the legacy name
    // remains in implementation code.
    if (parsedRaw.lastUnlockedView === "settings-vanilla-lightning-nwc") {
      parsedRaw.lastUnlockedView = "settings-lightning-nwc";
    }
    const parsed = parsedRaw as Partial<PersistedPopupUiState>;
    cachedPersistedPopupUiState = mergeWithDefaults(parsed);
    return cachedPersistedPopupUiState;
  } catch (error) {
    cachedPersistedPopupUiState = DEFAULT_PERSISTED_POPUP_UI_STATE;
    log.warn("[popup-ui-state] Failed to load persisted popup UI state:", error);
    return null;
  }
}

export async function clearPersistedPopupUiState(): Promise<void> {
  cachedPersistedPopupUiState = DEFAULT_PERSISTED_POPUP_UI_STATE;
  await chromeStorage.remove(STORAGE_KEYS.POPUP_UI_STATE);
}

export function resolveUnlockedPopupUiState(
  persisted: PersistedPopupUiState | null | undefined,
): Pick<
  WalletStore,
  | "currentView"
  | "dashboardTab"
  | "depositPreSelectedAssetId"
  | "withdrawPreSelectedAssetId"
  | "selectedAssetId"
  | "selectedAsset"
> {
  const snapshot = mergeWithDefaults(persisted);
  const hasSelectedAssetContext = Boolean(snapshot.selectedAssetId || snapshot.selectedAsset);
  const currentView =
    snapshot.lastUnlockedView === "asset-detail" && !hasSelectedAssetContext
      ? "dashboard"
      : isRecoverableUnlockedView(snapshot.lastUnlockedView)
        ? snapshot.lastUnlockedView
        : "dashboard";

  return {
    currentView,
    dashboardTab: snapshot.dashboardTab,
    depositPreSelectedAssetId: snapshot.depositPreSelectedAssetId,
    withdrawPreSelectedAssetId: snapshot.withdrawPreSelectedAssetId,
    selectedAssetId: snapshot.selectedAssetId,
    selectedAsset: snapshot.selectedAsset,
  };
}

export function resolveOnboardingPopupUiState(
  persisted: PersistedPopupUiState | null | undefined,
  hasEncryptedWallet = false,
): Pick<WalletStore, "currentView" | "onboardingStep" | "onboardingFlow" | "importNetworkSet"> {
  const snapshot = mergeWithDefaults(persisted);
  return {
    currentView: hasEncryptedWallet ? "lock-screen" : "onboarding",
    // Cold popup startup cannot resume secret-dependent steps: the seed and
    // password were held only in memory. Re-enter the seed for an import.
    onboardingStep: snapshot.onboardingFlow === "import" ? "import" : "welcome",
    onboardingFlow: snapshot.onboardingFlow === "import" ? "import" : "create",
    importNetworkSet: snapshot.importNetworkSet === "test" ? "test" : "mainnet",
  };
}
