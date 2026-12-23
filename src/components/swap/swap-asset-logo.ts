import {
  LIQUID_MAINNET_USDT_ASSET_ID,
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
    // The wallet pins L-USDT itself, so the artwork never depends on a recorded id.
    case "L-USDT":
      return environment === "mainnet"
        ? { assetId: LIQUID_MAINNET_USDT_ASSET_ID, assetNetwork: "mainnet" }
        : { assetId: MAKER_LIQUID_TESTNET_USDT_ASSET_ID, assetNetwork: "testnet" };
    // L-BTC included: bitcoin artwork, and the network badge says Liquid.
    default:
      return { assetId: "BTC" };
  }
}
