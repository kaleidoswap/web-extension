import type { Asset } from "@/components/deposit/amount-helpers";
import type { AccountId, BtcReceiveAccount } from "@/lib/wallet/routing";
import type { ConnectionMap } from "@/lib/wallet/accounts";
import type { AccountReceiveResult } from "@/lib/transfers/deposit-execution";
import type { SparkTokenArrival } from "@/lib/transfers/deposit-detection";

export type NetworkType = "onchain" | "lightning" | "spark" | "arkade" | "liquid";
export type ArkSubMode = "ark" | "boarding";

export interface UseDepositGenerationArgs {
  step: "asset-selection" | "generate-invoice";
  selectedAssetId: string;
  effectiveAssetId: string;
  selectedAsset: Asset | null;
  isNewAsset: boolean;
  newAssetAccount: "RGB" | "SPARK" | "ARKADE" | "LIQUID" | null;
  network: NetworkType;
  setNetwork: (net: NetworkType) => void;
  walletChoice: BtcReceiveAccount;
  arkSubMode: ArkSubMode;
  setArkSubMode: (mode: ArkSubMode) => void;
  usePrivacy: boolean;
  maxDepositAmount: number;
  isLightningAvailable: boolean;
  isConnected: ConnectionMap;
  btcSelectedAccount: AccountId;
}

export interface Channel {
  channel_id: string;
  asset_id?: string;
  asset_remote_amount?: number;
  next_outbound_htlc_limit_msat?: number;
  is_usable?: boolean;
  ready?: boolean;
}

export interface DepositGenerationState {
  // Core state
  amount: string;
  address: string;
  recipientId: string;
  loading: boolean;
  /** Last-copied value (or null). Used by receive UIs to highlight only
      the row the user clicked, not every address at once. */
  copied: string | null;
  depositDetected: boolean;
  /**
   * Which network the deposit actually arrived on. Distinct from the
   * currently-selected `network` because users can have multiple addresses
   * displayed at once (e.g. BTC unified receive shows on-chain + Lightning),
   * and we want the success screen to reflect the path the funds actually
   * took, not the toggle they last touched.
   *
   * `null` until a deposit is detected.
   */
  detectedNetwork: NetworkType | null;
  /**
   * The Spark token that arrived when it differs from the selected asset (BTC
   * on Spark, or a "new Spark asset" receive). `null` otherwise.
   */
  detectedAsset: SparkTokenArrival | null;
  invoiceStatus: string | null;
  accountReceiveResult: AccountReceiveResult | null;
  needsColorableUtxos: boolean;
  /**
   * True while a Spark on-chain deposit address has been issued but no
   * confirmed UTXO has been claimed yet. Lets the UI show a "pending
   * confirmation" hint so the user knows the deposit is in flight, not failed.
   */
  sparkDepositAwaiting: boolean;
  /**
   * BTC leg (in sats) carried alongside an RGB asset over Lightning. Shown as
   * an editable field on the RGB-LN receive screen; defaults to
   * RGB_HTLC_MIN_SAT (3000). Empty string is permitted while editing.
   */
  lnBtcAmount: string;
  /**
   * RGB invoice lifetime in seconds (the `durationSeconds` argument of
   * `createRgbInvoice`). User-editable on the RGB receive screen; defaults to
   * RGB_INVOICE_DEFAULT_EXPIRY_SEC (one day).
   */
  rgbExpirySeconds: number;
  /**
   * Confirmations an incoming RGB transfer needs before the wallet treats it as
   * settled. Defaults to RGB_RECEIVE_MIN_CONFIRMATIONS; user may choose at least 1.
   */
  rgbMinConfirmations: number;
  /** Number of transfers an RGB invoice can accept (rgb-lib quota, default 1). */
  rgbQuota?: number;
  /** How received amounts are validated ('Whatever' default, 'Exact', 'AtLeast'). */
  rgbAmountPolicy?: "Whatever" | "Exact" | "AtLeast";
  /**
   * Unix seconds the currently-displayed RGB invoice expires at, as reported by
   * the backend (falls back to issue-time + expiry). `null` when no RGB invoice
   * is on screen.
   */
  rgbInvoiceExpiresAt: number | null;

  // Derived
  isInvoicePaid: boolean;
  isInvoicePending: boolean;
  isInvoiceFailedOrExpired: boolean;

  // Actions
  setAddress: (val: string) => void;
  setRecipientId: (val: string) => void;
  setAmount: (val: string) => void;
  setInvoiceStatus: (val: string | null) => void;
  setAccountReceiveResult: (result: AccountReceiveResult | null) => void;
  setNeedsColorableUtxos: (val: boolean) => void;
  setLnBtcAmount: (val: string) => void;
  setRgbExpirySeconds: (val: number) => void;
  setRgbMinConfirmations: (val: number) => void;
  setRgbQuota?: (val: number) => void;
  setRgbAmountPolicy?: (val: "Whatever" | "Exact" | "AtLeast") => void;
  handleLnBtcAmountChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  handleAmountChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  /**
   * Set an already-validated amount, subject to the same Lightning inbound cap
   * `handleAmountChange` enforces. For callers that produce an amount rather
   * than read one from a keystroke — e.g. fiat entry converting to sats.
   */
  commitAmount: (validated: string) => void;
  handleSetMaxAmount: () => void;
  generateInvoice: () => Promise<void>;
  copyToClipboard: (text: string) => Promise<void>;
  getUnitLabel: () => string;
  getStatusColor: () => string;
  resetGeneration: () => void;
}

export interface DepositRefs {
  addressRef: React.MutableRefObject<string>;
  generatedBtcAmountRef: React.MutableRefObject<string>;
  generatedRgbLnAmountRef: React.MutableRefObject<string>;
}
