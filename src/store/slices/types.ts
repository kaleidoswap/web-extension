import type { SwapEnvironment } from "@/lib/swap/environments";
import { StateCreator } from "zustand";
import type { Payment, WalletAsset, UnifiedAssetView } from "@/types/wallet";
import type { BitcoinUnit } from "@/lib/assets/bitcoin-units";
import type { AppLanguage } from "@/i18n";
import type { NodeInfoResponse } from "@/lib/runtime/background-api-protocol";
import type { WalletStatePayload } from "@/lib/wallet/state";
import type { WalletAccounts, WalletAccountId, WalletReadiness } from "@/lib/wallet/accounts";
import type {
  BaseAccountNetwork,
  WalletAccountNetwork,
  WalletAccountNetworkMap,
} from "@/lib/wallet/networks";
import type { ProtocolType } from "@/protocols/types/base";
import type { ConnectionHistory } from "@/lib/wallet/connection-history";

export type { WalletStatePayload };
export type { WalletStatus, ProtocolStatus } from "@/lib/wallet/state";

// Deduplicate: use the unified NodeInfoResponse from the protocol layer
export type NodeInfo = NodeInfoResponse;

export type StoreSlice<T> = StateCreator<
  WalletStore,
  [], // Middlewares
  [], // More middlewares
  T
>;

export interface AuthSlice {
  nostrPublicKey: string | null;
  nostrPrivateKey: string | null;
  nostrAccountConfigured: boolean;

  passwordHash: string | null;
  /** Master mnemonic held in-memory only; never persisted as plaintext */
  masterMnemonic: string | null;

  isFirstTime: boolean;
  onboardingFlow: "create" | "import";
  importNetworkSet: "mainnet" | "test";
  setImportNetworkSet: (network: "mainnet" | "test") => void;
  startOnboarding: (flow: "create" | "import") => Promise<void>;
  onboardingStep:
    | "passkey-wallet"
    | "welcome"
    | "import-method"
    | "import"
    | "password"
    | "passkey"
    | "backup"
    | "networks"
    | "nostr"
    | "accounts"
    | "rgb-cloud-restore";
  isLocked: boolean;
  lastActivityTime: number;
  lockTimeout: number;
  passkeyEnabled: boolean;
  passkeyWallet: boolean;
  /** Short wallet identifier ("ABCD-1234") of a passkey-derived wallet. */
  passkeyWalletId: string | null;
  /** An interrupted passkey registration will be retried with the same passkey. */
  passkeyWalletPending: boolean;
  setupPasskeyWallet: (restore: boolean) => Promise<void>;
  /** Forget an unfinished registration so the next attempt creates a new passkey. */
  discardPendingPasskeyWallet: () => Promise<void>;
  /** Undo a passkey restore that opened the wrong wallet (before setup finishes). */
  rejectRestoredPasskeyWallet: () => Promise<void>;
  authenticatePasskeyForBackup: () => Promise<string>;
  /** Decrypts the recovery phrase for the backup screen without changing popup state; null on a wrong password. */
  authenticatePasswordForBackup: (password: string) => Promise<string | null>;

  setNostrKeys: (publicKey: string, privateKey: string) => void;
  clearNostrKeys: () => void;
  initializeNostr: () => Promise<void>;

  setPassword: (password: string) => Promise<void>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<boolean>;
  verifyPasswordInput: (password: string) => Promise<boolean>;
  loadPasswordHash: () => Promise<void>;
  loadPasskeyStatus: () => Promise<void>;
  enablePasskey: (currentPassword: string) => Promise<boolean>;
  disablePasskey: () => Promise<void>;

  setIsFirstTime: (isFirst: boolean) => void;
  setOnboardingStep: (
    step:
      | "passkey-wallet"
      | "welcome"
      | "import-method"
      | "import"
      | "password"
      | "passkey"
      | "backup"
      | "networks"
      | "nostr"
      | "accounts"
      | "rgb-cloud-restore",
  ) => void;
  /** Generate master mnemonic in-memory; encryption happens in setPassword(). Returns the mnemonic. */
  generateMasterMnemonic: () => Promise<string>;
  /** Load an existing mnemonic in-memory (import flow); encryption happens in setPassword(). */
  importMasterMnemonic: (mnemonic: string) => void;
  completeOnboarding: () => Promise<void>;
  /** Verify password, decrypt master mnemonic, unlock wallet. Returns true on success. */
  unlock: (password: string) => Promise<boolean>;
  /** Decrypt master mnemonic with a WebAuthn PRF-backed passkey. Returns true on success. */
  unlockWithPasskey: () => Promise<boolean>;

  updateActivity: () => void;
  checkAutoLock: () => void;
  startLockTimer: () => void;
  setLocked: (locked: boolean) => Promise<void>;
  setLockTimeout: (timeout: number) => void;

  resetWallet: () => Promise<void>;
}

export interface ConnectionSlice {
  makerUrl: string;
  nodeUrl: string;
  jwt: string;
  nodeInfo: NodeInfo | null;
  isConnecting: boolean;
  connectionHistory: ConnectionHistory[];

  activeNetwork: WalletAccountId;
  primaryAccount: WalletAccountId;
  accounts: WalletAccounts;
  accountNetworks: WalletAccountNetworkMap;
  connectedAccounts: WalletAccountId[];
  walletReadiness: WalletReadiness;

  // ── Unified state machine (Phase 4) ──────────────────────────────────────
  /** Overall wallet readiness state */
  walletStatus: import("@/lib/wallet/state").WalletStatus;
  /** Per-protocol connection status — one source of truth in lib/wallet/state. */
  protocols: WalletStatePayload["protocols"];

  startupHydrating: boolean;

  setMakerUrl: (url: string) => void;
  setNodeUrl: (url: string) => void;
  setJwt: (jwt: string) => void;
  setNodeInfo: (info: NodeInfo | null) => void;
  setIsConnecting: (connecting: boolean) => void;
  setStartupHydrating: (loading: boolean) => void;

  addConnectionHistory: (connection: ConnectionHistory) => void;
  loadConnectionHistory: () => Promise<void>;
  connectToMaker: (
    makerUrl: string,
    nodeUrl?: string,
    jwt?: string,
    options?: { switchExternalNode?: boolean },
  ) => Promise<boolean>;
  /** Connect the RLN over Nostr Wallet Connect. `makerUrl` stays optional. */
  connectRlnNwc: (
    nwcUri: string,
    makerUrl?: string,
    options?: { switchExternalNode?: boolean },
  ) => Promise<boolean>;
  /**
   * Connect the node-less RGB-L1 account (rgb-lib WASM) to an indexer. No node
   * URL or JWT — keys are derived from the mnemonic in the service worker.
   */
  connectRgbL1: (
    indexerUrl: string,
    opts?: { transportEndpoints?: string[]; network?: WalletAccountNetwork },
  ) => Promise<boolean>;
  /**
   * Connect the node-less Liquid account (lwk WASM). No node URL/JWT — keys are
   * derived from the mnemonic in the service worker; only the network + Esplora
   * endpoint are persisted.
   */
  connectLiquid: (
    esploraUrl: string,
    opts?: {
      network?: BaseAccountNetwork;
      waterfalls?: boolean;
      allowDefaultEsploraFallback?: boolean;
    },
  ) => Promise<boolean>;
  /**
   * Connect the bark account (Second's Ark, wasm). Keys derive from the
   * mnemonic in the service worker; only the network and the two endpoints are
   * persisted.
   */
  connectBark: (opts?: {
    network?: BaseAccountNetwork;
    arkServerUrl?: string;
    esploraUrl?: string;
  }) => Promise<boolean>;
  setActiveNetwork: (network: WalletAccountId) => Promise<void>;
  loadAccountNetworks: () => Promise<void>;
  updateAccountNetwork: (
    accountId: WalletAccountId,
    network: WalletAccountNetwork,
  ) => Promise<boolean>;
  /**
   * Disconnect protocol adapter(s). `"active"` (default) drops only the
   * currently-selected network — used by per-account screens. `"all"` drops
   * every connected protocol — used by Settings → Disconnect Accounts.
   */
  disconnect: (scope?: "active" | "all" | WalletAccountId) => Promise<void>;

  loadWalletData: () => Promise<void>;
  loadNodeInfo: () => Promise<void>;
  /** Update Zustand store from a WalletStatePayload broadcast by the background */
  handleWalletStateChanged: (state: WalletStatePayload) => void;
}

export interface PreferencesSlice {
  currentCurrency: string;
  currentTheme: "light" | "dark";
  autoConnectRelays: boolean;
  /** BTC quotes keyed by fiat currency, shared by balances and amount fields. */
  btcPrices: Record<string, number>;
  bitcoinUnit: BitcoinUnit;
  appLanguage: AppLanguage;
  balanceVisible: boolean;
  /** User opted into the experimental RGB Lightning Node feature (onboarding or settings). */
  experimentalRgbEnabled: boolean;
  /** Asset IDs the user chose to hide from the dashboard asset list (BTC is not hideable). */
  hiddenAssetIds: string[];
  /** When the user acknowledged the beta risk notice, or null if they never have. */
  betaAckAt: number | null;
  mainnetRiskAckAt: number | null;
  /**
   * Last BTC deposit rail the user explicitly picked on the receive screen's
   * method/account selector (e.g. `{ network: "lightning", walletChoice: "SPARK" }`).
   * Untyped against the deposit screen's own `NetworkType`/`BtcReceiveAccount`
   * unions on purpose — the store shouldn't depend on a component's types —
   * the deposit screen validates the shape before trusting it.
   */
  lastBtcDepositRoute: { network: string; walletChoice: string; variant?: string } | null;
  /** The user dismissed the home "USDT on Bitcoin" card. */
  usdtHomeCardHidden: boolean;
  /** Network the Swap screen trades on; null until the user picks one. */
  swapEnvironment: SwapEnvironment | null;

  setCurrency: (currency: string) => void;
  setTheme: (theme: "light" | "dark") => void;
  setAutoConnectRelays: (auto: boolean) => void;
  setBtcPrices: (prices: Record<string, number>) => void;
  setBitcoinUnit: (unit: BitcoinUnit) => void;
  setAppLanguage: (language: AppLanguage) => Promise<void>;
  toggleBalanceVisibility: () => void;
  setExperimentalRgbEnabled: (enabled: boolean) => Promise<void>;
  setAssetHidden: (assetId: string, hidden: boolean) => Promise<void>;
  acknowledgeBeta: (includesMainnetRisk: boolean) => Promise<void>;
  setLastBtcDepositRoute: (
    route: { network: string; walletChoice: string; variant?: string } | null,
  ) => void;
  setUsdtHomeCardHidden: (hidden: boolean) => void;
  setSwapEnvironment: (environment: SwapEnvironment) => void;

  loadPreferences: () => Promise<void>;
  savePreferences: () => Promise<void>;
}

export interface AssetsSlice {
  assets: WalletAsset[];
  assetInventory: UnifiedAssetView[];
  assetInventoryLoading: boolean;
  /**
   * Protocols whose asset slice has been published at least once since they
   * connected. Account pills keep their loading pulse until the account's BTC
   * balance AND its assets are both in — this tracks the assets half.
   */
  assetInventoryLoadedProtocols: ProtocolType[];
  assetInventoryError: string | null;
  selectedAssetId: string | null;
  selectedAsset: WalletAsset | null;
  balance: number; // Lightning btc balance
  address: string;
  network: string;
  payments: Payment[];

  setAssets: (assets: WalletAsset[]) => void;
  setAssetInventory: (assets: UnifiedAssetView[]) => void;
  setSelectedAssetId: (id: string | null) => void;
  setSelectedAsset: (asset: WalletAsset | null) => void;
  setBalance: (balance: number) => void;
  setAddress: (address: string) => void;
  setNetwork: (network: string) => void;
  setPayments: (payments: Payment[]) => void;

  /**
   * Load assets across connected protocols. By default, returns the cached
   * inventory if it's still fresh (≤30s) and a previous call is in flight is
   * deduped. Pass `{ force: true }` to bypass the cache (used after
   * send/receive/swap/etc.).
   */
  loadAssets: (options?: { force?: boolean }) => Promise<void>;
}

export interface PendingLnurlIntent {
  type: "auth" | "withdraw";
  lnurl: string;
}

export interface UiSlice {
  currentView:
    | "dashboard"
    | "deposit"
    | "withdraw"
    | "swap"
    | "asset-detail"
    | "activity-list"
    | "usdb"
    | "bridge"
    | "settings"
    | "settings-nostr"
    | "settings-nostr-account"
    | "settings-nostr-connect"
    | "settings-nostr-wallet-connect"
    | "settings-kaleidoswap-handle"
    | "settings-lightning-nwc"
    | "settings-change-password"
    | "settings-passkey-login"
    | "settings-backup"
    | "settings-connected-sites"
    | "settings-security"
    | "settings-networks"
    | "settings-rgb-node"
    | "settings-account-rgb"
    | "settings-account-rgb-l1"
    | "settings-account-spark"
    | "settings-account-arkade"
    | "settings-account-liquid"
    | "settings-account-bark"
    | "settings-rgb-utxos"
    | "settings-rgb-issue"
    | "settings-rgb-offers"
    | "settings-rgb-backup"
    | "settings-experimental"
    | "settings-about"
    | "settings-arkade"
    | "settings-arkade-intents"
    | "settings-send-feedback"
    | "lnurl-auth"
    | "lnurl-withdraw"
    | "onboarding"
    | "phone-companion"
    | "lock-screen"
    | "passkey-wallet"
    | "welcome";
  dashboardTab: "assets" | "activity";
  /** Asset ID to pre-select when opening deposit. Cleared after use. */
  depositPreSelectedAssetId: string | null;
  /** Asset ID to pre-select when opening withdraw. Cleared after use. */
  withdrawPreSelectedAssetId: string | null;
  /** Pending LNURL intent from a URI click or QR scan. Consumed by LnurlAuth/LnurlWithdraw. */
  pendingLnurlIntent: PendingLnurlIntent | null;
  /**
   * Raw `bitcoin:`/`lightning:` URI to prefill the send form with, from a page
   * link click, a deep link, or a `protocol_handlers` launch. Consumed once by
   * Withdraw on mount.
   */
  pendingSendUri: string | null;
  /**
   * In-memory stack of the views the user came through, most recent last.
   * Back buttons pop it so they return to the page the user actually visited.
   */
  viewHistory: UiSlice["currentView"][];

  setCurrentView: (view: UiSlice["currentView"]) => void;
  /** Return to the previously visited view, or `fallback` when there is none. */
  goBack: (fallback?: UiSlice["currentView"]) => void;
  openNetworkSettings: (
    view:
      | "settings-account-rgb"
      | "settings-rgb-node"
      | "settings-account-rgb-l1"
      | "settings-account-spark"
      | "settings-account-arkade"
      | "settings-account-liquid"
      | "settings-account-bark"
      | "settings-lightning-nwc",
  ) => void;
  closeNetworkSettings: (fallback: UiSlice["currentView"]) => void;
  setDashboardTab: (tab: "assets" | "activity") => void;
  setDepositPreSelectedAssetId: (id: string | null) => void;
  setWithdrawPreSelectedAssetId: (id: string | null) => void;
  setPendingLnurlIntent: (intent: PendingLnurlIntent | null) => void;
  setPendingSendUri: (uri: string | null) => void;
  updateFromExtension: (data: Partial<WalletStore>) => void;
}

// Global combined store type
export type WalletStore = AuthSlice & ConnectionSlice & PreferencesSlice & AssetsSlice & UiSlice;
