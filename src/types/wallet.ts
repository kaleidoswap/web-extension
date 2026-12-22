import type { Layer, ProtocolType } from "@/protocols/types/base";
import type { WalletAccountId } from "@/lib/wallet/accounts";
import type { RgbCollectibleView } from "@/protocols/rgb-l1/collectibles";

/** Sentinel asset ID used to represent on-chain / Lightning BTC (non-RGB) */
export const BTC_ASSET_ID = "BTC" as const;

/**
 * Network/tab type used in the Deposit and Withdraw flows. "liquid" is used
 * for detection + success labeling; deposit GENERATION reuses the "onchain"
 * flow for Liquid (one confidential address, LIQUID account routing).
 */
export type NetworkType = "onchain" | "lightning" | "spark" | "arkade" | "liquid";

export interface WalletState {
  balance: number;
  address: string;
  connected: boolean;
  loading: boolean;
  network: string;
  payments: Payment[];
  balanceVisible: boolean;
}

export interface Payment {
  payment_hash: string;
  amt_msat: number;
  created_at: number;
  inbound: boolean;
  status: string;
  settled: boolean;
  creation_date?: number;
  settle_date?: number;
  memo?: string;
  preimage?: string;
}

export interface WalletAsset {
  asset_id: string;
  ticker: string;
  name: string;
  protocol: ProtocolType;
  layer: Layer;
  balance: {
    settled: number; // Confirmed
    future: number; // Pending
    spendable: number; // Immediately spendable
    offchain_outbound: number; // Locked in outbound channels
    offchain_inbound: number; // Inbound channel capacity
  };
  precision: number;
}

export type RGB20Asset = WalletAsset;

export type AssetFamily = "BTC" | "RGB" | "SPARK" | "ARKADE" | "BARK" | "LIQUID";

export interface UnifiedAssetView {
  /** Account network identity captured when these balances were fetched. */
  accountNetwork?: string;
  accountNetworkChangedAt?: number | null;
  key: string;
  asset_id: string;
  ticker: string;
  name: string;
  icon?: string;
  protocol: ProtocolType;
  layer: Layer;
  precision: number;
  accountId: WalletAccountId;
  assetFamily: AssetFamily;
  isNativeBtc: boolean;
  balance: {
    total: number;
    available: number;
    pending: number;
    locked: number;
    settled: number;
    future: number;
    spendable: number;
    offchain_outbound: number;
    offchain_inbound: number;
  };
  capabilities: {
    canSend: boolean;
    canReceive: boolean;
    canSwap: boolean;
    supportsLightning: boolean;
    supportsOnchain: boolean;
  };
  /** Set for an RGB UDA/CFA (collectible) asset. */
  collectible?: RgbCollectibleView;
}

export interface SendFormData {
  invoice: string;
  amount: number;
}
