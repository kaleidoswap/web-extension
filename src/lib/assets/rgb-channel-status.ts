import { isRgbAssetView } from "@/lib/assets/utils";
import type { UnifiedAssetView } from "@/types/wallet";

export interface RgbStatusChannel {
  asset_id?: string | null;
  ready?: boolean;
}

export type RgbAssetChannelStatusKind = "ready" | "pending" | "missing" | "none";

export interface RgbAssetChannelStatus {
  assetId: string;
  hasChannels: boolean;
  hasReadyChannels: boolean;
  readyChannelCount: number;
  totalChannelCount: number;
  allUnconfirmed: boolean;
  kind: RgbAssetChannelStatusKind;
}

export type RgbAssetListStatus = "pending" | null;

export function getRgbAssetChannelStatus(
  channels: RgbStatusChannel[],
  assetId: string | null | undefined,
): RgbAssetChannelStatus {
  if (!assetId) {
    return {
      assetId: "",
      hasChannels: false,
      hasReadyChannels: false,
      readyChannelCount: 0,
      totalChannelCount: 0,
      allUnconfirmed: false,
      kind: "none",
    };
  }

  const assetChannels = channels.filter((channel) => channel.asset_id === assetId);
  const readyChannels = assetChannels.filter((channel) => channel.ready === true);
  const hasChannels = assetChannels.length > 0;
  const hasReadyChannels = readyChannels.length > 0;
  const allUnconfirmed = hasChannels && !hasReadyChannels;

  return {
    assetId,
    hasChannels,
    hasReadyChannels,
    readyChannelCount: readyChannels.length,
    totalChannelCount: assetChannels.length,
    allUnconfirmed,
    kind: hasReadyChannels ? "ready" : allUnconfirmed ? "pending" : "missing",
  };
}

export function getRgbAssetListStatus(
  asset: UnifiedAssetView,
  channels: RgbStatusChannel[],
): RgbAssetListStatus {
  if (!isRgbAssetView(asset)) return null;
  return getRgbAssetChannelStatus(channels, asset.asset_id).kind === "pending" ? "pending" : null;
}
