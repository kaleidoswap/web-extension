import { describe, expect, it } from "vitest";
import { mapCrossChainOrderActivityItem } from "@/components/activity/use-activity-data";
import type { CrossChainOrderRecord } from "@/lib/crosschain-order-history";

describe("cross-chain Activity precision", () => {
  const record = (overrides: Partial<CrossChainOrderRecord>): CrossChainOrderRecord => ({
    orderId: "ord-precision",
    status: "completed",
    direction: "bridge",
    sourceChain: "ethereum",
    sourceAsset: "ETH",
    destChain: "spark",
    destToken: "BTC",
    completedAt: 1,
    ...overrides,
  });

  it("labels both legs of a Spark swap and keeps the order searchable", () => {
    const swap = record({
      direction: "swap",
      sourceChain: "spark",
      sourceAsset: "USDB",
      sourceAmountRaw: "10000000",
      sparkTxHash: "funding",
    });
    expect(mapCrossChainOrderActivityItem({ ...swap, status: "processing" })).toMatchObject({
      assetTicker: "USDB",
      amount: "10",
      status: "pending",
    });
    expect(mapCrossChainOrderActivityItem({ ...swap, destAmountRaw: "21500" })).toMatchObject({
      paymentHash: "ord-precision",
      txid: "funding",
      kind: "Flashnet Orchestra swap · completed",
      from: "10 USDB on Spark",
      to: "0.000215 BTC on Spark",
      rawSats: 21500,
    });
  });

  it.each([
    ["BTC", "123456789", "1.23456789 BTC on Ethereum"],
    ["ETH", "1234567890123456789", "1.234567890123456789 ETH on Ethereum"],
    ["SOL", "1234567890", "1.23456789 SOL on Ethereum"],
    ["USDT", "1234567", "1.234567 USDT on Ethereum"],
    ["USDC", "1234567", "1.234567 USDC on Ethereum"],
    ["USDB", "1234567", "1.234567 USDB on Ethereum"],
  ])("preserves the trusted legacy precision for %s", (sourceAsset, raw, expected) => {
    expect(mapCrossChainOrderActivityItem(record({ sourceAsset, sourceAmountRaw: raw })).from).toBe(
      expected,
    );
  });

  it("renders only an unknown legacy source amount as unavailable", () => {
    const item = mapCrossChainOrderActivityItem(
      record({
        sourceAsset: "UNKNOWN",
        sourceAmountRaw: "1234567",
        destAmountRaw: "250000000",
      }),
    );

    expect(item.from).toBe("Amount unavailable UNKNOWN on Ethereum");
    expect(item.amount).toBe("2.5");
    expect(item.to).toBe("2.5 BTC on Spark");
  });

  it("renders only an unknown legacy destination amount as unavailable", () => {
    const item = mapCrossChainOrderActivityItem(
      record({
        sourceAmountRaw: "1000000000000000000",
        destChain: "solana",
        destToken: "UNKNOWN",
        destAmountRaw: "1234567",
      }),
    );

    expect(item.from).toBe("1 ETH on Ethereum");
    expect(item.amount).toBe("Amount unavailable");
    expect(item.to).toBe("Amount unavailable UNKNOWN on Solana");
  });

  it("prefers independent persisted route decimals and formats raw integers exactly", () => {
    const item = mapCrossChainOrderActivityItem(
      record({
        sourceAsset: "USDC",
        sourceAmountRaw: "900719925474099312345",
        sourceDecimals: 12,
        destChain: "base",
        destToken: "CUSTOM",
        destAmountRaw: "1234567",
        destDecimals: 3,
      }),
    );

    expect(item.from).toBe("900,719,925.474099312345 USDC on Ethereum");
    expect(item.amount).toBe("1,234.567");
    expect(item.to).toBe("1,234.567 CUSTOM on Base");
  });

  it.each([Number.NaN, -1, 1.5])(
    "does not trust malformed persisted decimals (%s) for an unknown asset",
    (sourceDecimals) => {
      const item = mapCrossChainOrderActivityItem(
        record({ sourceAsset: "UNKNOWN", sourceAmountRaw: "1234567", sourceDecimals }),
      );

      expect(item.from).toBe("Amount unavailable UNKNOWN on Ethereum");
    },
  );

  it("falls back to trusted legacy precision when persisted decimals are malformed", () => {
    const item = mapCrossChainOrderActivityItem(
      record({ sourceAsset: "USDT", sourceAmountRaw: "1234567", sourceDecimals: Number.NaN }),
    );

    expect(item.from).toBe("1.234567 USDT on Ethereum");
  });
});
