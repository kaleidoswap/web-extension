import { log } from "@/lib/log";
import type { BitcoinUnit } from "@/lib/assets/bitcoin-units";
import { chromeStorage } from "@/lib/runtime/chrome-storage";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { swapEnvironment } from "@/lib/swap/environments";
import { readSeedPrices } from "@/lib/assets/price-cache";
import { getCurrentLanguage, normalizeLanguage, setI18nLanguage } from "@/i18n";
import type { StoreSlice, PreferencesSlice } from "./types";

const APP_THEME: PreferencesSlice["currentTheme"] = "dark";

function isBtcDepositRoute(
  value: unknown,
): value is { network: string; walletChoice: string; variant?: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { network?: unknown }).network === "string" &&
    typeof (value as { walletChoice?: unknown }).walletChoice === "string"
  );
}

/** An acknowledgement saved before the risk notice was split out included it. */
export function storedMainnetRiskAck(betaAckAt: number | null, stored: unknown): number | null {
  if (typeof stored === "number") return stored;
  return stored === undefined ? betaAckAt : null;
}

export const createPreferencesSlice: StoreSlice<PreferencesSlice> = (set, get) => ({
  currentCurrency: "USD",
  currentTheme: APP_THEME,
  autoConnectRelays: true,
  btcPrices: {},
  bitcoinUnit: "sats", // default: sats (Lightning-first wallet)
  appLanguage: getCurrentLanguage(),
  balanceVisible: true, // We will load this from localstorage or chrome storage
  experimentalRgbEnabled: false,
  hiddenAssetIds: [],
  betaAckAt: null,
  mainnetRiskAckAt: null,
  lastBtcDepositRoute: null,
  usdtHomeCardHidden: false,
  swapEnvironment: null,

  setCurrency: (currency) => set({ currentCurrency: currency }),

  setTheme: () => {
    set({ currentTheme: APP_THEME });
    document.documentElement.classList.add("dark");
  },

  setAutoConnectRelays: (auto) => set({ autoConnectRelays: auto }),

  setBtcPrices: (prices) => set({ btcPrices: prices }),

  setBitcoinUnit: (unit) => {
    set({ bitcoinUnit: unit });
    chromeStorage.set({ [STORAGE_KEYS.BITCOIN_UNIT]: unit });
  },

  setAppLanguage: async (language) => {
    set({ appLanguage: language });
    await setI18nLanguage(language);
    // A slower earlier selection must not overwrite a newer saved preference.
    if (get().appLanguage !== language) return;
    await chromeStorage.set({ [STORAGE_KEYS.LANGUAGE]: language });
  },

  toggleBalanceVisibility: () =>
    set((state) => {
      const newVisibility = !state.balanceVisible;
      localStorage.setItem(STORAGE_KEYS.BALANCE_VISIBLE, String(newVisibility));
      return { balanceVisible: newVisibility };
    }),

  setExperimentalRgbEnabled: async (enabled) => {
    set({ experimentalRgbEnabled: enabled });
    await chromeStorage.set({ [STORAGE_KEYS.EXPERIMENTAL_RGB_ENABLED]: enabled });
  },

  acknowledgeBeta: async (includesMainnetRisk) => {
    const now = Date.now();
    const betaAckAt = get().betaAckAt ?? now;
    const mainnetRiskAckAt = includesMainnetRisk ? now : get().mainnetRiskAckAt;
    set({ betaAckAt, mainnetRiskAckAt });
    await chromeStorage.set({
      [STORAGE_KEYS.BETA_ACK_AT]: betaAckAt,
      [STORAGE_KEYS.MAINNET_RISK_ACK_AT]: mainnetRiskAckAt ?? false,
    });
  },

  setLastBtcDepositRoute: (route) => {
    set({ lastBtcDepositRoute: route });
    void chromeStorage.set({ [STORAGE_KEYS.LAST_BTC_DEPOSIT_ROUTE]: route });
  },

  setUsdtHomeCardHidden: (hidden) => {
    set({ usdtHomeCardHidden: hidden });
    void chromeStorage.set({ [STORAGE_KEYS.USDT_HOME_CARD_HIDDEN]: hidden });
  },

  setSwapEnvironment: (environment) => {
    set({ swapEnvironment: environment });
    void chromeStorage.set({ [STORAGE_KEYS.SWAP_ENVIRONMENT]: environment });
  },

  setAssetHidden: async (assetId, hidden) => {
    const current = get().hiddenAssetIds;
    const hiddenAssetIds = hidden
      ? current.includes(assetId)
        ? current
        : [...current, assetId]
      : current.filter((id) => id !== assetId);
    set({ hiddenAssetIds });
    await chromeStorage.set({ [STORAGE_KEYS.HIDDEN_ASSET_IDS]: hiddenAssetIds });
  },

  loadPreferences: async () => {
    try {
      const result = await chromeStorage.get<{ [key: string]: unknown }>([
        STORAGE_KEYS.CURRENCY,
        STORAGE_KEYS.THEME,
        STORAGE_KEYS.AUTO_CONNECT_RELAYS,
        STORAGE_KEYS.LOCK_TIMEOUT,
        STORAGE_KEYS.BITCOIN_UNIT,
        STORAGE_KEYS.LANGUAGE,
        STORAGE_KEYS.EXPERIMENTAL_RGB_ENABLED,
        STORAGE_KEYS.HIDDEN_ASSET_IDS,
        STORAGE_KEYS.BETA_ACK_AT,
        STORAGE_KEYS.MAINNET_RISK_ACK_AT,
        STORAGE_KEYS.LAST_BTC_DEPOSIT_ROUTE,
        STORAGE_KEYS.USDT_HOME_CARD_HIDDEN,
        STORAGE_KEYS.SWAP_ENVIRONMENT,
      ]);

      const storedTheme = result[STORAGE_KEYS.THEME];
      const appLanguage = normalizeLanguage(result[STORAGE_KEYS.LANGUAGE] ?? getCurrentLanguage());
      const storedLastBtcDepositRoute = result[STORAGE_KEYS.LAST_BTC_DEPOSIT_ROUTE];
      const betaAckAt =
        typeof result[STORAGE_KEYS.BETA_ACK_AT] === "number"
          ? (result[STORAGE_KEYS.BETA_ACK_AT] as number)
          : null;
      const mainnetRiskAckAt = storedMainnetRiskAck(
        betaAckAt,
        result[STORAGE_KEYS.MAINNET_RISK_ACK_AT],
      );

      set({
        currentCurrency: (result[STORAGE_KEYS.CURRENCY] as string) || "USD",
        currentTheme: APP_THEME,
        autoConnectRelays: result[STORAGE_KEYS.AUTO_CONNECT_RELAYS] !== false,
        bitcoinUnit: (result[STORAGE_KEYS.BITCOIN_UNIT] as string as BitcoinUnit) || "sats",
        appLanguage,
        experimentalRgbEnabled: result[STORAGE_KEYS.EXPERIMENTAL_RGB_ENABLED] === true,
        hiddenAssetIds: Array.isArray(result[STORAGE_KEYS.HIDDEN_ASSET_IDS])
          ? (result[STORAGE_KEYS.HIDDEN_ASSET_IDS] as string[]).filter(
              (id) => typeof id === "string",
            )
          : [],
        betaAckAt,
        mainnetRiskAckAt,
        lastBtcDepositRoute: isBtcDepositRoute(storedLastBtcDepositRoute)
          ? storedLastBtcDepositRoute
          : null,
        usdtHomeCardHidden: result[STORAGE_KEYS.USDT_HOME_CARD_HIDDEN] === true,
        swapEnvironment: swapEnvironment(result[STORAGE_KEYS.SWAP_ENVIRONMENT]),
      });
      await setI18nLanguage(appLanguage);

      // Update auth slice lockTimeout if present
      const storedLockTimeout = result[STORAGE_KEYS.LOCK_TIMEOUT];
      if (typeof storedLockTimeout === "number") {
        get().setLockTimeout(storedLockTimeout);
      }

      document.documentElement.classList.add("dark");

      if (storedTheme !== APP_THEME) {
        await chromeStorage.set({ [STORAGE_KEYS.THEME]: APP_THEME });
      }

      const balanceVisible = localStorage.getItem(STORAGE_KEYS.BALANCE_VISIBLE) !== "false";
      set({ balanceVisible });

      const seedPrices = await readSeedPrices();
      if (seedPrices && Object.keys(get().btcPrices).length === 0) {
        set({ btcPrices: seedPrices });
      }
    } catch (error) {
      log.error("Failed to load preferences:", error);
    }
  },

  savePreferences: async () => {
    const state = get();
    const lockTimeout = state.lockTimeout ?? 600000;

    await chromeStorage.set({
      [STORAGE_KEYS.CURRENCY]: state.currentCurrency,
      [STORAGE_KEYS.THEME]: APP_THEME,
      [STORAGE_KEYS.AUTO_CONNECT_RELAYS]: state.autoConnectRelays,
      [STORAGE_KEYS.LOCK_TIMEOUT]: lockTimeout,
      [STORAGE_KEYS.BITCOIN_UNIT]: state.bitcoinUnit,
      [STORAGE_KEYS.LANGUAGE]: state.appLanguage,
    });
  },
});
