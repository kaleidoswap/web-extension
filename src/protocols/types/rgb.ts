/**
 * RGB Protocol Specific Types
 */

import { BaseProtocolConfig } from "../base/IProtocolAdapter";

/**
 * How the RGB Lightning Node (RLN) is reached.
 *  - "http": direct HTTP RPC to `nodeUrl` (optional Biscuit/JWT auth).
 *  - "nwc":  Nostr Wallet Connect — the node is reached over a relay using a
 *            `nostr+walletconnect://` connection string (`nwcUri`). The maker
 *            stays a separate optional HTTP concern regardless of transport.
 */
export type RgbTransport = "http" | "nwc";

/**
 * RGB Protocol Configuration
 */
export interface RgbConfig extends BaseProtocolConfig {
  protocol: "RGB_LN";
  makerUrl: string; // Kaleidoswap maker URL; empty string means node-only RLN
  /**
   * Master mnemonic. Required by the WDK RLN adapter (RlnWdkAdapter), which
   * derives the wallet's signing seed locally on-device — the remote node only
   * needs its URL. Never transmitted to the node, never logged. Optional here so
   * legacy/non-WDK call sites still type-check.
   */
  mnemonic?: string;
  /** Node transport. Defaults to "http" when omitted. */
  transport?: RgbTransport;
  nodeUrl?: string; // RGB Lightning node URL (required for transport "http")
  jwt?: string; // JWT token for node authentication (optional)
  apiKey?: string; // Legacy adapter API key field; may contain an old node token
  makerUrlExplicit?: boolean; // Whether the user configured the maker URL
  /**
   * `nostr+walletconnect://` connection string. Required for transport "nwc".
   * Sensitive (carries the client secret) — encrypted at rest, never logged.
   */
  nwcUri?: string;
  /**
   * Opt-in for the engine's fund-moving RLN escape-hatch operations
   * (wallet-engine >= 1.0.0-beta.61). See `RLN_PRIVILEGED_OPS` upstream.
   *
   * SECURITY: the engine gates these because `operation` may be
   * attacker-influenced in some hosts (deep links, chat/MCP tool args). That
   * does not apply here — the extension needs exactly one of them,
   * `atomicTaker`, to whitelist the HTLC in its own swap flow, and it passes
   * that name as a fixed literal from a background route that is NOT in
   * `VALID_WEBAPP_REQUEST_TYPES`, so no website can reach it. Set via
   * `withRlnPrivilegedOps()` so the rationale lives in one place.
   */
  allowPrivilegedOps?: boolean;
}

/**
 * RGB Asset Metadata
 */
export interface RgbAssetMetadata {
  assetId: string;
  contractId?: string;
  schema: "Nia" | "Cfa" | string;
  issuedSupply: number;
  timestamp: number;
  addedAt: number;
  details?: string;
}

/**
 * RGB Channel Information
 */
export interface RgbChannel {
  channelId: string;
  peerPubkey: string;
  capacitySat: number;
  localBalanceSat: number;
  remoteBalanceSat: number;
  isActive: boolean;
  isUsable: boolean;
  assetId?: string;
  assetLocalAmount?: number;
  assetRemoteAmount?: number;
}

/**
 * RGB Invoice (Blinded UTXO)
 */
export interface RgbInvoice {
  invoice: string;
  recipientId: string;
  assetId: string;
  expiresAt: number;
}

/**
 * RGB Transfer Information
 */
export interface RgbTransfer {
  txid?: string;
  recipientId: string;
  assetId: string;
  amount: number;
  status: "pending" | "confirmed" | "failed";
  timestamp: number;
}

/**
 * Kaleidoswap Quote (RGB-specific fields)
 */
export interface KaleidoswapQuote {
  rfqId: string;
  fromAsset: string;
  fromAmount: number;
  toAsset: string;
  toAmount: number;
  price: number;
  fee: {
    baseFee: number;
    variableFee: number;
    feeRate: number;
    finalFee: number;
    feeAsset: string;
    feeAssetPrecision: number;
  };
  timestamp: number;
  expiresAt: number;
}

/**
 * RGB Node Information
 */
export interface RgbNodeInfo {
  pubkey: string;
  alias?: string;
  network: string;
  blockHeight: number;
  syncStatus?: {
    synced: boolean;
    progress: number;
  };
  version?: string;
}

/**
 * Trading Pair (Kaleidoswap)
 */
export interface TradingPair {
  id?: string;
  baseAsset: string;
  baseAssetId: string;
  basePrecision: number;
  quoteAsset: string;
  quoteAssetId: string;
  quotePrecision: number;
  isActive: boolean;
  minBaseOrderSize: number;
  maxBaseOrderSize: number;
  minQuoteOrderSize: number;
  maxQuoteOrderSize: number;
}
