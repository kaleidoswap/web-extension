/**
 * Shared shapes for the swap progress screens (maker swaps and the Arkade
 * Intents leg): a route of coins, an event log and visible identifiers.
 */

import type { SwapSelectorNetwork } from "../swap-selector-options";

export type LegState = "done" | "live" | "pending";

export interface RouteNode {
  readonly ticker: string;
  readonly network: SwapSelectorNetwork | null;
  readonly assetId?: string | null;
  readonly assetNetwork?: string;
  readonly label: string;
  /** An amount or a state under the label, e.g. "60,600 sat" or "paid". */
  readonly sub?: string;
}

/** An asset where it sits: the coin and the network badge over it. */
export interface AssetMark {
  readonly ticker: string;
  readonly network: SwapSelectorNetwork | null;
  readonly assetId?: string | null;
  readonly assetNetwork?: string;
}

export interface ProgressEvent {
  readonly id: string;
  readonly title: string;
  readonly detail?: string;
  readonly txid?: string;
  /** Explorer link for `txid`, when the chain has one. */
  readonly href?: string;
  /** Unix milliseconds. */
  readonly at?: number;
  readonly state: LegState;
  /** The asset this step moves, shown next to its title. */
  readonly asset?: AssetMark;
}

export interface IdRow {
  readonly label: string;
  readonly value: string;
  /** Shown instead of `value` (shortened); the copy always takes `value`. */
  readonly display?: string;
  /** Explorer link, for a transaction. */
  readonly href?: string;
}

/** A transaction's page on the explorer of the chain it is on, if any. */
export function explorerTxUrl(
  chain: "bitcoin" | "liquid" | "arkade",
  network: "mainnet" | "signet" | undefined,
  txid: string | undefined,
): string | undefined {
  if (!txid || chain !== "bitcoin") return undefined;
  return network === "mainnet"
    ? `https://mempool.space/tx/${txid}`
    : `https://mutinynet.com/tx/${txid}`;
}

export function shortHash(value: string, head = 8, tail = 8): string {
  return value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;
}

export function clockTime(at: number | undefined): string | undefined {
  if (!at) return undefined;
  return new Date(at).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
}
