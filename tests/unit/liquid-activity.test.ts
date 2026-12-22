/**
 * Liquid rows in Activity: an unconfirmed transaction the adapter has no
 * timestamp for is undated, not dated 1970, and undated items sort with the
 * newest rather than after everything that ever happened.
 */
import { describe, expect, it } from "vitest";

import type { ActivityItem } from "@/components/activity/types";
import {
  mapLiquidHistoryActivityItem,
  sortActivityNewestFirst,
} from "@/components/activity/use-activity-data";
import type { UnifiedTransaction } from "@/protocols/types/base";

function liquidTx(over: Partial<UnifiedTransaction> = {}): UnifiedTransaction {
  return {
    id: "aa".repeat(32),
    type: "send",
    status: "pending",
    timestamp: 0,
    amount: 5_000,
    amountDisplay: "",
    asset: {
      id: "6f0279e9ed041c3d710a9f57d0c02928416460c4b722ae3457a11eec381c526d",
      ticker: "L-BTC",
      name: "Liquid Bitcoin",
      precision: 8,
    } as never,
    ...over,
  } as UnifiedTransaction;
}

const item = (id: string, timestamp: number | undefined): ActivityItem =>
  ({ id, timestamp, type: "send", source: "payment" }) as ActivityItem;

describe("mapLiquidHistoryActivityItem", () => {
  it("leaves a pending transaction undated instead of dating it 1970", () => {
    expect(mapLiquidHistoryActivityItem(liquidTx())).toMatchObject({
      id: `liquid-${"aa".repeat(32)}`,
      type: "send",
      status: "pending",
      timestamp: undefined,
      assetTicker: "sats",
      rawSats: 5_000,
      layer: "Liquid",
    });
  });

  it("keeps a confirmed transaction's block time", () => {
    expect(
      mapLiquidHistoryActivityItem(liquidTx({ status: "confirmed", timestamp: 1_700_000_000_000 })),
    ).toMatchObject({ timestamp: 1_700_000_000_000 });
  });

  it("shows a Liquid asset named L-BTC under its own id, not as L-BTC", () => {
    const spoofId = "cd".repeat(32);
    expect(
      mapLiquidHistoryActivityItem(
        liquidTx({
          amount: 7,
          asset: { id: spoofId, ticker: "L-BTC", name: "Fake", precision: 0 } as never,
        }),
      ),
    ).toMatchObject({ asset: spoofId, assetTicker: "L-BTC", rawSats: undefined });
  });

  it("drops rows that are neither a send nor a receive", () => {
    expect(mapLiquidHistoryActivityItem(liquidTx({ type: "swap" }))).toBeNull();
  });
});

describe("sortActivityNewestFirst", () => {
  it("puts undated items first, then dated ones newest first", () => {
    const sorted = sortActivityNewestFirst([
      item("old", 1_000),
      item("pending", undefined),
      item("new", 3_000),
      item("mid", 2_000),
    ]);
    expect(sorted.map((i) => i.id)).toEqual(["pending", "new", "mid", "old"]);
  });
});
