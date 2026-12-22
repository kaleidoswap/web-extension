/**
 * A maker swap in Activity, chain swaps included. One row per swap
 * with the network fee apart from the amount, the swap section's split into
 * open and recent swaps, the maker's refund statuses, and the network a
 * swap's details open on.
 */

import { describe, expect, it } from "vitest";

import {
  canonicalSwapStatus,
  makerSwapNeedsAttention,
  selectMakerSwapsForActivity,
  swapPhase,
} from "@/components/swap/btc-lightning-model";
import { makerSwapLegNetworks, makerSwapNetwork } from "@/components/swap/maker-swap-networks";
import {
  buildMakerSwapActivity,
  removeMakerSwapCoveredLegs,
} from "@/components/activity/maker-swaps-activity";
import type { ActivityItem } from "@/components/activity/types";
import { canonicalWireStatus, isChainActive, type MakerV2SwapRecord } from "@/background/maker-v2";
import type { MakerV2SwapSummary } from "@/lib/runtime/background-api-protocol";

const LOCKUP = "2b".repeat(32);

function chain(over: Partial<MakerV2SwapSummary> = {}): MakerV2SwapSummary {
  return {
    id: "01AAAAAAAAAAAAAAAAAAAAAAAA",
    kind: "chain",
    pairId: "BTC/L-USDT",
    chain: "bitcoin",
    network: "signet",
    expectedAmount: 50_000,
    invoiceAmount: 50_000,
    receiveAmount: 30_000_000,
    funded: true,
    fundedTxid: LOCKUP,
    claimed: false,
    claimConfirmed: false,
    lockupLost: false,
    createdAt: 2,
    refundable: false,
    timedOut: false,
    refunded: false,
    status: "transaction.server.confirmed",
    ...over,
  } as MakerV2SwapSummary;
}

describe("maker refund statuses", () => {
  it("reads maker-rs's refunded.* sub-statuses as transaction.refunded", () => {
    for (const fn of [canonicalSwapStatus, canonicalWireStatus]) {
      expect(fn("transaction.refunded.confirmed")).toBe("transaction.refunded");
      expect(fn("transaction.refunded.mempool")).toBe("transaction.refunded");
      expect(fn("transaction.refunded")).toBe("transaction.refunded");
      expect(fn("transaction.claimed")).toBe("transaction.claimed");
      expect(fn(undefined)).toBe("");
    }
  });

  it("shows a chain swap the maker reports refunded as failed, not in progress", () => {
    expect(swapPhase(chain({ status: "transaction.refunded.confirmed" }))).toBe("failed");
    expect(swapPhase(chain())).toBe("pending");
  });

  it("keeps a maker-refunded chain swap watched until its own lockup is refunded", () => {
    const record = {
      kind: "chain",
      pairId: "BTC/L-USDT",
      fundedTxid: LOCKUP,
      status: "transaction.refunded.confirmed",
    } as unknown as MakerV2SwapRecord;
    expect(isChainActive(record)).toBe(true);
    expect(isChainActive({ ...record, refundConfirmedAt: 1 } as MakerV2SwapRecord)).toBe(false);
  });
});

describe("Activity's maker swap section", () => {
  it("lists chain swaps: open ones up front, finished ones as recent", () => {
    const swaps = [
      chain({ id: "running" }),
      chain({ id: "refundable", status: "swap.expired", refundable: true }),
      chain({ id: "refunding", refundTxid: "aa".repeat(32) }),
      chain({ id: "done", claimed: true, claimConfirmed: true }),
      chain({ id: "refunded", refunded: true, refundTxid: "bb".repeat(32) }),
      chain({ id: "never-funded", funded: false, fundedTxid: undefined }),
    ];
    const { attention, recent } = selectMakerSwapsForActivity(swaps);
    expect(attention.map((s) => s.id)).toEqual(["running", "refundable", "refunding"]);
    expect(recent.map((s) => s.id)).toEqual(["done", "refunded"]);
  });

  it("keeps at most ten recent swaps", () => {
    const done = Array.from({ length: 14 }, (_, i) =>
      chain({ id: `d${i}`, claimed: true, claimConfirmed: true }),
    );
    expect(selectMakerSwapsForActivity(done).recent).toHaveLength(10);
  });

  it("needs attention while refundable or refunding, never once refunded", () => {
    expect(makerSwapNeedsAttention(chain({ refundable: true }))).toBe(true);
    expect(makerSwapNeedsAttention(chain({ refundTxid: "cc".repeat(32) }))).toBe(true);
    expect(makerSwapNeedsAttention(chain({ refunded: true, refundable: true }))).toBe(false);
  });
});

describe("one Activity row per swap", () => {
  it("folds the lockup send whatever its txid case, and keeps its fee as the network fee", () => {
    const swap = chain();
    const rows = buildMakerSwapActivity([swap]);
    expect(rows).toHaveLength(1);
    const items: ActivityItem[] = [
      {
        id: "btc-send",
        type: "send",
        txid: LOCKUP.toUpperCase(),
        fee: 211,
      } as unknown as ActivityItem,
      { id: "other", type: "send", txid: "dd".repeat(32), fee: 99 } as unknown as ActivityItem,
      ...rows,
    ];
    removeMakerSwapCoveredLegs(items, [swap]);
    expect(items.map((item) => item.id)).toEqual(["other", `maker-v2-${swap.id}`]);
    expect(items[1].networkFee).toBe(211);
  });
});

describe("the network a swap's details open on", () => {
  it("is the network the swap was made on, not the one chosen in Settings", () => {
    expect(makerSwapNetwork(chain())).toBe("signet");
    expect(makerSwapNetwork(chain({ network: "mainnet" } as Partial<MakerV2SwapSummary>))).toBe(
      "mainnet",
    );
    const legs = makerSwapLegNetworks(chain());
    expect(legs.from).toBeTruthy();
    expect(legs.to).toBeTruthy();
    expect(legs.from).not.toEqual(legs.to);
  });
});
