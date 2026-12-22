import {
  MAKER_LIQUID_TESTNET_USDT_ASSET_ID,
  MAKER_RGB_USDT_CONTRACT_ID,
  trustedAssetLogo,
  usdtRgbContractId,
} from "@/lib/assets/known-assets";
import type { WalletAccountId } from "@/lib/wallet/accounts";
import type { SwapSelectorNetwork } from "./swap-selector-options";

export function swapArtworkAccount(
  network: SwapSelectorNetwork | null,
): WalletAccountId | undefined {
  switch (network) {
    case "Spark":
      return "SPARK";
    case "Arkade":
      return "ARKADE";
    case "Liquid":
      return "LIQUID";
    case "RGB":
      return "RGB_L1";
    case "RGB-LN":
      return "RGB";
    default:
      return undefined;
  }
}

export function swapAssetLogo(
  ticker: string,
  network: SwapSelectorNetwork | null,
  assetNetwork: string | undefined,
  assetId?: string | null,
): string {
  // Native legs in older summaries carry only the wallet's BTC label.
  const id =
    (assetId === undefined && ticker.toUpperCase() === "BTC") || assetId?.toUpperCase() === "BTC"
      ? "BTC"
      : assetId;
  return trustedAssetLogo(swapArtworkAccount(network), assetNetwork, id);
}

type MakerAsset = "BTC" | "L-BTC" | "USDT-RGB" | "L-USDT";

export function makerAssetArtwork(
  asset: MakerAsset,
  environment?: string,
  recordedId?: string,
): { assetId: string | null; assetNetwork?: string } {
  switch (asset) {
    case "USDT-RGB": {
      const assetNetwork = environment === "signet" ? "mutinynet" : environment;
      const fallback =
        assetNetwork === "mutinynet"
          ? MAKER_RGB_USDT_CONTRACT_ID
          : assetNetwork
            ? usdtRgbContractId(assetNetwork)
            : null;
      return { assetId: recordedId ?? fallback, assetNetwork };
    }
    case "L-USDT": {
      const assetNetwork = environment === "signet" ? "testnet" : environment;
      return {
        assetId:
          recordedId ?? (assetNetwork === "testnet" ? MAKER_LIQUID_TESTNET_USDT_ASSET_ID : null),
        assetNetwork,
      };
    }
    case "L-BTC":
      return { assetId: null };
    default:
      return { assetId: "BTC" };
  }
}
