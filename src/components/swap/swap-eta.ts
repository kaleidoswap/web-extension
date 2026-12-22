/**
 * How long a maker-rs v2 swap takes, in minutes, from the confirmations each
 * on-chain leg actually waits for and the chain's block interval.
 *
 * Two waits make up a swap: the maker waiting for this wallet's lockup
 * (submarine and chain swaps), and this wallet waiting for the maker's lockup
 * before it claims (reverse and chain swaps, and submarines whose payout is
 * the maker's own on-chain reverse). Lightning, Spark and Arkade legs settle
 * in seconds.
 */

import type { MakerV2SwapSummary } from "@/lib/runtime/background-api-protocol";

import { chainSwapAssets } from "./btc-lightning-model";
import type { MakerAccount, MakerRoute } from "./maker-routes";

export type EtaChain = "bitcoin" | "liquid";

/** Confirmations the maker waits for on a deposit (maker-rs `swap.confirmation_target`). */
export const MAKER_DEPOSIT_CONFIRMATIONS = 2;
/** Confirmations this wallet waits for before claiming (maker-v2-settle.ts). */
export const CLAIM_CONFIRMATIONS: Record<EtaChain, number> = { bitcoin: 3, liquid: 2 };
/** The claim itself confirming: the swap completes then. */
const CLAIM_TX_BLOCKS = 1;

/** One on-chain wait: `blocks` confirmations on `chain`. */
export interface EtaLeg {
  readonly chain: EtaChain;
  readonly blocks: number;
}

/**
 * Minutes per block. Mutinynet mines every 30 s; the maker's `signet` swaps
 * run on it. Liquid blocks are one minute everywhere.
 */
export function blockMinutes(chain: EtaChain, network: string | null | undefined): number {
  if (chain === "liquid") return 1;
  return network === "mutinynet" || network === "signet" ? 0.5 : 10;
}

function accountChain(account: MakerAccount): EtaChain | null {
  return account === "RGB_L1" ? "bitcoin" : account === "LIQUID" ? "liquid" : null;
}

/** The on-chain waits of a route before the swap is in the user's wallet. */
export function routeEtaLegs(route: MakerRoute): EtaLeg[] {
  if (route.kind === "intents") return [];
  const legs: EtaLeg[] = [];
  const source = accountChain(route.from.account);
  if ((route.kind === "submarine" || route.kind === "chain") && source) {
    legs.push({ chain: source, blocks: MAKER_DEPOSIT_CONFIRMATIONS });
  }
  const payout = accountChain(route.to.account);
  if (payout) {
    legs.push({ chain: payout, blocks: CLAIM_CONFIRMATIONS[payout] + CLAIM_TX_BLOCKS });
  }
  return legs;
}

/** Whole minutes for `legs`, at least one. */
export function etaMinutes(legs: readonly EtaLeg[], network: string | null | undefined): number {
  const minutes = legs.reduce((sum, leg) => sum + leg.blocks * blockMinutes(leg.chain, network), 0);
  return Math.max(1, Math.ceil(minutes));
}

/** The route's expected duration in minutes on `network`. */
export function routeEtaMinutes(route: MakerRoute, network: string | null | undefined): number {
  return etaMinutes(routeEtaLegs(route), network);
}

/**
 * Minutes left for a stored swap that is still pending, from what the chain
 * has shown so far. Null once nothing on chain is left to wait for.
 */
export function swapEtaMinutesLeft(
  swap: MakerV2SwapSummary & { destinationAccount?: string },
  steps: readonly { id: string; status?: string }[],
): number | null {
  const done = (id: string) => steps.find((step) => step.id === id)?.status === "done";
  const legs: EtaLeg[] = [];
  const payoutLeft = (chain: EtaChain) => {
    if (swap.claimConfirmed) return;
    if (swap.claimed) {
      legs.push({ chain, blocks: CLAIM_TX_BLOCKS });
      return;
    }
    const needed = swap.lockupConfirmationsNeeded ?? CLAIM_CONFIRMATIONS[chain];
    const blocks = Math.max(0, needed - (swap.lockupConfirmations ?? 0));
    legs.push({ chain, blocks: blocks + CLAIM_TX_BLOCKS });
  };

  if (swap.kind === "chain") {
    const { from, to } = chainSwapAssets(swap);
    if (!done("server") && !swap.lockupTxid) {
      legs.push({
        chain: from === "BTC" ? "bitcoin" : "liquid",
        blocks: MAKER_DEPOSIT_CONFIRMATIONS,
      });
    }
    payoutLeft(to === "BTC" ? "bitcoin" : "liquid");
  } else if (swap.kind === "reverse") {
    payoutLeft(swap.chain);
  } else {
    if (!done("confirm")) legs.push({ chain: swap.chain, blocks: MAKER_DEPOSIT_CONFIRMATIONS });
    // A payout to on-chain BTC is the maker's reverse, claimed like one.
    if (swap.destinationAccount === "RGB_L1" && !done("pay")) {
      legs.push({ chain: "bitcoin", blocks: CLAIM_CONFIRMATIONS.bitcoin + CLAIM_TX_BLOCKS });
    }
  }
  return legs.length === 0 ? null : etaMinutes(legs, swap.network);
}
