import type { RgbTransferPhase } from "@/lib/transfers/rgb-transfer-phase";
import type { NetworkType } from "kaleido-ui";

export interface BtcActivityItem {
  id: string;
  type: "send" | "receive";
  layer: "L1" | "LN" | "Spark" | "Arkade" | "Liquid";
  amountSat: number;
  status: "confirmed" | "pending" | "failed";
  timestamp?: number;
  txid: string;
  title: string;
}

export interface RgbActivityItem {
  id: string;
  type: "send" | "receive" | "issuance" | "swap";
  layer: NetworkType | "Spark" | "Arkade" | "Liquid";
  amount: string;
  status: "confirmed" | "pending" | "failed";
  timestamp?: number;
  txid: string;
  kind?: string;
  recipientId?: string;
  /** Where an unsettled RGB transfer stands. */
  phase?: RgbTransferPhase | null;
}

export type BtcActivityFilter = "all" | "onchain" | "lightning" | "spark" | "arkade" | "liquid";
export type AssetActivityFilter = "all" | "onchain" | "lightning";
