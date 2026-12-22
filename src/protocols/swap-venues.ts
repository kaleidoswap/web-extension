/**
 * Static swap venue capability map.
 *
 * Swap availability is provider-routed, not a native protocol-adapter
 * capability: Flashnet Orchestra quotes BTC and USDB on Spark, while Kaleido can route through
 * multiple execution contexts. Keep this separate from protocol capabilities so
 * "can the adapter do X?" and "is there a swap venue for this asset/account?"
 * do not drift into the same contract.
 */

import type { ProtocolType } from "./types/base";

export type SwapVenueId = "kaleidoswap" | "flashnet";
export type SwapExecutionContext = ProtocolType | "RLN";

export interface SwapVenueCapability {
  readonly id: SwapVenueId;
  readonly label: string;
  readonly executionContexts: readonly SwapExecutionContext[];
  readonly assetProtocols: readonly ProtocolType[];
}

export const SWAP_VENUE_CAPABILITIES: readonly SwapVenueCapability[] = [
  {
    id: "kaleidoswap",
    label: "KaleidoSwap",
    executionContexts: ["RGB_L1", "RGB_LN", "LIQUID", "ARKADE", "RLN"],
    assetProtocols: ["BTC", "RGB_L1", "RGB_LN", "LIQUID", "ARKADE"],
  },
  {
    id: "flashnet",
    label: "Flashnet",
    executionContexts: ["SPARK"],
    assetProtocols: ["BTC", "SPARK"],
  },
];

export function getSwapVenuesForAssetProtocol(
  protocol: ProtocolType,
): readonly SwapVenueCapability[] {
  return SWAP_VENUE_CAPABILITIES.filter((venue) => venue.assetProtocols.includes(protocol));
}

export function hasSwapVenueForAssetProtocol(protocol: ProtocolType | null | undefined): boolean {
  return !!protocol && getSwapVenuesForAssetProtocol(protocol).length > 0;
}
