import type { RgbStateSummary } from "@/lib/wallet/rgb-backup-history";
import type { ArkadeSwapEnvironmentContext } from "@/lib/swap/environments";
import type { RgbContractMetadata } from "@/lib/assets/rgb-contract-metadata";
import type { RgbRequestsView } from "@/lib/transfers/rgb-requests";
/**
 * Background API - Protocol Operations
 * Extensions to background API for multi-protocol support
 */

import {
  ProtocolType,
  ConnectionInfo,
  UnifiedAsset,
  UnifiedTransaction,
  RgbAssetBalance,
  LightningChannel,
  Invoice,
  InvoiceRequest,
  DecodedInvoice,
  PaymentResult,
  PaymentStatus,
  Address,
  TransactionFilter,
  Quote,
} from "@/protocols/types/base";
import { log } from "@/lib/log";
import type { BaseProtocolConfig } from "@/protocols/base/IProtocolAdapter";
import type { WalletStatePayload } from "@/lib/wallet/state";
import type { WalletAccountNetwork, WalletAccountProtocol } from "@/lib/wallet/networks";
import type { BackgroundAction } from "@/protocols/types/messages";
import { invalidate as invalidateQueryCache } from "@/lib/runtime/query-cache";
import { bytesFromWire, bytesToWire } from "@/lib/runtime/bytes-wire";
import type { RgbMediaPayload } from "@/protocols/rgb-l1/collectibles";

const LIGHTNING_NWC_PORTFOLIO_CACHE_KEY = "balance:lightning-nwc:portfolio";

// Re-export for convenience
export type { WalletStatePayload };

// ============================================================================
// Shared response types
// ============================================================================

/** Common node info fields returned by both RGB and Spark adapters */
export interface NodeInfoResponse {
  // RGB / kaleido-sdk fields
  local_balance_sat?: number;
  outbound_balance_msat?: number;
  num_channels?: number;
  num_peers?: number;
  block_height?: number;
  synced_to_chain?: boolean;
  network?: string;
  alias?: string;
  pubkey?: string;
  // Spark / breez-sdk fields
  id?: string;
  blockHeight?: number;
  channelsBalanceMsat?: number;
  maxPayableMsat?: number;
  maxReceivableMsat?: number;
  pendingOnchainBalanceMsat?: number;
  onchainBalanceMsat?: number;
  inboundLiquidityMsats?: number;
  connectedPeers?: string[];
  utxos?: number;
}

export interface OnchainBalance {
  confirmed: number;
  unconfirmed: number;
  total: number;
  /** Arkade: sats in funded Intents lockups, left out of the other fields. */
  locked?: number;
  /** RGB: confirmed sats held in colored UTXOs carrying RGB allocations, left out of spendable fields. */
  colored?: number;
  /** RGB: unconfirmed sats held in colored UTXOs awaiting confirmation. */
  coloredUnconfirmed?: number;
}

export interface FeeEstimate {
  slow: number;
  normal: number;
  fast: number;
}

export interface FlashnetBalanceWire {
  balance: string;
  usdbBalance: string;
}

export interface FlashnetRewardsWire {
  pubkey: string;
  usdbBalanceRaw: string;
  usdbBalanceDisplay: string;
  volumeUtcTodaySwapSats: string;
  volumeUtcTodaySwapCount: number;
  rewardsBracket: number | null;
  rewardsPercent: number | null;
  estimatedSatsToday: string;
  excludedReason?: string;
  unavailableReason?: string;
}

export interface FlashnetRewardsPayoutWire {
  day: string;
  usdbBalanceRaw: string;
  usdbBalanceDisplay: string;
  volumeSwapSats: string;
  rewardsBracket: number | null;
  annualRewardsBps: number | null;
  rewardsPayoutSats: string;
  endorsementsPayoutSats: string;
  payoutSats: string;
  status: string;
  txId: string;
  createdAt: string;
  paidAt: string;
}

export interface FlashnetRewardsPayoutsWire {
  pubkey: string;
  payouts: FlashnetRewardsPayoutWire[];
  pagination: {
    total: number;
    limit: number;
    offset: number;
  };
  excludedReason?: string;
  unavailableReason?: string;
}

export interface TradingPairAssetWire {
  ticker: string;
  name: string;
  icon?: string;
  protocol?: "SPARK" | "RGB" | "ARKADE";
  precision: number;
  protocol_ids: Record<string, string>;
  endpoints?: Array<{
    layer: string;
    min_amount: number;
    max_amount: number;
    is_active: boolean;
  }>;
}

export interface TradingPairWire {
  id?: string;
  base: TradingPairAssetWire;
  quote: TradingPairAssetWire;
  routes: Array<{ from_layer: string; to_layer: string }>;
  is_active?: boolean;
}

export interface TradingPairsResponse {
  pairs: TradingPairWire[];
}

export interface MarketQuoteAssetWire {
  asset_id: string;
  name: string;
  ticker: string;
  layer: string;
  amount: number;
  precision: number;
}

export interface MarketQuoteResponse {
  rfq_id: string;
  from_asset: MarketQuoteAssetWire;
  to_asset: MarketQuoteAssetWire;
  price: number;
  fee: {
    final_fee: number;
    fee_asset_precision: number;
  };
  timestamp: number;
  expires_at: number;
}

export interface SwapInitResponse {
  swapstring: string;
  payment_hash: string;
}

export interface SwapConfirmResponse {
  status?: string;
  payment_hash?: string;
  txid?: string;
  message?: string;
}

export interface SwapStatusWire {
  status?: string;
  payment_hash?: string;
  created_at?: number;
  updated_at?: number;
  [key: string]: unknown;
}

export interface SwapStatusListResponse {
  maker?: SwapStatusWire[];
  taker?: SwapStatusWire[];
}

/** RGB invoice decoded by the kaleidoswap SDK */
export interface RgbInvoiceData {
  recipient_id?: string;
  recipientId?: string;
  asset_id?: string;
  assetId?: string;
  assignment?: { type: string; value: number } | null;
  transport_endpoints?: string[];
  transportEndpoints?: string[];
  recipient_type?: string;
  recipientType?: string;
  /** Unix seconds when the invoice expires, when the decoder reported one. */
  expiration_timestamp?: number;
  expirationTimestamp?: number;
}

export interface NodePayment {
  amt_msat?: number;
  asset_amount?: number;
  asset_id?: string;
  payment_hash?: string;
  inbound?: boolean;
  status?: string;
  created_at?: number;
  updated_at?: number;
  payee_pubkey?: string;
  preimage?: string;
}

export interface NodeTransaction {
  transaction_type?: string;
  txid?: string;
  received?: number;
  sent?: number;
  fee?: number;
  confirmation_time?: { height?: number; timestamp?: number };
  /** CreateUtxos only: sats still held in the colorable outputs it created. */
  colorable_sats?: number;
}

export interface RgbAssignment {
  type: string;
  value?: number;
}

export interface NodeTransfer {
  batch_transfer_idx?: number;
  idx?: number;
  created_at?: number;
  updated_at?: number;
  status?: string;
  requested_assignment?: RgbAssignment | null;
  assignments?: RgbAssignment[];
  kind?: string;
  txid?: string;
  recipient_id?: string;
  /** A received BFA mint the wallet checked, waiting for its lock on the bridge. */
  mint_lock_pending?: boolean;
  /** Invoice expiry (unix seconds), when rgb-lib knows it. */
  expiration?: number | null;
  /** A send the user cancelled from this wallet. */
  cancelled_by_user?: boolean;
}

/** RGB node Swap (maker or taker side) returned by /listswaps. */
export interface NodeSwap {
  /** Exact decimal string on the HTTP listSwaps path; number only for legacy transports. */
  qty_from: string | number;
  qty_to: string | number;
  from_asset?: string | null;
  to_asset?: string | null;
  payment_hash: string;
  status: string;
  requested_at: number;
  initiated_at?: number | null;
  expires_at: number;
  completed_at?: number | null;
}

/** Timeout for background messages that involve network I/O (e.g. connecting to a node) */
const BACKGROUND_MSG_TIMEOUT_MS = 30_000;

// A timeout cannot cancel these operations and could make a completed payment
// appear safe to retry.
const ACTIONS_WITHOUT_CLIENT_TIMEOUT: ReadonlySet<BackgroundAction> = new Set([
  "ARK_DELEGATE_VTXOS",
  "ARK_ISSUE_ASSET",
  "ARK_OFFBOARD",
  "ARK_ONBOARD",
  "ARK_INTENTS_CLAIM_RECEIVE",
  "ARK_INTENTS_FUND_SEND",
  "ARK_INTENTS_RECONCILE",
  "ARK_INTENTS_REFUND_SWAP",
  "ARK_RECOVER_VTXOS",
  "ARK_SWEEP_EXPIRED_BOARDING",
  "BARK_BOARD_ALL",
  "CONFIRM_SWAP",
  "CREATE_RGB_UTXOS",
  "EXECUTE_SWAP",
  "INIT_SWAP",
  "LIQUID_ISSUE_ASSET",
  // These calls reserve inventory before the background returns the swap ID.
  "MAKER_V2_CREATE_CHAIN",
  "MAKER_V2_CREATE_REVERSE",
  "MAKER_V2_QUOTE_SUBMARINE",
  "MAKER_V2_FUND_SUBMARINE",
  "MAKER_V2_PAY_REVERSE",
  "MAKER_V2_REFUND_SUBMARINE",
  "ORCHESTRA_SPARK_FUND",
  "ORCHESTRA_SUBMIT_ORDER",
  "RGB_INSTANT_OFFER_CANCEL",
  "RGB_ISSUE_ASSET_INTERNAL",
  // A full scan: it can run past 30s, and a retry would race the running one.
  "RGB_L1_CONTINUE_OUTDATED",
  "RGB_L1_REPAIR_STORE",
  "RGB_L1_START_NEW_WALLET",
  "RGB_RESTORE_BACKUP",
  "RGB_L1_REPLACE_CLOUD_BACKUP",
  "RGB_L1_RESTORE_COPY",
  "SEND_ASSET",
  "SEND_BTC",
  "SEND_PAYMENT",
  "LIGHTNING_NWC_CREATE_INVOICE",
  "LIGHTNING_NWC_PAY_INVOICE",
  "SPARK_AUTO_CLAIM_L1_DEPOSIT",
  "SPARK_SWEEP_L1_DEPOSITS",
  "UI_LNURL_AUTH",
  "UI_LNURL_WITHDRAW",
  "VSS_RESTORE_BACKUP",
]);

export function getBackgroundMessageTimeoutMs(
  action: BackgroundAction,
  protocol?: ProtocolType,
): number | null {
  // RGB's first sync/full scan may exceed 30s when switching networks. A UI
  // timeout cannot cancel it: keep awaiting the result instead of enabling a
  // retry while the old connection is still mutating the adapter and storage.
  if (action === "CONNECT_PROTOCOL" && protocol === "RGB_L1") return null;
  if (
    action === "RGB_LIST_RECEIVE_REQUESTS" ||
    action === "RGB_UPDATE_RECEIVE_REQUEST" ||
    action === "RGB_CANCEL_SEND"
  )
    return null;
  return ACTIONS_WITHOUT_CLIENT_TIMEOUT.has(action) ? null : BACKGROUND_MSG_TIMEOUT_MS;
}

export interface BackgroundErrorResponse {
  error: string;
  code?: string;
  protocol?: ProtocolType;
  data?: unknown;
}

export class BackgroundApiError extends Error {
  code?: string;
  protocol?: ProtocolType;
  data: BackgroundErrorResponse;

  constructor(response: BackgroundErrorResponse) {
    super(response.error);
    this.name = "BackgroundApiError";
    this.code = response.code;
    this.protocol = response.protocol;
    this.data = response;
  }
}

async function sendMessage<T = unknown>(
  action: BackgroundAction,
  data?: Record<string, unknown>,
  protocol?: ProtocolType,
): Promise<T> {
  const t0 = Date.now();
  log.info(
    `[backgroundApi] → ${action}`,
    protocol ? `(protocol: ${protocol})` : "",
    data ? data : "",
  );

  return new Promise((resolve, reject) => {
    const payloadData: Record<string, unknown> = { ...data };
    if (protocol !== undefined) {
      payloadData.protocol = protocol;
    }

    let settled = false;

    const timeoutMs = getBackgroundMessageTimeoutMs(
      action,
      payloadData.protocol as ProtocolType | undefined,
    );
    const timer =
      timeoutMs === null
        ? undefined
        : setTimeout(() => {
            if (settled) return;
            settled = true;
            log.error(`[backgroundApi] ✗ ${action} timed out after ${timeoutMs / 1000}s`);
            reject(
              new Error(`Background message "${action}" timed out after ${timeoutMs / 1000}s`),
            );
          }, timeoutMs);

    chrome.runtime.sendMessage({ action, data: payloadData }, (response) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);

      const elapsed = Date.now() - t0;

      if (chrome.runtime.lastError) {
        log.error(
          `[backgroundApi] ✗ ${action} lastError after ${elapsed}ms:`,
          chrome.runtime.lastError.message,
        );
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }

      if (response && response.error) {
        log.error(`[backgroundApi] ✗ ${action} error after ${elapsed}ms:`, response.error);
        reject(new BackgroundApiError(response));
        return;
      }

      log.info(`[backgroundApi] ✓ ${action} completed in ${elapsed}ms`);
      resolve(response as T);
    });
  });
}

// ============================================================================
// Node Operations (protocol-aware)
// ============================================================================

export async function getNodeInfo(protocol?: ProtocolType): Promise<NodeInfoResponse> {
  return sendMessage<NodeInfoResponse>("GET_NODE_INFO", undefined, protocol);
}

export function getConnectedRgbNodeInfo() {
  return sendMessage<
    Pick<NodeInfoResponse, "alias" | "pubkey" | "block_height" | "synced_to_chain">
  >("GET_CONNECTED_RGB_NODE_INFO");
}

export async function getOnchainBalance(protocol?: ProtocolType): Promise<OnchainBalance> {
  return sendMessage<OnchainBalance>("GET_ONCHAIN_BALANCE", undefined, protocol);
}

/** Bark's on-chain funding address, with the terms a screen must show with it. */
export async function getBarkBoarding(): Promise<{
  address: string;
  expiryHeight: number;
  keypairIndex: number;
  minBoardAmountSats: number;
  requiredConfirmations: number;
}> {
  return sendMessage("GET_BARK_BOARDING");
}

/** Board everything sitting at Bark's funding address. */
export async function barkBoardAll(): Promise<Record<string, unknown>> {
  return sendMessage("BARK_BOARD_ALL");
}

export async function getOnchainAddress(protocol?: ProtocolType): Promise<Address> {
  return sendMessage<Address>("GET_ADDRESS", undefined, protocol);
}

export async function decodeRgbInvoice(
  invoice: string,
  protocol?: ProtocolType,
): Promise<RgbInvoiceData> {
  return sendMessage<RgbInvoiceData>("DECODE_RGB_INVOICE", { invoice }, protocol);
}

/**
 * Deposit-detection freshness for Liquid: forces a bounded lwk rescan +
 * snapshot rebuild (the background throttles to one forced scan per ~10s), so
 * the detection poll sees an incoming deposit within seconds instead of
 * waiting out the regular 20s/30s read-coalescing windows.
 */
export async function refreshLiquidSnapshot(): Promise<void> {
  await sendMessage("REFRESH_LIQUID_SNAPSHOT");
}

export async function sendOnchainBtc(
  address: string,
  amountSat: number,
  // Optional: Liquid sends omit it (lwk applies its own sat/kvB default).
  feeRate?: number,
  protocol?: ProtocolType,
  options?: {
    /** Liquid only: drain the account to the recipient, fee deducted from the amount. */
    sendMax?: boolean;
  },
): Promise<Record<string, unknown>> {
  return sendMessage<Record<string, unknown>>(
    "SEND_BTC",
    { address, amountSat, feeRate, ...(options?.sendMax ? { sendMax: true } : {}) },
    protocol,
  );
}

export async function sendRgbAsset(params: {
  assetId: string;
  amount?: number;
  recipientId: string;
  /** The recipient's RGB invoice; RGB-L1 sends need it. */
  invoice?: string;
  assignment?: { type: string; value: number } | null;
  transportEndpoints: string[];
  /** Optional: Liquid sends omit it (lwk applies its own sat/kvB default). */
  feeRate?: number;
  witnessData?: { amount_sat: number; blinding?: number };
  donation?: boolean;
  protocol?: ProtocolType;
  /**
   * Minimum confirmations rgb-lib requires on the colored input UTXOs. Omit to
   * use the engine default (1). RGB-L1 sends pass 0 so a 0-conf change/witness
   * UTXO — already counted as spendable — can be spent.
   */
  minConfirmations?: number;
}): Promise<Record<string, unknown>> {
  return sendMessage<Record<string, unknown>>(
    "SEND_ASSET",
    {
      assetId: params.assetId,
      amount: params.amount,
      recipientId: params.recipientId,
      invoice: params.invoice,
      assignment: params.assignment ?? undefined,
      transportEndpoints: params.transportEndpoints,
      feeRate: params.feeRate,
      witnessData: params.witnessData,
      donation: params.donation,
      minConfirmations: params.minConfirmations,
    },
    params.protocol,
  );
}

// ============================================================================
// Protocol Management
// ============================================================================

export async function connectProtocol(
  protocol: ProtocolType,
  config: BaseProtocolConfig & Record<string, unknown>,
): Promise<{ success: boolean; state?: WalletStatePayload }> {
  return sendMessage<{ success: boolean; state?: WalletStatePayload }>("CONNECT_PROTOCOL", {
    protocol,
    config,
  });
}

export async function disconnectProtocol(
  protocol: ProtocolType,
): Promise<{ success: boolean; state?: WalletStatePayload }> {
  return sendMessage<{ success: boolean; state?: WalletStatePayload }>("DISCONNECT_PROTOCOL", {
    protocol,
  });
}

/**
 * Rescan and save an RGB-L1 store the consistency check refused, leaving the
 * wallet offline: connect normally afterwards to see whether it worked.
 */
export async function repairRgbL1Store(config: {
  network?: string;
  indexerUrl: string;
  transportEndpoints?: string[];
  spentOutputs?: string[];
}): Promise<{ success: boolean; state?: WalletStatePayload }> {
  return sendMessage<{ success: boolean; state?: WalletStatePayload }>(
    "RGB_L1_REPAIR_STORE",
    config,
  );
}

/**
 * Start a new RGB wallet on the same seed. The current RGB state is set aside,
 * not deleted, and the wallet reopens empty.
 */
export async function startNewRgbL1Wallet(): Promise<{ success: boolean }> {
  return sendMessage<{ success: boolean }>("RGB_L1_START_NEW_WALLET", {});
}

/** Turn Spark or Arkade back on: it connects now and on every unlock. */
export async function enableAccount(
  protocol: "SPARK" | "ARKADE",
): Promise<{ success: boolean; state?: WalletStatePayload }> {
  return sendMessage<{ success: boolean; state?: WalletStatePayload }>("ENABLE_ACCOUNT", {
    protocol,
  });
}

export async function setActiveProtocol(
  protocol: ProtocolType,
): Promise<{ success: boolean; state?: WalletStatePayload }> {
  return sendMessage<{ success: boolean; state?: WalletStatePayload }>("SET_ACTIVE_PROTOCOL", {
    protocol,
  });
}

export async function updateProtocolNetwork(
  protocol: WalletAccountProtocol,
  network: WalletAccountNetwork,
): Promise<{ success: boolean; state?: WalletStatePayload }> {
  return sendMessage<{ success: boolean; state?: WalletStatePayload }>("UPDATE_PROTOCOL_NETWORK", {
    protocol,
    network,
  });
}

export async function updateArkadeLifecycleSettings(params: {
  delegationEnabled: boolean;
  delegatorUrl: string;
  vtxoThresholdSeconds: number;
}): Promise<{ success: boolean; reconnected: boolean; state?: WalletStatePayload }> {
  return sendMessage<{ success: boolean; reconnected: boolean; state?: WalletStatePayload }>(
    "UPDATE_ARKADE_LIFECYCLE_SETTINGS",
    params as Record<string, unknown>,
  );
}

export async function updateArkadeWalletMode(
  walletMode: "static" | "hd",
): Promise<{ success: boolean; reconnected: boolean; state?: WalletStatePayload }> {
  return sendMessage<{ success: boolean; reconnected: boolean; state?: WalletStatePayload }>(
    "UPDATE_ARKADE_WALLET_MODE",
    { walletMode },
  );
}

export async function clearRlnConfig(): Promise<{ success: boolean; state?: WalletStatePayload }> {
  return sendMessage<{ success: boolean; state?: WalletStatePayload }>("CLEAR_RLN_CONFIG");
}

export async function getActiveProtocol(): Promise<ProtocolType | null> {
  return sendMessage<ProtocolType | null>("GET_ACTIVE_PROTOCOL");
}

export async function getSupportedProtocols(): Promise<ProtocolType[]> {
  return sendMessage<ProtocolType[]>("GET_SUPPORTED_PROTOCOLS");
}

export async function getAllConnectionInfo(): Promise<Record<ProtocolType, ConnectionInfo>> {
  return sendMessage<Record<ProtocolType, ConnectionInfo>>("GET_ALL_CONNECTION_INFO");
}

// ============================================================================
// Asset Operations
// ============================================================================

export async function listAssets(protocol?: ProtocolType): Promise<UnifiedAsset[]> {
  return sendMessage<UnifiedAsset[]>("LIST_ASSETS", undefined, protocol);
}

export function listConnectedRgbAssets(protocol: "RGB_L1" | "RGB_LN") {
  return sendMessage<UnifiedAsset[]>("LIST_RGB_WALLET_ASSETS", undefined, protocol);
}

export function getRgbContractMetadata(assetId: string, protocol: "RGB_L1" | "RGB_LN") {
  return sendMessage<RgbContractMetadata | null>(
    "GET_RGB_CONTRACT_METADATA",
    { assetId },
    protocol,
  );
}

export async function listAllAssets(): Promise<UnifiedAsset[]> {
  return sendMessage<UnifiedAsset[]>("LIST_ALL_ASSETS");
}

export async function getAsset(assetId: string, protocol?: ProtocolType): Promise<UnifiedAsset> {
  return sendMessage<UnifiedAsset>("GET_ASSET", { assetId }, protocol);
}

/** One adapter that failed to sync during an explicit refresh. */
export interface BalanceRefreshFailure {
  protocol: string;
  message: string;
}

/**
 * Explicit balance refresh across every connected adapter.
 *
 * Resolves even when individual protocols fail — one dead node must not block
 * the others — so the per-protocol outcomes come back in `failures` instead.
 * Callers that are user-initiated should surface them: a refresh that silently
 * syncs nothing leaves stale balances on screen and is indistinguishable from
 * "nothing new arrived".
 */
export async function refreshBalances(): Promise<{ failures: BalanceRefreshFailure[] }> {
  const response = await sendMessage<{ failures?: BalanceRefreshFailure[] } | undefined>(
    "REFRESH_BALANCES",
  );
  return { failures: response?.failures ?? [] };
}

export interface SparkTokenBalance {
  id: string;
  ticker: string;
  name: string;
  /** Exact base units as a decimal string. */
  amount: string;
}

export async function getSparkTokenBalances(): Promise<SparkTokenBalance[]> {
  return sendMessage<SparkTokenBalance[]>("SPARK_GET_TOKEN_BALANCES");
}

export async function getAssetBalance(
  assetId: string,
  protocol?: ProtocolType,
): Promise<RgbAssetBalance> {
  return sendMessage<RgbAssetBalance>("GET_ASSET_BALANCE", { assetId }, protocol);
}

export async function listChannels(protocol?: ProtocolType): Promise<LightningChannel[]> {
  return sendMessage<LightningChannel[]>("LIST_CHANNELS", undefined, protocol);
}

export async function estimateFee(): Promise<FeeEstimate> {
  return sendMessage<FeeEstimate>("ESTIMATE_FEE");
}

// ============================================================================
// Transaction Operations
// ============================================================================

export async function listTransactions(
  filter?: TransactionFilter,
  protocol?: ProtocolType,
): Promise<UnifiedTransaction[]> {
  return sendMessage<UnifiedTransaction[]>("LIST_TRANSACTIONS", { filter }, protocol);
}

export async function listAllTransactions(
  filter?: TransactionFilter,
): Promise<UnifiedTransaction[]> {
  return sendMessage<UnifiedTransaction[]>("LIST_ALL_TRANSACTIONS", { filter });
}

export async function getTransaction(txId: string, assetId?: string): Promise<UnifiedTransaction> {
  return sendMessage<UnifiedTransaction>("GET_TRANSACTION", { txId, assetId });
}

// ============================================================================
// Direct Node API (raw SDK calls, matching desktop-app patterns)
// ============================================================================

/** Protocol-specific payment history. RGB returns raw RLN payments; other protocols return adapter-backed history. */
export async function listNodePayments(protocol?: ProtocolType): Promise<unknown> {
  return sendMessage<unknown>("LIST_NODE_PAYMENTS", undefined, protocol);
}

/** BTC on-chain transactions (like desktop-app listTransactions) */
export async function listNodeTransactions(
  options?: {
    skip_sync?: boolean;
  },
  protocol?: ProtocolType,
): Promise<{ transactions?: NodeTransaction[] }> {
  return sendMessage<{ transactions?: NodeTransaction[] }>(
    "LIST_NODE_TRANSACTIONS",
    options as Record<string, unknown>,
    protocol,
  );
}

/** RGB on-chain transfers (like desktop-app listTransfers) */
export async function listNodeTransfers(
  options?: {
    asset_id?: string;
  },
  protocol?: ProtocolType,
): Promise<{ transfers?: NodeTransfer[] }> {
  return sendMessage<{ transfers?: NodeTransfer[] }>(
    "LIST_NODE_TRANSFERS",
    options as Record<string, unknown>,
    protocol,
  );
}

/** RGB node swaps (maker + taker sides). Caller filters by asset_id locally. */
export async function listNodeSwaps(
  protocol?: ProtocolType,
): Promise<{ maker?: NodeSwap[]; taker?: NodeSwap[] }> {
  return sendMessage<{ maker?: NodeSwap[]; taker?: NodeSwap[] }>(
    "LIST_NODE_SWAPS",
    undefined,
    protocol,
  );
}

export async function backupRgbNodeToFile(params: {
  backupPath: string;
  password: string;
  lockBeforeBackup?: boolean;
  expectedTarget?: string;
}): Promise<{ success: boolean; backupPath: string }> {
  return sendMessage<{ success: boolean; backupPath: string }>("BACKUP_RGB_NODE_FILE", {
    backupPath: params.backupPath,
    password: params.password,
    lockBeforeBackup: params.lockBeforeBackup !== false,
    expectedTarget: params.expectedTarget,
  });
}

// ============================================================================
// Payment Operations
// ============================================================================

export async function createInvoice(
  request: InvoiceRequest,
  protocol?: ProtocolType,
): Promise<Invoice> {
  return sendMessage<Invoice>(
    "CREATE_INVOICE",
    request as unknown as Record<string, unknown>,
    protocol,
  );
}

export async function createSparkInvoice(request: InvoiceRequest): Promise<Invoice> {
  return sendMessage<Invoice>(
    "CREATE_SPARK_INVOICE",
    request as unknown as Record<string, unknown>,
  );
}

export async function createRgbInvoice(
  assetId?: string,
  witness?: boolean,
  assignment?: { type: "Fungible"; value: number },
  durationSeconds?: number,
  minConfirmations?: number,
  options?: {
    quota?: number;
    receiveAmountPolicy?: "Whatever" | "Exact" | "AtLeast";
  },
): Promise<Record<string, unknown>> {
  return sendMessage<Record<string, unknown>>("CREATE_RGB_INVOICE_INTERNAL", {
    assetId,
    witness: witness ?? true,
    assignment,
    durationSeconds: durationSeconds || 3600,
    minConfirmations: minConfirmations ?? 1,
    ...(options?.quota && options.quota > 1 ? { quota: options.quota } : {}),
    ...(options?.receiveAmountPolicy && options.receiveAmountPolicy !== "Whatever"
      ? { receiveAmountPolicy: options.receiveAmountPolicy }
      : {}),
  });
}

/** Issue a new NIA asset on the active RGB wallet (RLN node or RGB-L1). Returns { assetId, asset }. */
export async function issueRgbAsset(
  params:
    | { schema?: "nia"; ticker: string; name: string; precision: number; amounts: number[] }
    | {
        schema: "uda";
        ticker: string;
        name: string;
        details?: string | null;
        media?: RgbMediaPayload | null;
        attachments?: RgbMediaPayload[];
      }
    | {
        schema: "cfa";
        name: string;
        details?: string | null;
        precision: number;
        amounts: number[];
        media?: RgbMediaPayload | null;
      },
): Promise<{ assetId?: string; asset?: Record<string, unknown> }> {
  return sendMessage<{ assetId?: string; asset?: Record<string, unknown> }>(
    "RGB_ISSUE_ASSET_INTERNAL",
    params,
  );
}

/** The RGB schemas the connected wallet can issue ("nia", "uda", "cfa"). */
export async function getRgbIssueSchemas(): Promise<string[]> {
  const r = await sendMessage<{ schemas?: string[] }>("RGB_ISSUE_SCHEMAS", {});
  return r?.schemas ?? [];
}

/** A stored RGB media as base64, or null when the wallet has none for that digest. */
export async function getRgbAssetMedia(digest: string): Promise<string | null> {
  const r = await sendMessage<{ data?: string | null }>("RGB_GET_ASSET_MEDIA", { digest });
  return r?.data ?? null;
}

export async function createRgbUtxos(params?: {
  num?: number;
  size?: number;
  feeRate?: number;
  upTo?: boolean;
}): Promise<{ success: boolean }> {
  return sendMessage<{ success: boolean }>("CREATE_RGB_UTXOS", {
    num: params?.num ?? 4,
    size: params?.size ?? 32500,
    ...(params?.feeRate !== undefined ? { feeRate: params.feeRate } : {}),
    upTo: params?.upTo ?? false,
  });
}

export interface RgbUnspent {
  utxo: { outpoint: string; btc_amount: number; colorable: boolean };
  rgb_allocations: Array<{
    asset_id?: string | null;
    assignment: { type?: string; value?: number | string } | unknown;
    settled: boolean;
  }>;
  /** Blinded receives that reserved this UTXO and have not settled yet. */
  pending_blinded?: number;
}

export async function listRgbUnspents(): Promise<{ unspents: RgbUnspent[] }> {
  return sendMessage<{ unspents: RgbUnspent[] }>("LIST_RGB_UNSPENTS");
}

export type RgbPsbtSummary = import("@kaleidoswap/wallet-engine").RgbPsbtSummary;

type RgbPreviewParams =
  | { kind: "send_asset"; params: Parameters<typeof sendRgbAsset>[0] }
  | { kind: "send_btc"; params: { address: string; amount: number; feeRate?: number } }
  | {
      kind: "create_utxos";
      params: { num: number; size: number; feeRate?: number; upTo?: boolean };
    };

/**
 * Exact fee and outputs of a send or UTXO creation, from a dry run that saves,
 * signs and broadcasts nothing. Rejects when the wallet cannot preview it.
 */
export async function previewRgbOperation(
  request: RgbPreviewParams,
  { signal }: { signal?: AbortSignal } = {},
): Promise<RgbPsbtSummary> {
  const operationId = crypto.randomUUID();
  const cancel = () => {
    sendMessage("RGB_CANCEL_PREVIEW", { operationId }).catch(() => undefined);
  };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    return await sendMessage<RgbPsbtSummary>("RGB_PREVIEW", { ...request, operationId }, "RGB_L1");
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}

export async function estimateRgbFee(blocks = 6): Promise<{ fee_rate: number }> {
  return sendMessage<{ fee_rate: number }>("ESTIMATE_RGB_FEE", { blocks });
}

export interface RgbDetailedBalance {
  vanilla: { settled: number; future: number; spendable: number };
  colored: { settled: number; future: number; spendable: number };
}

export async function getRgbDetailedBalance(): Promise<RgbDetailedBalance> {
  return sendMessage<RgbDetailedBalance>("GET_RGB_DETAILED_BALANCE");
}

// ---- RGB wallet-state backup (local file + VSS cloud) --------------------
// RGB is stateful (allocations/consignments can't be rebuilt from the seed), so
// state is backed up after every settled transfer. These reach the node-less
// RGB-L1 (wasm) wallet.

export interface VssBackupInfo {
  backupExists: boolean;
  serverVersion: number | null;
  backupRequired: boolean;
  /** The server copy was not saved by this wallet: uploads wait for the user's choice. */
  conflict?: boolean;
  /** What the wallet holds now. */
  local?: RgbStateSummary;
}

/** Encrypted local backup artifact (rgb-lib's own format). */
export async function rgbBackup(password: string): Promise<Uint8Array> {
  const backupBase64 = await sendMessage<string>("RGB_BACKUP", { password });
  return bytesFromWire(backupBase64, "RGB backup");
}

/** Restore wallet state from a local backup artifact produced by {@link rgbBackup}. */
export async function rgbRestoreBackup(
  backupBytes: Uint8Array,
  password: string,
  { acceptOutdated = false }: { acceptOutdated?: boolean } = {},
): Promise<void> {
  return sendMessage<void>("RGB_RESTORE_BACKUP", {
    backupBase64: bytesToWire(backupBytes),
    password,
    acceptOutdated,
  });
}

/** Whether local wallet state has changed since the last backup. */
export async function rgbBackupInfo(): Promise<{ required: boolean }> {
  return sendMessage<{ required: boolean }>("RGB_BACKUP_INFO");
}

/** Configure VSS cloud backup: server URL, per-wallet store id, signing key (hex). */
export async function configureVssBackup(params: {
  serverUrl: string;
  storeId: string;
  signingKeyHex: string;
}): Promise<void> {
  return sendMessage<void>("CONFIGURE_VSS_BACKUP", params);
}

/** Disable VSS cloud backup for this wallet. */
export async function disableVssBackup(): Promise<void> {
  return sendMessage<void>("DISABLE_VSS_BACKUP");
}

/** Upload an encrypted backup to the configured VSS server. Returns the new server version. */
export async function vssBackup(): Promise<{ serverVersion: number | null }> {
  return sendMessage<{ serverVersion: number | null }>("VSS_BACKUP");
}

/** Keep this wallet's state, replacing the server copy the user was shown and no newer one. */
export async function replaceRgbCloudBackup(
  shownVersion: number,
): Promise<{ serverVersion: number | null }> {
  return sendMessage<{ serverVersion: number | null }>("RGB_L1_REPLACE_CLOUD_BACKUP", {
    serverVersion: shownVersion,
  });
}

/** VSS backup status. */
export async function vssBackupInfo(): Promise<VssBackupInfo> {
  return sendMessage<VssBackupInfo>("VSS_BACKUP_INFO");
}

export interface VssRestoreResult {
  serverVersion: number | null;
  rgbAssetCount: number;
}

/** Download and restore wallet state from the configured VSS server. */
export async function vssRestoreBackup({
  acceptOutdated = false,
}: { acceptOutdated?: boolean } = {}): Promise<VssRestoreResult> {
  return sendMessage<VssRestoreResult>("VSS_RESTORE_BACKUP", { acceptOutdated });
}

/** Put an encrypted copy kept in this browser back in place and reconnect. */
export async function restoreRgbCopy(
  id: string,
  { acceptOutdated = false }: { acceptOutdated?: boolean } = {},
): Promise<{ rgbAssetCount: number }> {
  return sendMessage<{ rgbAssetCount: number }>("RGB_L1_RESTORE_COPY", { id, acceptOutdated });
}

/** Reconnect a wallet whose saved state is older than the chain, without what was spent since. */
export async function continueWithOutdatedRgb(): Promise<void> {
  await sendMessage<{ success: boolean }>("RGB_L1_CONTINUE_OUTDATED");
}

/** Enable/disable VSS cloud backup (re-configures or disables on the wallet + persists the flag). */
export async function setRgbL1VssEnabled(enabled: boolean): Promise<{ enabled: boolean }> {
  return sendMessage<{ enabled: boolean }>("RGB_L1_SET_VSS_ENABLED", { enabled });
}

/** Point VSS backup at a custom server, or reset to the default (pass null/empty). Reconfigures the wallet. */
export async function setRgbL1VssServer(
  serverUrl: string | null,
): Promise<{ success: boolean; serverUrl: string | null }> {
  return sendMessage<{ success: boolean; serverUrl: string | null }>("RGB_L1_SET_VSS_SERVER", {
    serverUrl: serverUrl ?? "",
  });
}

export async function decodeInvoice(
  invoice: string,
  protocol?: ProtocolType,
): Promise<DecodedInvoice> {
  return sendMessage<DecodedInvoice>("DECODE_INVOICE", { invoice }, protocol);
}

export async function sendPayment(
  request: { invoice: string; amount?: number; swapContext?: ArkadeSwapEnvironmentContext },
  protocol?: ProtocolType,
): Promise<PaymentResult> {
  return sendMessage<PaymentResult>("SEND_PAYMENT", request as Record<string, unknown>, protocol);
}

export async function getPaymentStatus(
  paymentHash: string,
  protocol?: ProtocolType,
): Promise<PaymentStatus> {
  return sendMessage<PaymentStatus>("GET_PAYMENT_STATUS", { paymentHash }, protocol);
}

export async function getInvoiceStatus(
  invoice: string,
  protocol?: ProtocolType,
): Promise<{ status: string; [key: string]: unknown }> {
  return sendMessage<{ status: string; [key: string]: unknown }>("INVOICE_STATUS", {
    invoice,
    protocol,
  });
}

export async function decodeRgbInvoiceInternal(invoice: string): Promise<RgbInvoiceData> {
  return sendMessage<RgbInvoiceData>("DECODE_RGB_INVOICE_INTERNAL", { invoice });
}

export async function getReceiveAddress(
  assetId?: string,
  protocol?: ProtocolType,
): Promise<Address> {
  return sendMessage<Address>("GET_RECEIVE_ADDRESS", { assetId }, protocol);
}

export interface SparkAutoClaimResult {
  status: "awaiting" | "claimed" | "error";
  txids?: string[];
  error?: string;
}

/**
 * Look up confirmed unclaimed UTXOs for a Spark deposit address and claim
 * them into the wallet.
 * Safe to call repeatedly: returns `awaiting` until a UTXO is confirmed.
 */
export async function sparkAutoClaimL1Deposit(address: string): Promise<SparkAutoClaimResult> {
  return sendMessage<SparkAutoClaimResult>("SPARK_AUTO_CLAIM_L1_DEPOSIT", { address });
}

export interface SparkSweepResult {
  addressesChecked: number;
  claimedTxids: string[];
  errors: string[];
}

/**
 * Claim the static Spark deposit address and sweep earlier single-use ones.
 * Use to recover deposits sent to addresses from a previous session that the
 * deposit-screen poller wouldn't otherwise see.
 */
export async function sparkSweepL1Deposits(): Promise<SparkSweepResult> {
  return sendMessage<SparkSweepResult>("SPARK_SWEEP_L1_DEPOSITS", {});
}

export async function estimateSparkLightningFee(
  invoice: string,
  amountSats?: number,
): Promise<{ feeSat: number | null }> {
  return sendMessage<{ feeSat: number | null }>("SPARK_ESTIMATE_LIGHTNING_FEE", {
    invoice,
    ...(amountSats && amountSats > 0 ? { amountSats } : {}),
  });
}

// ============================================================================
// Swap Operations (Legacy - single-step)
// ============================================================================

export async function getSwapQuote(request: {
  fromAsset: string;
  toAsset: string;
  fromAmount?: number;
  toAmount?: number;
}): Promise<Quote> {
  return sendMessage<Quote>("GET_SWAP_QUOTE", request as Record<string, unknown>);
}

export async function executeSwap(quote: Quote): Promise<Record<string, unknown>> {
  return sendMessage<Record<string, unknown>>("EXECUTE_SWAP", {
    quote: quote as unknown as Record<string, unknown>,
  });
}

export async function getSwapStatus(swapId: string): Promise<Record<string, unknown>> {
  return sendMessage<Record<string, unknown>>("GET_SWAP_STATUS", { swapId });
}

export async function waitForSwapCompletion(
  swapId: string,
  timeoutSecs: number = 300,
  pollIntervalSecs: number = 5,
): Promise<Record<string, unknown>> {
  const timeoutMs = timeoutSecs * 1000;
  const pollIntervalMs = pollIntervalSecs * 1000;
  const start = Date.now();

  while (true) {
    const status = await getSwapStatus(swapId);
    if (status?.status && status.status !== "pending") {
      return status;
    }

    if (Date.now() - start >= timeoutMs) {
      throw new Error("Swap status timeout");
    }

    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }
}

// ============================================================================
// Swap Operations (3-step atomic swap - matching desktop-app flow)
// ============================================================================

/**
 * Fetch trading pairs from the maker.
 * Returns the list of available pairs (base_asset / quote_asset) with min/max order sizes.
 */
export async function getTradingPairs(): Promise<TradingPairsResponse> {
  return sendMessage<TradingPairsResponse>("GET_TRADING_PAIRS");
}

/**
 * Get a REST-based market quote from the maker.
 * This mirrors the desktop-app WebSocket quote_request flow.
 *
 * @param params.from_asset  Asset ID of the source asset
 * @param params.to_asset    Asset ID of the destination asset
 * @param params.from_amount Amount in base units (millisats for BTC)
 * @param params.from_layer  Optional layer hint (default: RGB_LN)
 * @param params.to_layer    Optional layer hint (default: RGB_LN)
 */
export async function getMarketQuote(params: {
  from_asset: string;
  to_asset: string;
  from_amount: number;
  to_amount?: number | null;
  from_layer?: string;
  to_layer?: string;
}): Promise<MarketQuoteResponse> {
  return sendMessage<MarketQuoteResponse>("GET_MARKET_QUOTE", params);
}

/**
 * Step 1 of the 3-step atomic swap: Initialize swap with the maker.
 * POST /api/v1/swaps/init
 *
 * @returns { swapstring, payment_hash }
 */
export async function initSwap(params: {
  rfq_id: string;
  from_asset: string;
  to_asset: string;
  from_amount: number;
  to_amount: number;
}): Promise<SwapInitResponse> {
  return sendMessage<SwapInitResponse>("INIT_SWAP", params);
}

/**
 * Step 2 of the 3-step atomic swap: Register as taker on the node.
 * POST /taker — whitelists the swap on the Lightning node.
 *
 * @param swapstring The swapstring returned by initSwap
 */
export async function takerWhitelist(swapstring: string): Promise<{ success: boolean }> {
  return sendMessage("TAKER_WHITELIST", { swapstring });
}

/**
 * Step 3 of the 3-step atomic swap: Confirm/execute swap with the maker.
 * POST /api/v1/swaps/execute
 *
 * @param params.swapstring   The swapstring from initSwap
 * @param params.taker_pubkey The node's public key
 * @param params.payment_hash The payment hash from initSwap
 */
export async function confirmSwap(params: {
  swapstring: string;
  taker_pubkey: string;
  payment_hash: string;
}): Promise<SwapConfirmResponse> {
  return sendMessage<SwapConfirmResponse>("CONFIRM_SWAP", params);
}

/**
 * Get the node's public key (needed as taker_pubkey in step 3).
 */
export async function getNodePubkey(): Promise<{ pubkey: string }> {
  return sendMessage("GET_NODE_PUBKEY");
}

/**
 * List all swaps from the node for tracking swap progress.
 * Returns { maker: SwapDetails[], taker: SwapDetails[] }
 */
export async function listSwapStatus(): Promise<SwapStatusListResponse> {
  return sendMessage<SwapStatusListResponse>("LIST_SWAP_STATUS");
}

/**
 * Get assets listed by the maker (for swap asset selection / ticker lookup).
 */
export async function getMakerAssets(): Promise<unknown> {
  return sendMessage("GET_MAKER_ASSETS");
}

// ============================================================================
// Portfolio Operations
// ============================================================================

export async function getPortfolioSummary(): Promise<Record<string, unknown>> {
  return sendMessage<Record<string, unknown>>("GET_PORTFOLIO_SUMMARY");
}

// ============================================================================
// Price Operations
// ============================================================================

/**
 * Get BTC price in a single currency (default USD).
 * Returns 0 if the price cannot be fetched.
 */
export async function getBtcPrice(currency: string = "USD"): Promise<number> {
  return sendMessage<number>("GET_BTC_PRICE", { currency });
}

/**
 * Get BTC price in multiple currencies simultaneously.
 * Returns a map of currency → price.
 */
export async function getBtcPriceMulti(currencies: string[]): Promise<Record<string, number>> {
  return sendMessage<Record<string, number>>("GET_BTC_PRICE_MULTI", { currencies });
}

// ============================================================================
// Wallet Lifecycle
// ============================================================================

/**
 * Get the current wallet state from the background service worker.
 * Returns protocol connection status, active protocol, and overall wallet status.
 */
export async function getWalletState(): Promise<WalletStatePayload> {
  return sendMessage<WalletStatePayload>("GET_WALLET_STATE");
}

/**
 * Unlock the wallet in the background.
 * Verifies password, decrypts master mnemonic, connects all protocols.
 * Returns the new wallet state on success.
 */
export async function unlockWallet(
  password: string,
): Promise<{ success: boolean; state?: WalletStatePayload; error?: string }> {
  return sendMessage<{ success: boolean; state?: WalletStatePayload; error?: string }>(
    "WALLET_UNLOCK",
    { password },
  );
}

/**
 * Unlock the wallet in the background using a pre-decrypted mnemonic.
 *
 * The popup has already verified the password and decrypted the mnemonic
 * using Argon2id/AES-GCM in the popup process (where WASM works reliably).
 * This message tells the background to store the mnemonic and connect protocols
 * without needing to run any Argon2id WASM in the service worker.
 */
export async function unlockWalletWithMnemonic(
  mnemonic: string,
): Promise<{ success: boolean; state?: WalletStatePayload; error?: string }> {
  return sendMessage<{ success: boolean; state?: WalletStatePayload; error?: string }>(
    "WALLET_UNLOCK_SESSION",
    { mnemonic },
  );
}

/**
 * Lock the wallet in the background.
 * Clears the in-memory mnemonic, disconnects SPARK + ARKADE, broadcasts state change.
 */
export async function lockWallet(): Promise<void> {
  return sendMessage<void>("WALLET_LOCK");
}

/**
 * Tear down every wallet-bound background connection before local storage is
 * cleared. Unlike a normal lock, reset disconnects all adapters so a newly
 * imported wallet cannot inherit clients initialized with the previous seed.
 */
export async function resetWalletRuntime(): Promise<void> {
  return sendMessage<void>("WALLET_RESET");
}

// ============================================================================
// Arkade-Specific Operations
// ============================================================================

/** Get all offchain VTXOs with their state (preconfirmed / settled / swept / spent) */
export async function getArkVtxos(): Promise<Record<string, unknown>[]> {
  return sendMessage<Record<string, unknown>[]>("ARK_GET_VTXOS");
}

/** Get boarding UTXOs (on-chain UTXOs waiting to be converted to VTXOs) */
export async function getArkBoardingUtxos(): Promise<Record<string, unknown>[]> {
  return sendMessage<Record<string, unknown>[]>("ARK_GET_BOARDING_UTXOS");
}

/**
 * Initiate onboarding: settle confirmed boarding UTXOs into VTXOs.
 * Returns the commitment txid.
 */
export async function arkOnboard(): Promise<{ txid: string }> {
  return sendMessage<{ txid: string }>("ARK_ONBOARD");
}

/**
 * Collaborative exit: convert VTXOs back to on-chain Bitcoin.
 * @param address  Bitcoin on-chain destination (bc1/tb1)
 * @param amount   Sats to offboard; omit to exit all
 */
export async function arkOffboard(address: string, amount?: number): Promise<{ txid: string }> {
  return sendMessage<{ txid: string }>("ARK_OFFBOARD", { address, amount });
}

/** The Arkade operator's dust and, for an exit to `address`, its fee on that output. */
export async function getArkSendTerms(offboard?: {
  address: string;
  amount: number;
}): Promise<{ dustSat: number; offboardFeeSat: number | null }> {
  return sendMessage("ARK_GET_SEND_TERMS", offboard ?? {});
}

/** Which Arkade commitment transactions have confirmed on-chain. */
export async function getArkTxConfirmed(txids: string[]): Promise<Record<string, boolean>> {
  return sendMessage("ARK_GET_TX_CONFIRMED", { txids });
}

// ============================================================================
// Arkade VTXO Lifecycle Operations
// ============================================================================

/** Whether the connected Liquid wallet can issue assets (engine + LWK support). */
export async function canIssueLiquidAsset(): Promise<{ supported: boolean }> {
  return sendMessage<{ supported: boolean }>("LIQUID_CAN_ISSUE_ASSET");
}

/** Issue a new Liquid asset to this wallet; `amount` is in base units. */
export async function issueLiquidAsset(params: {
  ticker: string;
  name: string;
  precision: number;
  amount: number;
  domain: string;
}): Promise<{ assetId: string; txid: string }> {
  return sendMessage<{ assetId: string; txid: string }>("LIQUID_ISSUE_ASSET", params);
}

/** Issue a new Arkade asset to this wallet; `amount` is in base units. */
export async function issueArkAsset(params: {
  ticker: string;
  name: string;
  precision: number;
  amount: number;
}): Promise<{ assetId: string; txid: string }> {
  return sendMessage<{ assetId: string; txid: string }>("ARK_ISSUE_ASSET", params);
}

/** Get recoverable (orphan) VTXO balance — swept/expired VTXOs that can be reclaimed */
export async function getArkRecoverableBalance(): Promise<{
  recoverable: string;
  subdust: string;
  includesSubdust: boolean;
  vtxoCount: number;
}> {
  return sendMessage("ARK_GET_RECOVERABLE_BALANCE");
}

/** Recover orphan VTXOs back to the wallet's Arkade address */
export async function arkRecoverVtxos(): Promise<{ txid: string }> {
  return sendMessage<{ txid: string }>("ARK_RECOVER_VTXOS");
}

// --- Arkade Intents ---

export interface ArkadeIntentsState {
  config: { enabled: boolean; relays: string[]; solverPubkey: string };
  /**
   * Solver serving the current network with defaults applied — what the receive
   * rail needs to say whether a third party is in the path. `config.provider`
   * cannot answer that: unset means "the network's default", and on mainnet
   * that default is Ark Labs'.
   */
  effectiveProvider: "kaleidoswap" | "arkade-labs" | "none";
  /** The wallet's actual Arkade network (never assumed mainnet). */
  network?: "signet" | "mainnet";
  /** Set when the effective solver is reached over HTTP. */
  solverUrl?: string;
  /** Every solver asked to quote on this network; each swap goes to the best quote. */
  solvers?: { id: string; name: string; thirdParty: boolean; endpoint?: string }[];
  initialized: boolean;
}

export type { ArkadeIntentsCardState } from "@/background/arkade-intents";

/** The solver's live card (limits + fee), or why there is none right now. */
export async function getArkadeIntentsCard(): Promise<
  import("@/background/arkade-intents").ArkadeIntentsCardState
> {
  return sendMessage("ARK_INTENTS_GET_CARD");
}

/** Current Intents feature flag + pinned solver card + init status. */
export async function getArkadeIntentsState(): Promise<ArkadeIntentsState> {
  return sendMessage<ArkadeIntentsState>("ARK_INTENTS_GET_STATE");
}

export type {
  ArkadeIntentsRefundOutcome,
  ArkadeIntentsRefundResult,
  ArkadeIntentsSwapView,
} from "@/background/arkade-intents-swaps";

/** Every corridor swap on record, newest first — terminal ones included. */
export async function listArkadeIntentsSwaps(): Promise<{
  swaps: import("@/background/arkade-intents-swaps").ArkadeIntentsSwapView[];
}> {
  return sendMessage("ARK_INTENTS_LIST_SWAPS");
}

/** Push the refund for a stalled send and report the outcome. Safe to call twice, or early. */
export async function refundArkadeIntentsSwap(
  id: string,
): Promise<import("@/background/arkade-intents-swaps").ArkadeIntentsRefundResult> {
  return sendMessage("ARK_INTENTS_REFUND_SWAP", { id });
}

/** Toggle the flag or repoint the pinned solver; enabling also initializes. */
export async function setArkadeIntentsState(update: {
  enabled?: boolean;
  relays?: string[];
  solverPubkey?: string;
}): Promise<ArkadeIntentsState> {
  return sendMessage<ArkadeIntentsState>("ARK_INTENTS_SET_CONFIG", update);
}

export interface ArkadeIntentsSendQuote {
  rfqId: string;
  /** What leaves the Arkade balance. */
  fundAmountSats: number;
  /** What the invoice receives. */
  invoiceAmountSats: number;
  /** The spread — this wire has no separate fee field. */
  feeSats: number;
  /** Funding deadline, unix seconds. */
  validUntil: number;
  /** When the refund path opens if the solver never pays, unix seconds. */
  refundLocktime?: number;
  solverPubkey: string;
  /** Who quoted, when the background knows (it picks among several solvers). */
  solverName?: string;
  solverThirdParty?: boolean;
}

/**
 * Quote a Lightning payment out of the Arkade balance. Moves nothing and can
 * be repeated; the address to fund stays background-side.
 */
export async function quoteArkadeIntentsSend(invoice: string): Promise<ArkadeIntentsSendQuote> {
  return sendMessage<ArkadeIntentsSendQuote>("ARK_INTENTS_QUOTE_SEND", { invoice });
}

/**
 * Fund the quoted lockup — irreversible, and what accepts the quote. Takes
 * only the quote id; the background funds the address it derived itself.
 */
export async function fundArkadeIntentsSend(
  rfqId: string,
  swapContext?: ArkadeSwapEnvironmentContext,
): Promise<{ rfqId: string; fundingTxid: string; fundAmountSats: number }> {
  return sendMessage("ARK_INTENTS_FUND_SEND", { rfqId, swapContext });
}

export interface ArkadeIntentsReceiveQuote {
  rfqId: string;
  /** The solver's hold invoice — paying it arms the swap. */
  invoice: string;
  /** What the payer sends. */
  payAmountSats: number;
  /** What lands on Arkade. */
  expectedAmountSats: number;
  /** Last moment the invoice can be paid, unix seconds. */
  invoiceExpiresAt: number;
  solverName?: string;
  solverThirdParty?: boolean;
}

/** Ask the solvers for a hold invoice. Nothing commits until it is paid. */
export async function quoteArkadeIntentsReceive(
  amountSats: number,
): Promise<ArkadeIntentsReceiveQuote> {
  return sendMessage<ArkadeIntentsReceiveQuote>("ARK_INTENTS_QUOTE_RECEIVE", { amountSats });
}

/**
 * Claim the solver-funded lockup — what completes the swap by publishing the
 * preimage. The watch alarm does this too; this is the impatient path.
 */
export async function claimArkadeIntentsReceive(rfqId: string): Promise<{ phase: string }> {
  return sendMessage("ARK_INTENTS_CLAIM_RECEIVE", { rfqId });
}

/** Force one reconcile pass (the alarm runs it every 2 minutes anyway). */
export async function reconcileArkadeIntents(): Promise<{
  settled: string[];
  refunded: string[];
  cancelled: string[];
  needsRecovery: string[];
  pending: string[];
  errors: { id: string; error: unknown }[];
}> {
  return sendMessage("ARK_INTENTS_RECONCILE");
}

/** Get expired boarding UTXOs that can no longer be onboarded cooperatively */
export async function getArkExpiredBoardingUtxos(): Promise<
  { txid: string; vout: number; value: number }[]
> {
  return sendMessage("ARK_GET_EXPIRED_BOARDING_UTXOS");
}

/** Sweep expired boarding UTXOs back to a fresh boarding address via unilateral exit */
export async function arkSweepExpiredBoarding(): Promise<{ txid: string }> {
  return sendMessage<{ txid: string }>("ARK_SWEEP_EXPIRED_BOARDING");
}

/** Delegate all spendable VTXOs to the configured delegator for offline renewal */
export async function arkDelegateVtxos(): Promise<{ delegated: number; failed: number }> {
  return sendMessage("ARK_DELEGATE_VTXOS");
}

/** Get delegation service info (pubkey, fee, address) */
export async function getArkDelegateInfo(): Promise<{
  configured: boolean;
  [key: string]: unknown;
}> {
  return sendMessage("ARK_GET_DELEGATE_INFO");
}

/** Get Arkade server info (sessionDuration, scheduledSession) */
export async function getArkInfo(): Promise<{
  sessionDuration: string;
  scheduledSession: {
    nextStartTime: string;
    nextEndTime: string;
    period: string;
    duration: string;
  } | null;
}> {
  return sendMessage("ARK_GET_INFO");
}

// ============================================================================
// Flashnet Operations (Spark-backed USDB)
// ============================================================================

export async function flashnetGetBalance(): Promise<FlashnetBalanceWire> {
  return sendMessage<FlashnetBalanceWire>("FLASHNET_GET_BALANCE");
}

export async function flashnetGetRewards(): Promise<FlashnetRewardsWire> {
  return sendMessage<FlashnetRewardsWire>("FLASHNET_GET_REWARDS");
}

export async function flashnetGetRewardsPayouts(params?: {
  limit?: number;
  offset?: number;
}): Promise<FlashnetRewardsPayoutsWire> {
  return sendMessage<FlashnetRewardsPayoutsWire>(
    "FLASHNET_GET_REWARDS_PAYOUTS",
    params as Record<string, unknown> | undefined,
  );
}

// ---------------------------------------------------------------------------
// Orchestra (cross-chain swaps via Flashnet)
// ---------------------------------------------------------------------------

import type {
  OrchestraRoute,
  OrchestraSparkRoute,
  OrchestraEstimate,
  OrchestraQuote,
  OrchestraOrder,
  OrchestraOrderLookup,
  EstimateParams,
  CreateQuoteParams,
  SubmitOrderParams,
} from "@/protocols/spark/orchestra-client";

import type { SparkReview, SparkSwapState, SparkSwapAsset } from "@/lib/swap/orchestra-spark";

export function orchestraSparkRoutes() {
  return sendMessage<OrchestraSparkRoute[]>("ORCHESTRA_SPARK_ROUTES");
}

export function orchestraSparkQuote(sourceAsset: SparkSwapAsset, amount: number) {
  return sendMessage<SparkReview>("ORCHESTRA_SPARK_QUOTE", { sourceAsset, amount });
}

export function orchestraSparkFund(quoteId: string) {
  return sendMessage<SparkSwapState>("ORCHESTRA_SPARK_FUND", { quoteId });
}

export function orchestraSparkStatus() {
  return sendMessage<SparkSwapState | null>("ORCHESTRA_SPARK_STATUS");
}

export async function orchestraGetRoutes(): Promise<OrchestraRoute[]> {
  return sendMessage<OrchestraRoute[]>("ORCHESTRA_GET_ROUTES");
}

export async function orchestraGetEstimate(params: EstimateParams): Promise<OrchestraEstimate> {
  return sendMessage<OrchestraEstimate>(
    "ORCHESTRA_GET_ESTIMATE",
    params as unknown as Record<string, unknown>,
  );
}

export async function orchestraCreateQuote(params: CreateQuoteParams): Promise<OrchestraQuote> {
  return sendMessage<OrchestraQuote>(
    "ORCHESTRA_CREATE_QUOTE",
    params as unknown as Record<string, unknown>,
  );
}

export async function orchestraGetOrder(quoteId: string): Promise<OrchestraOrderLookup> {
  return sendMessage<OrchestraOrderLookup>("ORCHESTRA_GET_ORDER", { quoteId });
}

export async function orchestraSubmitOrder(
  params: SubmitOrderParams,
): Promise<{ orderId: string; status: string; readToken?: string }> {
  return sendMessage<{ orderId: string; status: string; readToken?: string }>(
    "ORCHESTRA_SUBMIT_ORDER",
    params as unknown as Record<string, unknown>,
  );
}

export async function orchestraGetStatus(query: {
  id?: string;
  quoteId?: string;
  txHash?: string;
  readToken?: string;
}): Promise<OrchestraOrder> {
  return sendMessage<OrchestraOrder>(
    "ORCHESTRA_GET_STATUS",
    query as unknown as Record<string, unknown>,
  );
}

// dApp permission store — popup-only handlers (EXTENSION_INTERNAL_ACTIONS).

export interface SpendingAllowanceView {
  assetId: string;
  limit: number;
  spent: number;
  windowMs: number;
  windowStart: number;
}

/** Standing "don't ask again" Nostr consent for an origin. */
export interface NostrConsentView {
  all?: boolean;
  signKinds?: number[];
  nip04Encrypt?: boolean;
  nip04Decrypt?: boolean;
  nip44Encrypt?: boolean;
  nip44Decrypt?: boolean;
  /** Auto-rejected without a prompt (Alby "Always reject" / nos2x reject-forever). */
  blockedSignKinds?: number[];
  blockedOps?: Partial<
    Record<"nip04Encrypt" | "nip04Decrypt" | "nip44Encrypt" | "nip44Decrypt", boolean>
  >;
  /** Temporary allows; lazily pruned once expired. Sign kinds and op names share one bucket/expiry. */
  temp?: { signKinds?: number[]; ops?: string[]; expiresAt: number };
  /** Temporary denies — the deny-side mirror of `temp`; lazily pruned once expired. */
  tempBlocked?: { signKinds?: number[]; ops?: string[]; expiresAt: number };
  /** The sign kinds the "Routine event signing" switch added. */
  routineSignKinds?: number[];
  /** The site may request raw Schnorr signatures (each still confirms). */
  schnorr?: boolean;
}

export interface OriginPermissionView {
  origin: string;
  approvedAt: number;
  allowances?: Record<string, SpendingAllowanceView>;
  /** Granted capability allowlist; absent/undefined means full access. */
  methods?: string[];
  /** Standing Nostr "remember this" consent; absent means prompt every time. */
  nostrConsent?: NostrConsentView;
}

export interface WebAppPermissionsResponse {
  approved: OriginPermissionView[];
  blocked: string[];
  blockedAttempts?: Record<
    string,
    { origin: string; lastAttemptAt: number; lastNotifiedAt?: number; type?: string }
  >;
  nwcConnections?: NwcConnectionView[];
  /** Sites whose connect prompt is held back after the last one was declined, closed or ignored. */
  connectBackoffs?: ConnectBackoffView[];
}

export interface ConnectBackoffView {
  origin: string;
  provider: "webapp" | "nostr" | "phone";
  reason: "denied" | "timedOut" | "closed";
  until: number;
}

export async function getWebAppPermissions(): Promise<WebAppPermissionsResponse> {
  return sendMessage<WebAppPermissionsResponse>("GET_WEBAPP_PERMISSIONS");
}

export async function revokeWebAppOrigin(origin: string): Promise<{ success: boolean }> {
  return sendMessage<{ success: boolean }>("REVOKE_WEBAPP_ORIGIN", { origin });
}

export async function blockWebAppOrigin(origin: string): Promise<{ success: boolean }> {
  return sendMessage<{ success: boolean }>("BLOCK_WEBAPP_ORIGIN", { origin });
}

export async function unblockWebAppOrigin(origin: string): Promise<{ success: boolean }> {
  return sendMessage<{ success: boolean }>("UNBLOCK_WEBAPP_ORIGIN", { origin });
}

/** Let a site's connect prompt open again ("connect anyway"). */
export async function clearConnectBackoff(origin: string): Promise<{ success: boolean }> {
  return sendMessage<{ success: boolean }>("CLEAR_CONNECT_BACKOFF", { origin });
}

export async function setSpendingAllowance(params: {
  origin: string;
  assetId: string;
  limit: number;
  windowMs?: number;
}): Promise<{ success: boolean }> {
  return sendMessage<{ success: boolean }>("SET_SPENDING_ALLOWANCE", params);
}

/** Replace an origin's capability allowlist. `methods: null` resets to full access. */
export async function setWebAppMethods(
  origin: string,
  methods: string[] | null,
): Promise<{ success: boolean }> {
  return sendMessage<{ success: boolean }>("SET_WEBAPP_METHODS", { origin, methods });
}

/** Clear an origin's standing Nostr "don't ask again" consent (keeps the approval). */
export async function clearNostrConsent(origin: string): Promise<{ success: boolean }> {
  return sendMessage<{ success: boolean }>("CLEAR_NOSTR_CONSENT", { origin });
}

/** Replace an origin's granular standing Nostr consent. */
export async function setNostrConsent(
  origin: string,
  consent: NostrConsentView,
): Promise<{ success: boolean }> {
  return sendMessage<{ success: boolean }>("SET_NOSTR_CONSENT", { origin, consent });
}

/**
 * Connect-time Nostr permission posture:
 * - `reasonable` — pre-authorise everyday sign kinds; unusual ones still prompt.
 * - `paranoid` — grant nothing; prompt on every request.
 */
export type NostrConsentPreset = "reasonable" | "paranoid";

/** Replace an origin's standing Nostr posture with one of the user-facing presets. */
export async function setNostrConsentPreset(
  origin: string,
  preset: NostrConsentPreset,
): Promise<{ success: boolean }> {
  return sendMessage<{ success: boolean }>("SET_NOSTR_CONSENT_PRESET", { origin, preset });
}

export interface NwcConnectionView {
  pubkey: string;
  clientPubkey: string;
  relay: string;
  connectedAt: number;
  label?: string;
  attributedOrigin?: string;
  permissionScope: string;
  /** "reconnecting" while the background is reopening the relay subscription. */
  status?: "connected" | "reconnecting";
}

export interface NwcConnectResult {
  success: boolean;
  uri: string;
  connection: NwcConnectionView;
}

export type NostrDappActivityType =
  | "zap_request_signed"
  | "nwc_payment_prompted"
  | "nwc_payment_paid"
  | "nwc_payment_failed"
  | "nwc_payment_cancelled";

export interface NostrDappActivityEntry {
  id: string;
  type: NostrDappActivityType;
  createdAt: number;
  origin?: string;
  label?: string;
  method?: string;
  clientPubkey?: string;
  relay?: string;
  amountMsat?: number;
  amountSats?: number;
  invoicePreview?: string;
  destination?: string;
  budget?: {
    scope: string;
    reserved: boolean;
    hasAllowance: boolean;
    remaining?: number;
  };
  zap?: {
    requestId: string;
    senderPubkey: string;
    recipient: string;
    relays: string[];
    eventId?: string;
    addressableCoordinate?: string;
    contentPreview?: string;
  };
  result?: {
    paymentHash?: string;
    preimage?: string;
    feesPaidMsat?: number;
  };
  error?: {
    code?: string;
    message: string;
  };
}

export async function nwcGetConnections(): Promise<NwcConnectionView[]> {
  return sendMessage<NwcConnectionView[]>("NWC_GET_CONNECTIONS");
}

export async function nwcGetActivity(): Promise<NostrDappActivityEntry[]> {
  return sendMessage<NostrDappActivityEntry[]>("NWC_GET_ACTIVITY");
}

export async function nwcConnect(relayUrl?: string): Promise<NwcConnectResult> {
  return sendMessage<NwcConnectResult>("NWC_CONNECT", relayUrl ? { relayUrl } : undefined);
}

export async function nwcDisconnect(pubkey: string): Promise<{ success: boolean }> {
  return sendMessage<{ success: boolean }>("NWC_DISCONNECT", { pubkey });
}

export async function nwcUpdateConnection(params: {
  pubkey: string;
  label?: string;
  attributedOrigin?: string | null;
}): Promise<{ success: boolean; connection?: NwcConnectionView }> {
  return sendMessage<{ success: boolean; connection?: NwcConnectionView }>(
    "NWC_UPDATE_CONNECTION",
    params,
  );
}

export interface LightningNwcStatusView {
  configured: boolean;
  connected: boolean;
  selectedConnected: boolean;
  selectedNode: "rln" | "nwc" | "lnd" | null;
  selectionIssue: "conflict" | "selected-node-unavailable" | null;
  rlnConfigured: boolean;
  nwcConfigured: boolean;
  lndConfigured: boolean;
  network?: string;
  capabilities?: string[];
  alias?: string;
  publicKey?: string;
  errorCode?: string;
}

export async function lightningNwcConnect(
  connectionUri: string,
  options: { switchExternalNode?: boolean } = {},
): Promise<LightningNwcStatusView> {
  const status = await sendMessage<LightningNwcStatusView>("LIGHTNING_NWC_CONNECT", {
    connectionUri,
    switchExternalNode: options.switchExternalNode,
  });
  invalidateQueryCache(LIGHTNING_NWC_PORTFOLIO_CACHE_KEY);
  return status;
}

export async function selectExternalLightningNode(
  node: "rln" | "nwc" | "lnd",
): Promise<LightningNwcStatusView> {
  const status = await sendMessage<LightningNwcStatusView>("LIGHTNING_NWC_SELECT_NODE", { node });
  invalidateQueryCache(LIGHTNING_NWC_PORTFOLIO_CACHE_KEY);
  return status;
}

export async function lightningLndConnect(
  params: {
    baseUrl: string;
    macaroon: string;
  },
  options: { switchExternalNode?: boolean } = {},
): Promise<LightningNwcStatusView> {
  const status = await sendMessage<LightningNwcStatusView>("LIGHTNING_LND_CONNECT", {
    ...params,
    ...(options.switchExternalNode ? { switchExternalNode: true } : {}),
  });
  invalidateQueryCache(LIGHTNING_NWC_PORTFOLIO_CACHE_KEY);
  return status;
}

export async function lightningLndDisconnect(): Promise<LightningNwcStatusView> {
  const status = await sendMessage<LightningNwcStatusView>("LIGHTNING_LND_DISCONNECT");
  invalidateQueryCache(LIGHTNING_NWC_PORTFOLIO_CACHE_KEY);
  return status;
}

export async function lightningNwcDisconnect(): Promise<LightningNwcStatusView> {
  const status = await sendMessage<LightningNwcStatusView>("LIGHTNING_NWC_DISCONNECT");
  invalidateQueryCache(LIGHTNING_NWC_PORTFOLIO_CACHE_KEY);
  return status;
}

export async function lightningNwcGetStatus(): Promise<LightningNwcStatusView> {
  return sendMessage<LightningNwcStatusView>("LIGHTNING_NWC_STATUS");
}

export interface LightningNwcBalanceView {
  balanceMsat: string;
  balanceSats: string;
}

export interface LightningNwcInvoiceStatusView {
  paymentHash: string;
  amountMsat?: string;
  amountSats?: string;
  description?: string;
  status: "unpaid" | "paid" | "expired" | "cancelled" | "not-found" | "unknown";
  createdAtUnixSeconds?: number;
  expiresAtUnixSeconds?: number;
  settledAtUnixSeconds?: number;
}

export interface LightningNwcCreatedInvoiceView extends LightningNwcInvoiceStatusView {
  bolt11: string;
  createdAtUnixSeconds: number;
  expiresAtUnixSeconds: number;
}

export interface LightningNwcPaymentStatusView {
  paymentHash: string;
  amountMsat?: string;
  amountSats?: string;
  feeMsat?: string;
  feeSats?: string;
  status: "pending" | "succeeded" | "failed" | "expired" | "not-found" | "unknown";
  createdAtUnixSeconds?: number;
  settledAtUnixSeconds?: number;
  failureReason?: string;
  preimage?: string;
}

export type LightningNwcHistoryItemView =
  | ({ direction: "incoming" } & LightningNwcInvoiceStatusView)
  | ({ direction: "outgoing" } & LightningNwcPaymentStatusView);

export interface LightningNwcHistoryView {
  supported: boolean;
  complete: boolean;
  items: LightningNwcHistoryItemView[];
}

export async function lightningNwcGetBalance(): Promise<LightningNwcBalanceView> {
  return sendMessage<LightningNwcBalanceView>("LIGHTNING_NWC_GET_BALANCE");
}

export async function lightningNwcCreateInvoice(params: {
  amountSats: number;
  description?: string;
  expirySeconds?: number;
  requestId: string;
}): Promise<LightningNwcCreatedInvoiceView> {
  return sendMessage<LightningNwcCreatedInvoiceView>("LIGHTNING_NWC_CREATE_INVOICE", params);
}

export async function lightningNwcPayInvoice(params: {
  bolt11: string;
  amountSats?: number;
  requestId: string;
}): Promise<LightningNwcPaymentStatusView> {
  const payment = await sendMessage<LightningNwcPaymentStatusView>(
    "LIGHTNING_NWC_PAY_INVOICE",
    params,
  );
  if (payment.status === "succeeded") {
    invalidateQueryCache(LIGHTNING_NWC_PORTFOLIO_CACHE_KEY);
  }
  return payment;
}

export async function lightningNwcLookupInvoice(
  paymentHash: string,
): Promise<LightningNwcInvoiceStatusView> {
  const invoice = await sendMessage<LightningNwcInvoiceStatusView>("LIGHTNING_NWC_LOOKUP_INVOICE", {
    paymentHash,
  });
  if (invoice.status === "paid") {
    invalidateQueryCache(LIGHTNING_NWC_PORTFOLIO_CACHE_KEY);
  }
  return invoice;
}

export async function lightningNwcLookupPayment(
  paymentHash: string,
): Promise<LightningNwcPaymentStatusView> {
  const payment = await sendMessage<LightningNwcPaymentStatusView>("LIGHTNING_NWC_LOOKUP_PAYMENT", {
    paymentHash,
  });
  if (payment.status === "succeeded") {
    invalidateQueryCache(LIGHTNING_NWC_PORTFOLIO_CACHE_KEY);
  }
  return payment;
}

export async function lightningNwcListHistory(
  params: { limit?: number; offset?: number } = {},
): Promise<LightningNwcHistoryView> {
  return sendMessage<LightningNwcHistoryView>("LIGHTNING_NWC_LIST_HISTORY", params);
}

// ── NIP-46 Nostr Connect (nsecBunker) ──────────────────────────────────────

export interface Nip46SessionView {
  signerPubkey: string;
  relay: string;
  createdAt: number;
  connected: boolean;
  authorizedClients: number;
  authorizedClientPubkeys: string[];
  /** Approved clients with display details; absent from older backgrounds. */
  clients?: Nip46ClientView[];
  flow: "bunker" | "nostrconnect";
  /** The connection URI in the scheme matching `flow`. */
  connectionUri: string;
  /** @deprecated use connectionUri — kept for existing callers. */
  bunkerUri: string;
}

export interface Nip46ClientView {
  pubkey: string;
  /** Shortened npub for display. */
  npub: string;
  /** Name the client sent when it connected, if any. */
  name?: string;
  connectedAt?: number;
}

export interface Nip46GenerateResult {
  success: boolean;
  uri: string;
  session: Nip46SessionView;
}

export async function nip46Generate(relayUrl?: string): Promise<Nip46GenerateResult> {
  return sendMessage<Nip46GenerateResult>("NIP46_GENERATE", relayUrl ? { relayUrl } : undefined);
}

export async function nip46Disconnect(): Promise<{ success: boolean }> {
  return sendMessage<{ success: boolean }>("NIP46_DISCONNECT");
}

export async function nip46GetSession(): Promise<Nip46SessionView | null> {
  return sendMessage<Nip46SessionView | null>("NIP46_GET_SESSION");
}

/** Remove one approved NIP-46 client; it needs a new approval to connect again. */
export async function nip46RevokeClient(clientPubkey: string): Promise<{ success: boolean }> {
  return sendMessage<{ success: boolean }>("NIP46_REVOKE_CLIENT", { clientPubkey });
}

/** One-click funding from the test faucet, for the test networks the wallet is on. */
export async function requestTestFunds(targets: {
  rgb: boolean;
  liquid: boolean;
}): Promise<import("@/lib/test-faucet").TestFaucetDripResult> {
  return sendMessage("TEST_FAUCET_DRIP", targets);
}

/**
 * Re-sync the background's active Nostr identity after it was imported,
 * replaced, or removed in Settings (wallet stays unlocked).
 */
export async function refreshNostrIdentity(
  options?: { mode: "import"; secret: string } | { mode: "revert" },
): Promise<{ success: boolean; npub?: string; nsec?: string; error?: string }> {
  return sendMessage<{ success: boolean; npub?: string; nsec?: string; error?: string }>(
    "REFRESH_NOSTR_IDENTITY",
    options,
  );
}

// ============================================================================
// kaleidoswap.me Lightning Address Registry
// ============================================================================

import type {
  AvailabilityResponse as KaleidoswapMeAvailability,
  ClaimResult as KaleidoswapMeClaimResult,
  RefreshResult as KaleidoswapMeRefreshResult,
  ReleaseResult as KaleidoswapMeReleaseResult,
  StoredHandle as KaleidoswapMeStoredHandle,
} from "@/lib/kaleidoswap-me";

export type {
  KaleidoswapMeAvailability,
  KaleidoswapMeClaimResult,
  KaleidoswapMeRefreshResult,
  KaleidoswapMeReleaseResult,
  KaleidoswapMeStoredHandle,
};

export async function kaleidoswapMeCheck(name: string): Promise<KaleidoswapMeAvailability> {
  return sendMessage<KaleidoswapMeAvailability>("KALEIDOSWAP_ME_CHECK", { name });
}

export async function kaleidoswapMeClaim(params: {
  name: string;
  nostrPubkey?: string;
}): Promise<KaleidoswapMeClaimResult> {
  return sendMessage<KaleidoswapMeClaimResult>("KALEIDOSWAP_ME_CLAIM", params);
}

export async function kaleidoswapMeGetHandle(): Promise<KaleidoswapMeStoredHandle | null> {
  return sendMessage<KaleidoswapMeStoredHandle | null>("KALEIDOSWAP_ME_GET_HANDLE");
}

export async function kaleidoswapMeRefreshTarget(): Promise<KaleidoswapMeRefreshResult> {
  return sendMessage<KaleidoswapMeRefreshResult>("KALEIDOSWAP_ME_REFRESH_TARGET");
}

export async function kaleidoswapMeRelease(): Promise<KaleidoswapMeReleaseResult> {
  return sendMessage<KaleidoswapMeReleaseResult>("KALEIDOSWAP_ME_RELEASE");
}

export async function kaleidoswapMeLookupByIdentity(): Promise<KaleidoswapMeStoredHandle | null> {
  return sendMessage<KaleidoswapMeStoredHandle | null>("KALEIDOSWAP_ME_LOOKUP");
}

// ============================================================================
// LNURL UI flows (extension-initiated, not dApp-initiated)
// ============================================================================

export interface LnurlAuthResolveResult {
  domain: string;
  k1: string;
}

export interface LnurlWithdrawResolveResult {
  domain: string;
  minWithdrawableSats: number;
  maxWithdrawableSats: number;
  description: string;
}

export interface LnurlAuthResult {
  success: boolean;
  domain: string;
  key: string;
}

export interface LnurlWithdrawResult {
  success: boolean;
  invoice: string;
  amountSats: number;
  domain: string;
  minWithdrawableSats: number;
  maxWithdrawableSats: number;
  description: string;
}

export async function resolveLnurlAuthMeta(lnurl: string): Promise<LnurlAuthResolveResult> {
  return sendMessage<LnurlAuthResolveResult>("UI_LNURL_AUTH_RESOLVE", { lnurl });
}

export async function resolveLnurlWithdrawMeta(lnurl: string): Promise<LnurlWithdrawResolveResult> {
  return sendMessage<LnurlWithdrawResolveResult>("UI_LNURL_WITHDRAW_RESOLVE", { lnurl });
}

export async function performUiLnurlAuth(lnurl: string): Promise<LnurlAuthResult> {
  return sendMessage<LnurlAuthResult>("UI_LNURL_AUTH", { lnurl });
}

export async function performUiLnurlWithdraw(
  lnurl: string,
  amountSats?: number,
): Promise<LnurlWithdrawResult> {
  return sendMessage<LnurlWithdrawResult>("UI_LNURL_WITHDRAW", {
    lnurl,
    ...(amountSats !== undefined ? { amountSats } : {}),
  });
}

// ── maker-rs v2 venue ──────────────────────────────────────────────────────
//
// The maker-rs `/v2` maker, which needs no RGB Lightning node. Separate
// from the RGB maker calls above: different service, different API.

export interface MakerV2State {
  swapEnvironments?: Record<string, import("@/lib/swap/environments").SwapEnvironment | null>;
  configured: boolean;
  makerUrl: string | null;
  /** A key is stored and the wallet is unlocked, so the next swap attributes. */
  attributed: boolean;
  /** Public identifier of the configured organization key. */
  apiKeyId: string | null;
  apiKeyEnvironment: string | null;
  /** Whether this wallet's engine can run each asset route, and why not. */
  assetRoutes?: MakerV2AssetCapabilities;
}

export interface MakerV2AssetRouteReadiness {
  ready: boolean;
  reason?: string;
}

export interface MakerV2AssetCapabilities {
  /** USDT on RGB → Lightning. */
  usdtRgbToLightning: MakerV2AssetRouteReadiness;
  /** L-USDT → Lightning and Lightning → L-USDT. */
  liquidUsdt: MakerV2AssetRouteReadiness;
  /** An L-USDT payout claims from the maker lockup's own L-BTC. */
  liquidUsdtClaimsFromFeeOutput?: boolean;
}

export interface MakerV2Pairs {
  submarine: unknown;
  reverse: unknown;
  chain: unknown;
}

export async function getMakerV2State(): Promise<MakerV2State> {
  return sendMessage<MakerV2State>("MAKER_V2_GET_STATE");
}

/**
 * Store the venue's maker URL and, optionally, the organization API key that
 * attributes its swaps. An empty `apiKey` clears the stored one.
 */
export async function setMakerV2Config(config: {
  makerUrl: string;
  apiKey?: string;
}): Promise<MakerV2State> {
  return sendMessage<MakerV2State>("MAKER_V2_SET_CONFIG", config);
}

export async function listMakerV2Pairs(): Promise<MakerV2Pairs> {
  return sendMessage<MakerV2Pairs>("MAKER_V2_LIST_PAIRS");
}

/** The chain this wallet settles a maker-v2 swap on. */
export type MakerV2SwapChain = "bitcoin" | "liquid";

export interface MakerV2SwapQuote {
  id: string;
  pairId: string;
  chain: MakerV2SwapChain;
  /** Smallest unit of the from-asset the wallet must lock. */
  expectedAmount: number;
  assetId?: string;
  invoiceAmount: number;
  funded: boolean;
  /**
   * Submarine: the payment hash of the invoice this swap pays. A caller funds
   * only when it matches the invoice it quoted.
   */
  paymentHash?: string;
  /**
   * A lockup attempt was started but no txid was recorded. The swap is not
   * fundable again until the watcher reconciles it from the chain.
   */
  fundingUnresolved?: boolean;
  /**
   * The funding is unresolved, the maker expired the swap and no lockup was
   * seen on chain: most likely nothing left the wallet. Display only.
   */
  fundingNotSeen?: boolean;
}

/**
 * Create a submarine swap: this wallet locks the from-asset, the maker pays
 * the invoice. The lockup address stays background-side — fund by id.
 */
export async function quoteMakerV2Submarine(request: {
  from: "BTC" | "L-BTC" | "USDT-RGB" | "L-USDT";
  to: "BTC";
  invoice: string;
  destinationAccount?: string;
}): Promise<MakerV2SwapQuote> {
  return sendMessage<MakerV2SwapQuote>("MAKER_V2_QUOTE_SUBMARINE", request);
}

/**
 * Send the lockup for a swap created by {@link quoteMakerV2Submarine}.
 * `paymentHash` is the hash of the invoice the caller quoted, or a chain
 * swap's `claimHash`; the background refuses to fund a swap under a different
 * one, and refuses to fund without the pin at all.
 */
export async function fundMakerV2Submarine(
  id: string,
  paymentHash: string,
): Promise<{ id: string; txid: string; amount: number }> {
  return sendMessage<{ id: string; txid: string; amount: number }>("MAKER_V2_FUND_SUBMARINE", {
    id,
    paymentHash,
  });
}

export interface MakerV2SwapSummary extends MakerV2SwapQuote {
  kind: "submarine" | "reverse" | "chain";
  /** Chain only: L-USDT units the claim receives. */
  receiveAmount?: number;
  /** Reverse only: this wallet has started paying the invoice, from this account. */
  paymentProtocol?: MakerV2ReversePaymentProtocol;
  paying?: boolean;
  /** Reverse only: the claim is out. */
  claimed: boolean;
  claimTxid?: string;
  /** Reverse only: the chain shows the claim confirmed. */
  claimConfirmed: boolean;
  /** Reverse only: the maker's lockup and its depth on the last check. */
  lockupTxid?: string;
  lockupConfirmations?: number;
  lockupConfirmationsNeeded?: number;
  /** The network the swap was made on. */
  network?: "mainnet" | "signet";
  /** The account the swap pays out to, as the review chose it. */
  destinationAccount?: string;
  /** Reverse only, paid from Arkade: the Intents corridor swap and what it locked. */
  corridorSwapId?: string;
  corridorFundSat?: number;
  /** The Lightning leg's payment hash, to fold that payment into the swap's row. */
  paymentHash?: string;
  /** Unix ms of each step, for the progress log. */
  paidAt?: number;
  lockupSeenAt?: number;
  claimedAt?: number;
  claimConfirmedAt?: number;
  refundedAt?: number;
  /** Reverse only: the lockup was spent by something other than our claim. */
  lockupLost: boolean;
  /** Reverse only: the maker's hold invoice. */
  invoice?: string;
  createdAt: number;
  fundedTxid?: string;
  status?: string;
  /**
   * No refund out yet and one can be taken: failed or expired by the maker,
   * or past its timeout block while the maker still reports it live, unpaid.
   */
  refundable: boolean;
  /** Chain only: refundable on the user's confirmation (the maker refunded its side). */
  refundAwaitingUser?: boolean;
  /** Chain only: the Bitcoin lockup was taken by something other than our refund. */
  ownLockupSpent?: boolean;
  /** Refundable only because the timeout block passed; the maker says live. */
  timedOut: boolean;
  /** Submarine only: the lockup-chain block the script-path refund is valid from. */
  timeoutBlockHeight?: number;
  refundTxid?: string;
  refunded: boolean;
  /** Lockup-chain height the timelock refund unlocks at, once known. */
  refundableAtHeight?: number;
  lastError?: string;
  /** Asset routes only: the maker's published pair id, e.g. `USDT-RGB/BTC@LN`. */
  makerPairId?: string;
  /** Asset submarines only: this wallet's Esplora shows the maker took the lockup. */
  lockupClaimed?: boolean;
}

export async function listMakerV2Swaps(): Promise<{ swaps: MakerV2SwapSummary[] }> {
  return sendMessage("MAKER_V2_LIST_SWAPS");
}

export type MakerV2RefundOutcome =
  | { state: "broadcast"; txid: string }
  | { state: "confirmed"; txid: string }
  | { state: "waiting"; refundableAtHeight: number; currentHeight: number | null }
  | { state: "not-refundable"; status: string; reason?: string }
  /** Refundable on the user's confirmation only: review it, then confirm. */
  | { state: "awaiting-confirmation"; status: string };

/**
 * The account a Bitcoin refund pays (background `RefundDestinationAccount`):
 * the node-less RGB-L1 account's BTC wallet on the swap's chain, and whether
 * it is online now or why not. The address is the wallet's own either way.
 */
export interface MakerV2RefundDestinationAccount {
  chain: "mainnet" | "mutinynet";
  state: "online" | "off" | "rln" | "network" | "not-connected";
  accountNetwork?: string;
}

/** The refund review (background `MakerV2RefundPreview`). */
export type MakerV2RefundPreview =
  | {
      state: "ready" | "waiting";
      path: "cooperative" | "script";
      destination: string | null;
      destinationAccount: MakerV2RefundDestinationAccount;
      destinationError?: string;
      lockupTxid: string;
      lockupVout: number;
      lockupSat: number;
      lockupConfirmed: boolean;
      feeSatPerVb: number;
      estimatedFeeSat: number;
      receiveSat: number;
      timeoutBlockHeight: number | null;
      currentHeight: number | null;
      blocksRemaining: number | null;
      swapAuthStored: boolean;
    }
  | { state: "refunding" | "refunded"; txid: string }
  | { state: "direct" }
  | { state: "not-refundable"; reason: string };

export interface MakerV2ReverseQuote {
  id: string;
  /** The maker's hold invoice: pay it from any Lightning wallet. */
  invoice: string;
  invoiceAmount: number;
  /** What the maker locks on chain, in `asset`'s smallest unit (sats, or
   * USDT units with six decimals); the claim receives this less a small fee. */
  onchainAmount: number;
  chain: MakerV2SwapChain;
  asset: MakerV2ReverseAsset;
}

export type MakerV2ReverseAsset = "BTC" | "L-BTC" | "USDT-RGB" | "L-USDT";

/**
 * Lightning in, on-chain BTC (`to: "BTC"`), L-BTC or USDT on RGB out. The
 * background claims to this wallet's own account once the lockup confirms.
 */
export async function createMakerV2Reverse(
  amountSats: number,
  to: MakerV2ReverseAsset = "BTC",
  /** The least the review promised, in `to`'s smallest unit. */
  minReceive?: number,
): Promise<MakerV2ReverseQuote> {
  return sendMessage<MakerV2ReverseQuote>("MAKER_V2_CREATE_REVERSE", {
    amountSats,
    to,
    ...(minReceive !== undefined ? { minReceive } : {}),
  });
}

export interface MakerV2ChainQuote {
  id: string;
  /** What this wallet locks, in the from-asset's smallest unit (sats, or L-USDT units). */
  lockAmount: number;
  /** What the maker locks for the claim, in the to-asset's smallest unit. */
  receiveAmount: number;
  /**
   * The hash of the wallet-made claim preimage. Pass it to
   * {@link fundMakerV2Submarine} as the hash: a chain swap pays no invoice.
   */
  claimHash: string;
}

/**
 * Lock on one chain, claim on the other: BTC to L-USDT, L-USDT to BTC, or BTC
 * to L-BTC. The background claims to this wallet's own account once the
 * maker's lockup confirms; fund the lockup with {@link fundMakerV2Submarine}.
 */
export async function createMakerV2Chain(request: {
  from: "BTC" | "L-USDT";
  to: "BTC" | "L-USDT" | "L-BTC";
  /** What to lock, in the from-asset's smallest unit. */
  amount: number;
  /** The least the review promised, in the to-asset's smallest unit. */
  minReceive?: number;
}): Promise<MakerV2ChainQuote> {
  return sendMessage<MakerV2ChainQuote>("MAKER_V2_CREATE_CHAIN", {
    from: request.from,
    to: request.to,
    amount: request.amount,
    ...(request.minReceive !== undefined ? { minReceive: request.minReceive } : {}),
  });
}

export type MakerV2ReversePaymentProtocol = "SPARK" | "RGB_LN" | "EXTERNAL_LN" | "ARKADE";

/**
 * Pay a reverse swap's invoice from one of this wallet's Lightning-capable
 * accounts. Resolves once the payment is started: a hold invoice settles
 * only after the claim, and the swap list reports how it goes.
 */
export async function payMakerV2Reverse(
  id: string,
  protocol: MakerV2ReversePaymentProtocol,
): Promise<{ state: "started"; protocol: MakerV2ReversePaymentProtocol }> {
  return sendMessage("MAKER_V2_PAY_REVERSE", { id, protocol });
}

export interface MakerV2RecoveryReport {
  nextKeyIndex: number;
  found: number;
  recovered: string[];
  refundable: string[];
}

/** Rebuild swap records and the key counter from the maker after a reinstall. */
export async function recoverMakerV2Swaps(): Promise<MakerV2RecoveryReport> {
  return sendMessage<MakerV2RecoveryReport>("MAKER_V2_RECOVER_SWAPS");
}

/** Refund a funded submarine swap to this wallet's own address on its lockup chain. */
export async function refundMakerV2Submarine(
  id: string,
  review?: { confirmed: true; maxFeeSatPerVb?: number },
): Promise<MakerV2RefundOutcome> {
  return sendMessage<MakerV2RefundOutcome>("MAKER_V2_REFUND_SUBMARINE", { id, ...review });
}

/** What a refund would do, for the review: builds and signs nothing. */
export async function previewMakerV2Refund(id: string): Promise<MakerV2RefundPreview> {
  return sendMessage<MakerV2RefundPreview>("MAKER_V2_REFUND_PREVIEW", { id });
}

/** Run one settle pass for a reverse swap now, instead of on the next watcher tick. */
export async function settleMakerV2SwapNow(id: string): Promise<{ state: string }> {
  return sendMessage<{ state: string }>("MAKER_V2_SETTLE_NOW", { id });
}

/**
 * Ask the maker for the status of the newest open swaps and store it, so the
 * swap list shows the maker's real status. Throttled background-side.
 */
export async function refreshMakerV2SwapStatuses(): Promise<{ checked: number; updated: number }> {
  return sendMessage<{ checked: number; updated: number }>("MAKER_V2_REFRESH_STATUSES");
}

/** The maker's own view of a swap: `{ status, events, … }`. */
export async function getMakerV2SwapStatus(id: string): Promise<Record<string, unknown>> {
  return sendMessage<Record<string, unknown>>("MAKER_V2_SWAP_STATUS", { id });
}

export function getRgbTxConfirmations(
  txid: string,
): Promise<{ confirmations: number | null; notFound?: boolean }> {
  return sendMessage<{ confirmations: number | null; notFound?: boolean }>("RGB_TX_CONFIRMATIONS", {
    txid,
  });
}

export function listRgbReceiveRequests(
  sync = false,
  recipientId?: string,
): Promise<RgbRequestsView> {
  return sendMessage<RgbRequestsView>("RGB_LIST_RECEIVE_REQUESTS", { sync, recipientId });
}
export interface RgbInstantOfferRow {
  offerId: string;
  origin: string;
  assetId: string;
  amount: string;
  priceSats: string;
  stage: "moving" | "ready" | "cancelling" | "sold" | "cancelled";
  createdAt: number;
  txid?: string;
}

export interface RgbInstantPurchaseRow {
  txid: string;
  origin: string;
  assetId: string;
  amount: string;
  priceSats: string;
  createdAt: number;
  /** Accepted, broadcast once the history of the tokens bought is deep enough. */
  waitingSafeHeight?: boolean;
}

/** The RGB-L1 wallet's instant offers (every site's) and the purchases it made. */
export function listRgbInstantOffers(): Promise<{
  offers: RgbInstantOfferRow[];
  purchases: RgbInstantPurchaseRow[];
}> {
  return sendMessage("RGB_INSTANT_OFFERS_LIST");
}

/** Cancel an instant offer: its tokens move back to the wallet (an on-chain TX). */
export function cancelRgbInstantOffer(
  origin: string,
  offerId: string,
): Promise<{ stage: "cancelling" | "cancelled"; txid?: string }> {
  return sendMessage("RGB_INSTANT_OFFER_CANCEL", { origin, offerId });
}

/** Cancel an outgoing RGB transfer still waiting for its recipient. */
export function cancelRgbSend(
  batchTransferIdx: number,
): Promise<
  | { outcome: "cancelled" }
  | { outcome: "accepted" }
  | { outcome: "not-cancellable"; status: string | null }
> {
  return sendMessage("RGB_CANCEL_SEND", { batchTransferIdx });
}
export function updateRgbReceiveRequest(
  scope: string,
  recipientId: string,
  operation: "cancel" | "archive" | "restore" | "delete",
): Promise<RgbRequestsView> {
  return sendMessage<RgbRequestsView>("RGB_UPDATE_RECEIVE_REQUEST", {
    scope,
    recipientId,
    operation,
  });
}
