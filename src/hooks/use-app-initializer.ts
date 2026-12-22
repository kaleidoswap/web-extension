import { parsePasskeyCredentialRecord } from "@/lib/wallet/passkeys";
/**
 * useAppInitializer
 *
 * Encapsulates all startup logic:
 *
 * 1. Normal boot — loads auth/prefs, checks first-time/lock state
 * 2. Queries background for wallet state — background is the authority on connection
 * 3. Listens for WALLET_STATE_CHANGED broadcasts from the background
 */
import { useEffect } from "react";
import { log } from "@/lib/log";
import { useWalletStore } from "@/store/wallet-store";
import type { WalletStatePayload } from "@/store/slices/types";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import {
  loadPersistedPopupUiState,
  resolveOnboardingPopupUiState,
  resolveUnlockedPopupUiState,
} from "@/lib/popup-ui-state";
import { hydrateCache, invalidate } from "@/lib/runtime/query-cache";
import { useActivityTracker } from "@/hooks/use-activity-tracker";

export function useAppInitializer() {
  // Boot sequence
  useEffect(() => {
    const initialize = async () => {
      const store = useWalletStore.getState();
      store.setStartupHydrating(true);

      // Only run in extension context, not during browser-only Vite development.
      if (typeof chrome === "undefined" || !chrome.storage) {
        useWalletStore.setState({
          isFirstTime: true,
          isLocked: true,
          currentView: "onboarding",
        });
        store.setStartupHydrating(false);
        return;
      }

      try {
        const persistedPopupUiState = await loadPersistedPopupUiState();

        // Hydrate the query cache (memory ← chrome.storage.session) in
        // parallel with the other boot-time loads. Awaiting it here means
        // the dashboard's useNodeQuery hooks see warm cache on first paint.
        await Promise.all([
          hydrateCache(),
          store.initializeNostr(),
          store.loadConnectionHistory(),
          store.loadAccountNetworks(),
          store.loadPreferences(),
          store.loadPasswordHash(),
          store.loadPasskeyStatus(),
        ]);

        const result = await chrome.storage.local.get([
          STORAGE_KEYS.PHONE_COMPANION,
          STORAGE_KEYS.PASSKEY_CREDENTIAL,
          STORAGE_KEYS.FIRST_TIME_SETUP,
          STORAGE_KEYS.PASSWORD_HASH,
          STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED,
        ]);

        const derivedWallet =
          parsePasskeyCredentialRecord(result[STORAGE_KEYS.PASSKEY_CREDENTIAL])?.version === 2;
        const hasWallet =
          derivedWallet ||
          Boolean(
            result[STORAGE_KEYS.PASSWORD_HASH] && result[STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED],
          );
        const isFirst = !result[STORAGE_KEYS.FIRST_TIME_SETUP] || !hasWallet;

        store.setIsFirstTime(isFirst);

        if (isFirst) {
          if (!hasWallet && result[STORAGE_KEYS.PHONE_COMPANION]) {
            const { getPhoneCompanionPresence } = await import("@/lib/runtime/phone-companion");
            if (await getPhoneCompanionPresence()) {
              useWalletStore.setState({ currentView: "phone-companion", isLocked: true });
              return;
            }
          }
          useWalletStore.setState(resolveOnboardingPopupUiState(persistedPopupUiState, hasWallet));
          return;
        }

        try {
          const walletState = await backgroundApi.getWalletState();
          store.handleWalletStateChanged(walletState);

          if (walletState.walletStatus === "locked") {
            // Background is authoritative: if it reports locked (e.g. it lost
            // in-memory wallet state after a service-worker restart), the popup
            // can only show the lock screen — popup-side activity timestamps
            // cannot re-unlock without the password/passkey.
            store.setLocked(true);
            store.setCurrentView("lock-screen");
          } else if (walletState.walletStatus !== "uninitialized") {
            useWalletStore.setState({
              isLocked: false,
              ...resolveUnlockedPopupUiState(persistedPopupUiState),
            });
            store.updateActivity();
          }
        } catch {
          // Background is authoritative for session/account state. If it cannot
          // be queried, stay locked rather than reconstructing an unlocked popup state.
          store.setLocked(true);
          store.setCurrentView("lock-screen");
        }
      } catch (error) {
        log.error("[useAppInitializer] Failed to check first-time status:", error);
        store.setIsFirstTime(true);
        store.setCurrentView("onboarding");
      } finally {
        store.setStartupHydrating(false);
      }
    };

    void initialize();
  }, []);

  // Auto-lock timer
  useEffect(() => {
    if (typeof chrome === "undefined" || !chrome.storage) {
      return;
    }

    const id = setInterval(() => {
      useWalletStore.getState().checkAutoLock();
    }, 10_000);

    return () => clearInterval(id);
  }, []);

  // Activity tracking — wire real DOM events (mouse / keyboard / scroll /
  // touch) to `updateActivity()` so the auto-lock timer counts from the
  // user's last real interaction, not just from the last view change.
  // Throttled inside `useActivityTracker` (30s default).
  useActivityTracker(() => {
    // Only ping when unlocked — there's no point persisting activity on the
    // lock screen, and it would interfere with the
    // "force lock survives popup restart" path.
    const state = useWalletStore.getState();
    if (!state.isLocked) state.updateActivity();
  });

  // WALLET_STATE_CHANGED listener
  useEffect(() => {
    if (typeof chrome === "undefined" || !chrome.runtime) {
      return;
    }

    const listener = (message: { action: string; data: unknown }) => {
      if (message.action === "WALLET_STATE_CHANGED") {
        applyWalletStateBroadcast(message.data as WalletStatePayload);
      }
      if (message.action === "ARKADE_BALANCE_CHANGED") {
        // Invalidate the cached Arkade balance so the next render re-fetches,
        // even when the popup was closed when the push fired.
        invalidate("balance:onchain:ARKADE");
      }
    };

    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, []);
}

export function applyWalletStateBroadcast(walletState: WalletStatePayload): void {
  const store = useWalletStore.getState();
  if (store.currentView === "phone-companion") return;
  const previousStatus = store.walletStatus;
  store.handleWalletStateChanged(walletState);
  // The background locked (auto-lock, lock from another view): follow it.
  // Only on a transition, so a popup-side unlock that the background hasn't
  // processed yet is not undone by a stale "locked" broadcast.
  if (walletState.walletStatus === "locked" && previousStatus !== "locked" && !store.isLocked) {
    void store.setLocked(true);
  }
}
