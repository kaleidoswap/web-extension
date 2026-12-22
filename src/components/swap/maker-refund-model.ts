/**
 * Where a maker swap's refund stands, for the details screen, Activity and
 * the home banner. Read off the stored swap summary alone.
 */

import type { TFunction } from "i18next";

import type {
  MakerV2RefundDestinationAccount,
  MakerV2SwapSummary,
} from "@/lib/runtime/background-api-protocol";

export type MakerRefundState =
  | { readonly kind: "none" }
  /** Refundable now (the review may still find the timelock not reached). */
  | { readonly kind: "available" }
  /** The maker refused to co-sign; the refund leaf is valid from this block. */
  | { readonly kind: "available-from-block"; readonly block: number }
  | { readonly kind: "refunding"; readonly txid: string }
  | { readonly kind: "refunded"; readonly txid?: string };

export function makerRefundState(swap: MakerV2SwapSummary): MakerRefundState {
  if (swap.kind === "reverse") return { kind: "none" };
  if (swap.refunded) return { kind: "refunded", txid: swap.refundTxid };
  if (swap.refundTxid) return { kind: "refunding", txid: swap.refundTxid };
  if (!swap.refundable) return { kind: "none" };
  if (swap.refundableAtHeight !== undefined) {
    return { kind: "available-from-block", block: swap.refundableAtHeight };
  }
  return { kind: "available" };
}

/** Swaps the user should act on: a refund is there to take. */
export function makerSwapsToRefund(swaps: readonly MakerV2SwapSummary[]): MakerV2SwapSummary[] {
  return swaps.filter((swap) => {
    const state = makerRefundState(swap).kind;
    return state === "available" || state === "available-from-block";
  });
}

/** Rough minutes for `blocks` blocks: ten minutes on mainnet, Mutinynet's 30 s on signet. */
export function approxMinutesForBlocks(blocks: number, network: "mainnet" | "signet"): number {
  const perBlock = network === "mainnet" ? 10 : 0.5;
  return Math.max(1, Math.ceil(blocks * perBlock));
}

/** Display names for a Bitcoin network as the wallet's settings show them. */
function bitcoinNetworkLabel(network: string): string {
  switch (network) {
    case "mainnet":
    case "bitcoin":
      return "Mainnet";
    case "mutinynet":
      return "Mutinynet";
    case "signet":
      return "Signet";
    case "testnet":
      return "Testnet";
    case "regtest":
      return "Regtest";
    default:
      return network || "?";
  }
}

/** Display name of a Bitcoin refund chain. */
export function bitcoinChainLabel(chain: MakerV2RefundDestinationAccount["chain"]): string {
  return chain === "mainnet" ? "Mainnet" : "Mutinynet";
}

/**
 * What the review says about the refund's account when it is not online:
 * the refund still pays this wallet's own address, and this is how to see
 * the coins. Null while the account is online.
 */
export function refundDestinationNote(
  account: MakerV2RefundDestinationAccount,
  t: TFunction,
): string | null {
  const network = bitcoinChainLabel(account.chain);
  switch (account.state) {
    case "online":
      return null;
    case "off":
      return t("makerSwap.refundNoteOff", { network });
    case "rln":
      return t("makerSwap.refundNoteRln", { network });
    case "network":
      return t("makerSwap.refundNoteNetwork", {
        network,
        accountNetwork: bitcoinNetworkLabel(account.accountNetwork ?? ""),
      });
    case "not-connected":
      return t("makerSwap.refundNoteOffline", { network });
  }
}
