import {
  ArkadeNetworkIcon,
  AssetIcon,
  LightningNetworkIcon,
  LiquidNetworkIcon,
  OnchainNetworkIcon,
  RgbNetworkIcon,
  SparkNetworkIcon,
  cn,
} from "kaleido-ui";

import type { SwapSelectorNetwork } from "./swap-selector-options";
import { swapArtworkAccount, swapAssetLogo } from "./swap-asset-logo";
import { useWalletStore } from "@/store/wallet-store";

interface SwapAssetIconProps {
  ticker: string;
  network: SwapSelectorNetwork | null;
  size: number;
  className?: string;
  assetId?: string | null;
  assetNetwork?: string;
}

/**
 * Asset artwork with its execution network overlaid.
 *
 * Both LN and RGB-LN deliberately use the same Lightning badge. Matches the
 * neutral bg-card backing kaleido-ui's AssetSelector uses for its own
 * network mini-badge (the "You Pay"/"You Receive" pickers on the input
 * step) — both the Lightning bolt and Spark asterisk marks are
 * transparent-background glyphs, so every badge needs an opaque backing
 * regardless of which component renders it, and matching the input step's
 * neutral card color (rather than a network brand color) keeps every swap
 * screen showing the same badge for the same asset.
 */
type Badge = "lightning" | "spark" | "arkade" | "rgb" | "liquid" | "onchain";

const BADGE_LABEL: Record<Badge, string> = {
  lightning: "Lightning network",
  spark: "Spark network",
  arkade: "Arkade network",
  rgb: "RGB",
  liquid: "Liquid network",
  onchain: "Bitcoin on-chain",
};

function badgeFor(network: SwapSelectorNetwork | null): Badge | null {
  switch (network) {
    case "LN":
    case "RGB-LN":
    case "Lightning wallet":
      return "lightning";
    case "Spark":
      return "spark";
    case "Arkade":
      return "arkade";
    case "RGB":
      return "rgb";
    case "Liquid":
      return "liquid";
    case "Bitcoin":
      return "onchain";
    default:
      return null;
  }
}

export function SwapAssetIcon({
  ticker,
  network,
  size,
  className,
  assetId,
  assetNetwork,
}: SwapAssetIconProps) {
  const badge = badgeFor(network);
  const account = swapArtworkAccount(network);
  const accountNetwork = useWalletStore((state) =>
    account ? state.accounts[account].network : undefined,
  );

  return (
    <span className={cn("relative shrink-0", className)}>
      {/* CDN/raster artwork gets a purple bg-secondary wrapper with an inset
          shadow from AssetIcon; either bleeds through the resampled
          transparent perimeter of clean artwork and reads as a halo.
          tailwind-merge puts these last, so they win over both. */}
      <AssetIcon
        ticker={ticker}
        logoUri={swapAssetLogo(ticker, network, assetNetwork ?? accountNetwork, assetId)}
        size={size}
        className="bg-transparent shadow-none"
      />
      {badge && (
        <span
          data-swap-network-badge={badge}
          role="img"
          aria-label={BADGE_LABEL[badge]}
          className="absolute -bottom-1 -right-1 flex size-4 items-center justify-center overflow-hidden rounded-full bg-card ring-2 ring-card"
        >
          {badge === "lightning" ? (
            <LightningNetworkIcon className="size-2.5" alt="" />
          ) : badge === "spark" ? (
            <SparkNetworkIcon className="size-2.5" alt="" />
          ) : badge === "arkade" ? (
            <ArkadeNetworkIcon className="size-2.5" alt="" />
          ) : badge === "liquid" ? (
            <LiquidNetworkIcon className="size-2.5" alt="" />
          ) : badge === "onchain" ? (
            <OnchainNetworkIcon className="size-2.5" />
          ) : (
            <RgbNetworkIcon className="size-2.5" alt="" />
          )}
        </span>
      )}
    </span>
  );
}
