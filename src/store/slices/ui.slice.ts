import type { StoreSlice, UiSlice } from "./types";

type View = UiSlice["currentView"];

/** Views that start a fresh navigation stack: there is nothing to go back to. */
export const ROOT_VIEWS: ReadonlySet<View> = new Set<View>([
  "dashboard",
  "onboarding",
  "lock-screen",
  "phone-companion",
  "passkey-wallet",
  "welcome",
]);

const MAX_VIEW_HISTORY = 50;

export const createUiSlice: StoreSlice<UiSlice> = (set, get) => ({
  currentView: "dashboard",
  viewHistory: [],
  dashboardTab: "assets",
  depositPreSelectedAssetId: null,
  withdrawPreSelectedAssetId: null,
  pendingLnurlIntent: null,
  pendingSendUri: null,

  setCurrentView: (view) => {
    set((state) => {
      if (view === state.currentView) return {};
      if (ROOT_VIEWS.has(view)) return { currentView: view, viewHistory: [] };
      return {
        currentView: view,
        viewHistory: [...state.viewHistory, state.currentView].slice(-MAX_VIEW_HISTORY),
      };
    });
    get().updateActivity();
  },

  goBack: (fallback = "dashboard") => {
    set((state) => {
      const viewHistory = [...state.viewHistory];
      let previous = viewHistory.pop();
      // Skip entries equal to where we are (e.g. a view re-opened from itself).
      while (previous === state.currentView) previous = viewHistory.pop();
      return { currentView: previous ?? fallback, viewHistory };
    });
    get().updateActivity();
  },

  openNetworkSettings: (view) => get().setCurrentView(view),

  closeNetworkSettings: (fallback) => get().goBack(fallback),

  setDashboardTab: (tab) => set({ dashboardTab: tab }),

  setDepositPreSelectedAssetId: (id) => set({ depositPreSelectedAssetId: id }),

  setWithdrawPreSelectedAssetId: (id) => set({ withdrawPreSelectedAssetId: id }),

  setPendingLnurlIntent: (intent) => set({ pendingLnurlIntent: intent }),

  setPendingSendUri: (uri) => set({ pendingSendUri: uri }),

  updateFromExtension: (data) => set((state) => ({ ...state, ...data })),
});
