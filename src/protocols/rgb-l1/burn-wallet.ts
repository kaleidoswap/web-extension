import type { RgbPsbtSummary } from "@kaleidoswap/wallet-engine";

/** Engine burn parameters: amount as a canonical u64 string, burn reason as 64 hex. */
export interface RgbBurnRequest {
  assetId: string;
  amount: string;
  burnReason: string;
  feeRate: number;
  minConfirmations: number;
}

/** RGB-L1 wallets whose engine burns BFA assets (wallet-engine IRgbBurnOperations). */
export interface RgbBurnWallet {
  supportsBurns?(): Promise<boolean>;
  previewBurnRgbAsset?(params: RgbBurnRequest): Promise<RgbPsbtSummary>;
  burnRgbAsset?(params: RgbBurnRequest): Promise<{ txid: string; batchTransferIdx?: number }>;
  getRgbBurnConsignment?(params: { assetId: string; txid: string }): Promise<Uint8Array | null>;
}
