import type { RgbFailureReason } from "@/lib/transfers/rgb-failure-reason";
import type { RgbTransferPhase } from "@/lib/transfers/rgb-transfer-phase";
import type { NetworkType } from "kaleido-ui";

export type ActivityTab = "all" | "received" | "sent" | "swaps";
export type StatusFilter = "all" | "pending" | "confirmed" | "failed";
export type ActivityNetworkFilter =
  "all" | "onchain" | "lightning" | "rgb" | "spark" | "arkade" | "liquid";

export type ActivityItemType =
  | "send"
  | "receive"
  | "swap"
  | "channel_open"
  | "channel_close"
  | "issuance"
  | "ark_vtxo"
  | "ark_boarding"
  | "nostr_zap"
  /** An instant offer listed for sale: no funds moved yet. */
  | "offer";

export interface ActivityItem {
  id: string;
  type: ActivityItemType;
  source: "payment" | "onchain" | "transfer";
  asset: string;
  assetName?: string;
  assetTicker: string;
  assetPrecision: number;
  amount: string;
  /** Raw satoshi amount for BTC items — used to reformat when unit changes. */
  rawSats?: number | bigint;
  /** For RGB Lightning payments: the BTC/sats leg shown in expanded details */
  btcAmountMsat?: number;
  status: string;
  timestamp?: number;
  txid: string;
  /** Output index — set for Arkade VTXOs so the carrier outpoint (txid:vout)
   * can be shown in the carrier-value explainer. */
  vout?: number;
  layer: NetworkType;
  fee?: number;
  /**
   * The on-chain fee of a transaction a row folds in, shown apart from `fee`:
   * a maker swap row's lockup send, whose `fee` is the swap's own.
   */
  networkFee?: number;
  /** Names a wallet-internal transaction the type alone would mislabel. */
  label?: string;
  /** Where an unsettled RGB transfer stands. */
  phase?: RgbTransferPhase | null;
  /** When an RGB receive request stops being payable, in unix seconds. */
  expiresAt?: number;
  /** Why a failed RGB transfer failed, as far as the wallet can tell. */
  failureReason?: RgbFailureReason | null;
  /**
   * Explicit flow direction. Set it when `type` alone can't say — a `swap` is
   * outbound for a withdrawal but inbound for a cross-chain deposit, and
   * defaulting the whole type to outbound labelled incoming bridges "Sent".
   */
  direction?: "inbound" | "outbound";
  /** What was given up, e.g. "10 USDC on Polygon" — shown under the amount. */
  from?: string;
  /** What was received, e.g. "15,304 sats on Spark". */
  to?: string;
  paymentHash?: string;
  /** Proof of payment for a settled outgoing Lightning payment. */
  preimage?: string;
  recipientId?: string;
  kind?: string;
  /** RGB transfers: rgb-lib's batch index, what a cancel acts on. */
  batchTransferIdx?: number;
  origin?: string;
  clientPubkey?: string;
  relay?: string;
  invoicePreview?: string;
  zapRequestId?: string;
  zapReceiptStatus?: "pending" | "verified" | "missing";
  /** NWC payment rows: the Spark transfer that carried the payment. */
  sparkTransferId?: string;
}
