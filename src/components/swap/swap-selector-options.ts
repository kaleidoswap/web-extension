import type {
  AssetSelectorCategory,
  AssetSelectorNetworkOption,
  AssetSelectorOption,
  AssetSelectorQuickAsset,
  NetworkType,
} from "kaleido-ui";
import { ASSET_CATEGORY_LABELS, type AssetCategory } from "./swap-model";

const CATEGORY_ORDER: AssetCategory[] = ["stablecoins", "rwa", "meme"];

export type SwapSelectorNetwork =
  "LN" | "RGB-LN" | "Spark" | "Bitcoin" | "Arkade" | "RGB" | "Lightning wallet" | "Liquid";

type SwapSelectorNetworkOption = AssetSelectorNetworkOption & { iconUrl: string };

const NETWORK_OPTIONS: Record<SwapSelectorNetwork, SwapSelectorNetworkOption> = {
  LN: {
    id: "LN",
    label: "Lightning",
    iconUrl: "/icons/lightning/lightning.svg",
  },
  "RGB-LN": {
    id: "RGB-LN",
    label: "RGB Lightning",
    iconUrl: "/icons/lightning/lightning.svg",
  },
  Spark: {
    id: "Spark",
    label: "Spark",
    iconUrl: "/icons/spark/Asterisk/Spark Asterisk White.svg",
  },
  // The maker-rs v2 routes run between the wallet's own accounts, so these
  // name the account the asset sits in.
  Bitcoin: {
    id: "Bitcoin",
    label: "On-chain",
    iconUrl: "/icons/chain/onchain.svg",
  },
  Arkade: {
    id: "Arkade",
    label: "Arkade",
    iconUrl: "/icons/arkade/arkade-icon.svg",
  },
  RGB: {
    id: "RGB",
    label: "RGB",
    iconUrl: "/icons/rgb/rgb-protocol.webp",
  },
  "Lightning wallet": {
    id: "Lightning wallet",
    label: "Lightning wallet",
    iconUrl: "/icons/lightning/lightning.svg",
  },
  Liquid: {
    id: "Liquid",
    label: "Liquid",
    iconUrl: "/icons/liquid/logo-liquid.svg",
  },
};

/**
 * The picker's own network type for each swap network. The picker filters by
 * `networkId`, so this only feeds its search and badge; the external wallet
 * reads as Lightning and USDT on RGB as RGB on L1.
 */
const PICKER_NETWORK: Record<SwapSelectorNetwork, NetworkType> = {
  LN: "LN",
  "RGB-LN": "RGB-LN",
  Spark: "Spark",
  Bitcoin: "Bitcoin",
  Arkade: "Arkade",
  RGB: "RGB-L1",
  "Lightning wallet": "LN",
  Liquid: "Liquid",
};

/** Options as the kaleido-ui picker takes them. */
export function toPickerOptions(
  options: Array<Omit<AssetSelectorOption, "network"> & { network: SwapSelectorNetwork }>,
): AssetSelectorOption[] {
  return options.map((option) => ({ ...option, network: PICKER_NETWORK[option.network] }));
}

const NETWORK_ORDER: SwapSelectorNetwork[] = [
  "LN",
  "RGB-LN",
  "Spark",
  "Bitcoin",
  "RGB",
  "Arkade",
  "Liquid",
  "Lightning wallet",
];
const QUICK_ASSET_ORDER = ["BTC", "USDT", "USDC", "USDB"];
const MAX_QUICK_ASSETS = 3;

export function getSwapSelectorNetworkMetadata(network: SwapSelectorNetwork): {
  networkId: string;
  networkIconUrl: string;
  networkTag: { label: string };
} {
  const option = NETWORK_OPTIONS[network];
  return {
    networkId: option.id,
    networkIconUrl: option.iconUrl,
    networkTag: { label: option.label },
  };
}

export function getSwapSelectorNetworks(
  options: AssetSelectorOption[],
): AssetSelectorNetworkOption[] {
  const availableNetworkIds = new Set(
    options.map((option) => option.networkId).filter((id): id is string => Boolean(id)),
  );
  return NETWORK_ORDER.filter((network) => availableNetworkIds.has(network)).map(
    (network) => NETWORK_OPTIONS[network],
  );
}

/**
 * Category filter chips (Stablecoin/RWA/Meme) for the asset picker, so a wall
 * of same-network, unnamed Spark tokens still has a way to narrow by kind.
 */
export function getSwapSelectorCategories(options: AssetSelectorOption[]): AssetSelectorCategory[] {
  const availableCategories = new Set(
    options.map((option) => option.category).filter((id): id is string => Boolean(id)),
  );
  return CATEGORY_ORDER.filter((category) => availableCategories.has(category)).map((category) => ({
    id: category,
    label: ASSET_CATEGORY_LABELS[category],
  }));
}

export function getSwapSelectorQuickAssets(
  options: AssetSelectorOption[],
): AssetSelectorQuickAsset[] {
  const availableTickers = new Set(options.map((option) => option.ticker.toUpperCase()));
  return QUICK_ASSET_ORDER.filter((ticker) => availableTickers.has(ticker))
    .slice(0, MAX_QUICK_ASSETS)
    .map((ticker) => ({ ticker }));
}
