import { describe, expect, it } from "vitest";

import { removeFlashnetCoveredLegs } from "@/components/activity/flashnet-swap-activity";
import { getFlashnetUsdbTokenAddress } from "@/protocols/types/flashnet";
import type { ActivityItem } from "@/components/activity/types";

const USDB_ADDRESS = getFlashnetUsdbTokenAddress("mainnet");

describe("removeFlashnetCoveredLegs", () => {
  it("drops the send/receive rows that an Orchestra order's legs also produced", () => {
    const items: ActivityItem[] = [
      {
        id: "spark-in-transfer-1",
        type: "send",
        source: "payment",
        asset: "BTC",
        assetTicker: "sats",
        assetPrecision: 0,
        amount: "0.00003432 BTC",
        status: "confirmed",
        txid: "in-transfer-1",
        layer: "Spark",
      },
      {
        id: "spark-out-transfer-1",
        type: "receive",
        source: "payment",
        asset: USDB_ADDRESS,
        assetTicker: "USDB",
        assetPrecision: 6,
        amount: "2.182693",
        status: "confirmed",
        txid: "out-transfer-1",
        layer: "Spark",
      },
      {
        id: "spark-unrelated",
        type: "receive",
        source: "payment",
        asset: "BTC",
        assetTicker: "sats",
        assetPrecision: 0,
        amount: "0.0001 BTC",
        status: "confirmed",
        txid: "unrelated-transfer",
        layer: "Spark",
      },
    ];

    removeFlashnetCoveredLegs(items, new Set(["in-transfer-1", "out-transfer-1"]));

    expect(items).toHaveLength(1);
    expect(items[0].txid).toBe("unrelated-transfer");
  });

  it("is a no-op when nothing is covered", () => {
    const items: ActivityItem[] = [
      {
        id: "x",
        type: "send",
        source: "payment",
        asset: "BTC",
        assetTicker: "sats",
        assetPrecision: 0,
        amount: "1",
        status: "confirmed",
        txid: "x",
        layer: "Spark",
      },
    ];

    removeFlashnetCoveredLegs(items, new Set());
    expect(items).toHaveLength(1);
  });
});
