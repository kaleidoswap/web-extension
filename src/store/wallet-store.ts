import { create } from "zustand";
import { subscribeWithSelector } from "zustand/middleware";
import { shallow } from "zustand/shallow";
import { createAuthSlice } from "./slices/auth.slice";
import { createConnectionSlice } from "./slices/connection.slice";
import { createPreferencesSlice } from "./slices/preferences.slice";
import { createAssetsSlice } from "./slices/assets.slice";
import { createUiSlice, ROOT_VIEWS } from "./slices/ui.slice";
import type { WalletStore } from "./slices/types";
import { buildPersistedPopupUiState, persistPopupUiState } from "@/lib/popup-ui-state";
import { i18n, normalizeLanguage } from "@/i18n";

export const useWalletStore = create<WalletStore>()(
  subscribeWithSelector((...a) => ({
    ...createAuthSlice(...a),
    ...createConnectionSlice(...a),
    ...createPreferencesSlice(...a),
    ...createAssetsSlice(...a),
    ...createUiSlice(...a),
  })),
);

// Persist a *selected* slice of UI state — the listener only ever sees the
// PersistedPopupUiState shape, not the full store. This is the security
// boundary against the persistor accidentally reading `masterMnemonic` or any
// other secret: any future field would have to be added explicitly to
// PersistedPopupUiState + buildPersistedPopupUiState, which is a reviewable
// change. Without this scoping a careless persistor edit would have full
// store access.
useWalletStore.subscribe(
  (state) => buildPersistedPopupUiState(state),
  (next) => {
    void persistPopupUiState(next);
  },
  { equalityFn: shallow },
);

// Keep the language setting in step when another open view changes it.
i18n.on("languageChanged", (lng: string) => {
  const appLanguage = normalizeLanguage(lng);
  if (useWalletStore.getState().appLanguage !== appLanguage) {
    useWalletStore.setState({ appLanguage });
  }
});

// Lock, unlock, onboarding and the like set `currentView` directly. Landing on a
// root view by any route starts a fresh back stack.
useWalletStore.subscribe(
  (state) => state.currentView,
  (view) => {
    if (ROOT_VIEWS.has(view) && useWalletStore.getState().viewHistory.length > 0) {
      useWalletStore.setState({ viewHistory: [] });
    }
  },
);

// Components import WalletStore, or the specific type they need.
export type { WalletStore };
