/**
 * Where a stored maker-rs v2 swap ran, read off the swap itself: the network
 * it was created on and the account networks its two legs touch. The details
 * screen uses this instead of the swap screen's chosen environment, so a
 * Signet swap opened from Activity shows Signet whatever the swap screen is
 * set to.
 */

import type { MakerV2SwapSummary } from "@/lib/runtime/background-api-protocol";

import { chainSwapAssets, submarineSourceOf } from "./btc-lightning-model";
import { makerEndpointNetwork } from "./maker-routes";
import type { SwapSelectorNetwork } from "./swap-selector-options";

/** The badge a swap's network gets: the maker's test network runs on Mutinynet. */
export type MakerSwapNetworkLabel = "mainnet" | "signet";

export function makerSwapNetwork(swap: Pick<MakerV2SwapSummary, "network">): MakerSwapNetworkLabel {
  // Records from before the network was stored were all made on signet.
  return swap.network === "mainnet" ? "mainnet" : "signet";
}

/** The account networks of the swap's two legs, for the route rail. */
export function makerSwapLegNetworks(
  swap: Pick<MakerV2SwapSummary, "kind" | "pairId" | "chain" | "paymentProtocol">,
): { from: SwapSelectorNetwork; to: SwapSelectorNetwork } {
  if (swap.kind === "chain") {
    const { from, to } = chainSwapAssets(swap);
    return {
      from: from === "L-USDT" ? "Liquid" : "Bitcoin",
      to: to === "BTC" ? "Bitcoin" : "Liquid",
    };
  }
  if (swap.kind === "submarine") {
    const source = submarineSourceOf(swap);
    return {
      from: source === "USDT-RGB" ? "RGB" : swap.chain === "liquid" ? "Liquid" : "Bitcoin",
      to: "LN",
    };
  }
  const payout = swap.pairId.split("/")[1];
  return {
    from: swap.paymentProtocol
      ? makerEndpointNetwork({ account: swap.paymentProtocol, ticker: "BTC" })
      : "LN",
    to: payout === "USDT-RGB" ? "RGB" : swap.chain === "liquid" ? "Liquid" : "Bitcoin",
  };
}
