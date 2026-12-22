import { describe, expect, it } from "vitest";

import {
  getSwapSelectorCategories,
  getSwapSelectorNetworkMetadata,
  getSwapSelectorNetworks,
  getSwapSelectorQuickAssets,
} from "@/components/swap/swap-selector-options";

describe("Swap asset picker options", () => {
  it("uses the canonical Lightning badge and current network artwork", () => {
    expect(getSwapSelectorNetworkMetadata("LN")).toEqual({
      networkId: "LN",
      networkIconUrl: "/icons/lightning/lightning.svg",
      networkTag: { label: "Lightning" },
    });
    expect(getSwapSelectorNetworkMetadata("RGB-LN")).toEqual({
      networkId: "RGB-LN",
      networkIconUrl: "/icons/lightning/lightning.svg",
      networkTag: { label: "RGB Lightning" },
    });
    expect(getSwapSelectorNetworkMetadata("Spark")).toEqual({
      networkId: "Spark",
      networkIconUrl: "/icons/spark/Asterisk/Spark Asterisk White.svg",
      networkTag: { label: "Spark" },
    });
  });

  it("only exposes filters that have selectable assets", () => {
    const options = [
      {
        id: "flashnet:SPARK:btc",
        ticker: "BTC",
        networkId: "Spark",
      },
      {
        id: "kaleidoswap:RGB:rgb-usdt",
        ticker: "USDT",
        networkId: "RGB-LN",
      },
      {
        id: "kaleidoswap:RGB:rgb-mstr",
        ticker: "MSTR",
        networkId: "RGB-LN",
      },
    ];

    expect(getSwapSelectorNetworks(options)).toEqual([
      {
        id: "RGB-LN",
        label: "RGB Lightning",
        iconUrl: "/icons/lightning/lightning.svg",
      },
      {
        id: "Spark",
        label: "Spark",
        iconUrl: "/icons/spark/Asterisk/Spark Asterisk White.svg",
      },
    ]);
    expect(getSwapSelectorQuickAssets(options)).toEqual([{ ticker: "BTC" }, { ticker: "USDT" }]);
  });

  it("caps quick filters to the highest-priority available assets", () => {
    const options = ["USDB", "USDC", "BTC", "USDT"].map((ticker) => ({
      id: ticker,
      ticker,
    }));

    expect(getSwapSelectorQuickAssets(options)).toEqual([
      { ticker: "BTC" },
      { ticker: "USDT" },
      { ticker: "USDC" },
    ]);
  });

  it("orders category chips Stablecoin/RWA/Meme and drops empty ones", () => {
    const options = [
      { id: "btc", ticker: "BTC", category: undefined },
      { id: "usdb", ticker: "USDB", category: "stablecoins" },
      { id: "spark-unknown", ticker: "SPRK1", category: "meme" },
    ];

    expect(getSwapSelectorCategories(options)).toEqual([
      { id: "stablecoins", label: "Stablecoin" },
      { id: "meme", label: "Meme" },
    ]);
  });
});
