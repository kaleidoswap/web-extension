import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clampInputToMaxAmount,
  filterPairsByChannelLiquidity,
  formatAmountForWarning,
  formatQuoteFromAmount,
  formatQuoteToAmount,
  getAssetCategoryForAsset,
  getFlashnetStoreAsset,
  getPairAssetForOption,
  getAssetNetworkForPair,
  getInitialSwapSelection,
  getMaxHtlcWarning,
  getSwapAmountUnit,
  getSwapAssetOptionId,
  getSwapQuoteRequestKey,
  getSwapSubmitState,
  getVenueCounts,
  isFlashnetPair,
  isFlashnetQuote,
  isPairTradable,
  isQuoteValid,
  isSameSwapQuoteRequest,
  minAmountOutForSlippage,
  formatFlashnetMinReceived,
  formatRawAmountForInput,
  formatSlippageBps,
  parseInputToApiAmount,
  reconcileSwapSelection,
  refusesQuoteAboveBalance,
  SWAP_VENUE_META,
  validateSwapString,
  validateSwapStringDetailed,
  type SwapChannel,
  type SwapPair,
  type SwapQuoteView,
} from "@/components/swap/swap-model";
import { BTC_ASSET_PUBKEY, USDB_TOKEN_ADDRESS } from "@/protocols/types/flashnet";
import type { UnifiedAssetView } from "@/types/wallet";

function createPair(args: {
  baseTicker: string;
  quoteTicker: string;
  basePrecision?: number;
  quotePrecision?: number;
  venue?: "kaleidoswap" | "flashnet";
}): SwapPair {
  const {
    baseTicker,
    quoteTicker,
    basePrecision = baseTicker === "BTC" ? 8 : 2,
    quotePrecision = quoteTicker === "BTC" ? 8 : 2,
    venue,
  } = args;

  return {
    id: `${venue ?? "kaleidoswap"}:${baseTicker}-${quoteTicker}`,
    base: {
      ticker: baseTicker,
      name: baseTicker,
      precision: basePrecision,
      protocol_ids: { RGB: baseTicker },
    },
    quote: {
      ticker: quoteTicker,
      name: quoteTicker,
      precision: quotePrecision,
      protocol_ids: { RGB: quoteTicker },
    },
    routes: [{ from_layer: "RGB_LN", to_layer: "RGB_LN" }],
    is_active: true,
    venue,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("swap-model", () => {
  it("prefers the default BTC/USDB pair when available", () => {
    const selection = getInitialSwapSelection([
      createPair({ baseTicker: "BTC", quoteTicker: "USDB" }),
      createPair({ baseTicker: "BTC", quoteTicker: "USDT" }),
    ]);

    expect(selection).toEqual({
      fromTicker: "BTC",
      toTicker: "USDB",
    });
  });

  it("reconciles selection when the current pair disappears under a venue filter", () => {
    const selection = reconcileSwapSelection({
      pairs: [createPair({ baseTicker: "BTC", quoteTicker: "USDB", venue: "flashnet" })],
      fromTicker: "BTC",
      toTicker: "USDT",
    });

    expect(selection).toEqual({
      fromTicker: "BTC",
      toTicker: "USDB",
    });
  });

  it("parses BTC and asset inputs using the correct precision", () => {
    const btcAsset = createPair({ baseTicker: "BTC", quoteTicker: "USDB" }).base;
    const tokenAsset = createPair({
      baseTicker: "USDT",
      quoteTicker: "BTC",
      basePrecision: 2,
    }).base;

    expect(parseInputToApiAmount("1.25", btcAsset, "BTC")).toBe(125_000_000_000);
    expect(parseInputToApiAmount("1.234", btcAsset, "mBTC")).toBe(123_400_000);
    expect(parseInputToApiAmount("12.34", tokenAsset, "sats")).toBe(1234);
  });

  it("validates quote expiry and age", () => {
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);

    const validQuote: SwapQuoteView = {
      rfq_id: "rfq",
      timestamp: 1_699_999_995,
      expires_at: 1_700_000_030,
      price: 1,
      fee: { final_fee: 0, fee_asset_precision: 0 },
      from_asset: { asset_id: "BTC", ticker: "BTC", amount: 1000, precision: 8 },
      to_asset: { asset_id: "USDB", ticker: "USDB", amount: 1000, precision: 2 },
    } as SwapQuoteView;

    expect(isQuoteValid(validQuote)).toBe(true);
    expect(
      isQuoteValid({
        ...validQuote,
        expires_at: 1_699_999_999,
      }),
    ).toBe(false);
    expect(
      isQuoteValid({
        ...validQuote,
        timestamp: 1_699_999_960,
      }),
    ).toBe(false);
  });

  it("builds an HTLC warning only for maker BTC quotes above the max channel size", () => {
    const btcAsset = createPair({ baseTicker: "BTC", quoteTicker: "USDB" }).base;

    expect(
      getMaxHtlcWarning({
        selectedFromAsset: btcAsset,
        flashnetSelectedPair: false,
        maxOutboundHtlcMsat: 50_000,
        fromAmountApi: 75_000,
        bitcoinUnit: "sats",
        fromUnitLabel: "sats",
      }),
    ).toContain("You can swap at most");

    expect(
      getMaxHtlcWarning({
        selectedFromAsset: btcAsset,
        flashnetSelectedPair: true,
        maxOutboundHtlcMsat: 50_000,
        fromAmountApi: 75_000,
        bitcoinUnit: "sats",
        fromUnitLabel: "sats",
      }),
    ).toBeNull();
  });

  it("distinguishes Flashnet pairs and quotes from maker ones", () => {
    const flashnetPair = createPair({
      baseTicker: "BTC",
      quoteTicker: "USDB",
      venue: "flashnet",
    });
    const makerPair = createPair({
      baseTicker: "BTC",
      quoteTicker: "USDT",
      venue: "kaleidoswap",
    });

    expect(isFlashnetPair(flashnetPair)).toBe(true);
    expect(isFlashnetPair(makerPair)).toBe(false);

    expect(
      isFlashnetQuote({
        rfq_id: "flashnet",
        timestamp: 1,
        expires_at: 2,
        price: 1,
        fee: { final_fee: 0, fee_asset_precision: 0 },
        from_asset: { asset_id: "BTC", ticker: "BTC", amount: 1, precision: 8 },
        to_asset: { asset_id: "USDB", ticker: "USDB", amount: 1, precision: 2 },
        protocolData: { engine: "flashnet" },
      } as SwapQuoteView),
    ).toBe(true);

    expect(
      isFlashnetQuote({
        rfq_id: "maker",
        timestamp: 1,
        expires_at: 2,
        price: 1,
        fee: { final_fee: 0, fee_asset_precision: 0 },
        from_asset: { asset_id: "BTC", ticker: "BTC", amount: 1, precision: 8 },
        to_asset: { asset_id: "USDT", ticker: "USDT", amount: 1, precision: 2 },
      } as SwapQuoteView),
    ).toBe(false);
  });

  it("formats Spark BTC sats as sats instead of generic BTC token units", () => {
    const btcAsset = createPair({
      baseTicker: "BTC",
      quoteTicker: "USDB",
      venue: "flashnet",
    }).base;

    expect(formatAmountForWarning(641, btcAsset, "sats", "sat")).toBe("641");
  });

  it("labels BTC legs with the bitcoin unit, not the BTC ticker, on both venues", () => {
    const base = {
      rfq_id: "q",
      timestamp: 1,
      expires_at: 2,
      price: 1,
      fee: { final_fee: 0, fee_asset_precision: 0 },
    };
    // Flashnet carries BTC in sats.
    const flashnet = {
      ...base,
      from_asset: { asset_id: "BTC", ticker: "BTC", amount: 150_000, precision: 8 },
      to_asset: { asset_id: "USDB", ticker: "USDB", amount: 12_674, precision: 2 },
      protocolData: { engine: "flashnet" },
    } as SwapQuoteView;
    // The KaleidoSwap maker (RLN) carries BTC in msat.
    const maker = {
      ...base,
      from_asset: { asset_id: "BTC", ticker: "BTC", amount: 250_000_000, precision: 8 },
      to_asset: { asset_id: "rgb:usdt", ticker: "USDT", amount: 21_500_000, precision: 6 },
    } as SwapQuoteView;
    const from = (q: SwapQuoteView, unit: "sats" | "BTC") =>
      `${formatQuoteFromAmount(q, unit)} ${getSwapAmountUnit(q.from_asset.ticker, unit)}`;
    const to = (q: SwapQuoteView, unit: "sats" | "BTC") =>
      `${formatQuoteToAmount(q, unit)} ${getSwapAmountUnit(q.to_asset.ticker, unit)}`;

    expect(from(flashnet, "sats")).toBe("150,000 sats");
    expect(from(maker, "sats")).toBe("250,000 sats");
    expect(from(flashnet, "BTC")).toBe("0.0015 BTC");
    expect(from(maker, "BTC")).toBe("0.0025 BTC");
    expect(to(flashnet, "sats")).toBe("126.74 USDB");
    expect(to(maker, "sats")).toBe("21.5 USDT");
  });

  it("bounds token display decimals without changing raw quote amounts", () => {
    const quote: SwapQuoteView = {
      rfq_id: "flashnet",
      timestamp: 1,
      expires_at: 2,
      price: 1,
      fee: { final_fee: 0, fee_asset_precision: 0 },
      from_asset: { asset_id: "BTC", ticker: "BTC", amount: 641, precision: 8 },
      to_asset: {
        asset_id: "spark:meme",
        ticker: "MEME",
        amount: 123456789123456,
        precision: 8,
      },
      protocolData: { engine: "flashnet" },
    } as SwapQuoteView;

    expect(formatQuoteToAmount(quote, "sats")).toBe("1,234,567.891235");
    expect(quote.to_asset.amount).toBe(123456789123456);
  });

  it("uses stable option ids and pair-specific network badges for duplicate tickers", () => {
    const makerPair = createPair({
      baseTicker: "BTC",
      quoteTicker: "USDT",
      venue: "kaleidoswap",
    });
    const flashnetPair = createPair({
      baseTicker: "BTC",
      quoteTicker: "USDT",
      venue: "flashnet",
    });
    flashnetPair.base.protocol = "SPARK";
    flashnetPair.base.protocol_ids = { SPARK: "btc" };
    flashnetPair.quote.protocol = "SPARK";
    flashnetPair.quote.protocol_ids = { SPARK: "spark-usdt" };

    expect(getSwapAssetOptionId(makerPair, makerPair.quote)).toBe("kaleidoswap:RGB:USDT");
    expect(getSwapAssetOptionId(flashnetPair, flashnetPair.quote)).toBe(
      "flashnet:SPARK:spark-usdt",
    );
    expect(getAssetNetworkForPair(makerPair, makerPair.quote)).toBe("RGB-LN");
    expect(getAssetNetworkForPair(flashnetPair, flashnetPair.quote)).toBe("Spark");
  });

  it("classifies Spark assets as meme category while keeping USDB stablecoin", () => {
    const flashnetPair = createPair({
      baseTicker: "BTC",
      quoteTicker: "PEPE",
      venue: "flashnet",
    });
    flashnetPair.quote.protocol = "SPARK";
    flashnetPair.quote.protocol_ids = { SPARK: "spark-pepe" };
    expect(getAssetCategoryForAsset([flashnetPair], flashnetPair.quote)).toBe("meme");

    const usdbPair = createPair({ baseTicker: "BTC", quoteTicker: "USDB", venue: "flashnet" });
    usdbPair.quote.protocol = "SPARK";
    usdbPair.quote.protocol_ids = { SPARK: USDB_TOKEN_ADDRESS.mainnet };
    expect(getAssetCategoryForAsset([usdbPair], usdbPair.quote)).toBe("stablecoins");

    const spoofPair = createPair({ baseTicker: "BTC", quoteTicker: "USDB", venue: "flashnet" });
    spoofPair.quote.protocol = "SPARK";
    spoofPair.quote.protocol_ids = { SPARK: "spark-fake-usdb" };
    expect(getAssetCategoryForAsset([spoofPair], spoofPair.quote)).toBe("meme");
  });

  it("resolves the Flashnet source balance by token id, not by ticker", () => {
    const spark = (asset_id: string, ticker: string, spendable: number, isNativeBtc = false) =>
      ({
        asset_id,
        ticker,
        accountId: "SPARK",
        isNativeBtc,
        balance: { spendable, settled: spendable },
      }) as unknown as UnifiedAssetView;
    const inventory = [
      spark("BTC", "BTC", 1_000, true),
      spark("btkn1fakeusdb", "USDB", 999_000_000),
      spark(USDB_TOKEN_ADDRESS.mainnet, "USDB", 5_000_000),
      spark("btkn1fakebtc", "BTC", 777),
    ];
    const pairAsset = (sparkId: string, asset_id?: string) => ({
      ticker: "USDB",
      name: "USDB",
      precision: 6,
      protocol: "SPARK" as const,
      protocol_ids: { SPARK: sparkId },
      ...(asset_id ? { asset_id } : {}),
    });

    expect(
      getFlashnetStoreAsset({
        assetInventory: inventory,
        pairAsset: pairAsset("abcd", USDB_TOKEN_ADDRESS.mainnet.toUpperCase()),
        sparkNetwork: "mainnet",
      })?.balance.spendable,
    ).toBe(5_000_000);
    expect(
      getFlashnetStoreAsset({
        assetInventory: inventory,
        pairAsset: pairAsset("unheld-token"),
        sparkNetwork: "mainnet",
      }),
    ).toBeNull();
    expect(
      getFlashnetStoreAsset({
        assetInventory: inventory,
        pairAsset: { ...pairAsset(BTC_ASSET_PUBKEY), ticker: "BTC" },
        sparkNetwork: "mainnet",
      })?.asset_id,
    ).toBe("BTC");
  });

  it("picks the pair side by option id when both sides share a ticker", () => {
    const pair = createPair({ baseTicker: "BTC", quoteTicker: "BTC", venue: "flashnet" });
    pair.base.protocol = "SPARK";
    pair.base.protocol_ids = { SPARK: BTC_ASSET_PUBKEY };
    pair.quote.protocol = "SPARK";
    pair.quote.protocol_ids = { SPARK: "btkn1fakebtc" };
    const quoteOption = { id: getSwapAssetOptionId(pair, pair.quote), ticker: "BTC" };
    expect(getPairAssetForOption(pair, quoteOption)).toBe(pair.quote);
  });

  it("starts with USDB as input from the Spark token page", () => {
    const pair = createPair({ baseTicker: "BTC", quoteTicker: "USDB", venue: "flashnet" });
    expect(getInitialSwapSelection([pair], "USDB")).toEqual({
      fromTicker: "USDB",
      toTicker: "BTC",
    });
  });
});

describe("validateSwapStringDetailed", () => {
  const HASH = "a".repeat(64);
  const VALID = `100000/btc/250/rgb:abc/3600/${HASH}`;

  it("accepts a swapstring that matches every field", () => {
    const result = validateSwapStringDetailed(VALID, 100000, "btc", 250, "rgb:abc", HASH);
    expect(result.ok).toBe(true);
  });

  it("normalizes BTC casing on both sides", () => {
    const upper = `100000/BTC/250/rgb:abc/3600/${HASH}`;
    expect(validateSwapStringDetailed(upper, 100000, "BTC", 250, "rgb:abc", HASH).ok).toBe(true);
    expect(validateSwapStringDetailed(upper, 100000, "btc", 250, "rgb:abc", HASH).ok).toBe(true);
  });

  it("reports the wrong number of slash-separated parts", () => {
    const result = validateSwapStringDetailed("only/three/parts", 1, "btc", 1, "btc", HASH);
    expect(result).toEqual({ ok: false, reason: expect.stringMatching(/expected 6.*got 3/) });
  });

  it("reports a from_amount mismatch with both expected + actual", () => {
    const wrong = `99999/btc/250/rgb:abc/3600/${HASH}`;
    const result = validateSwapStringDetailed(wrong, 100000, "btc", 250, "rgb:abc", HASH);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/from_amount.*100000.*99999/);
  });

  it("reports a from_asset mismatch when both sides are canonical and differ", () => {
    // Two canonical RGB ids that don't match — must fail (no ticker shim).
    const wrong = `100000/rgb:other/250/rgb:abc/3600/${HASH}`;
    const result = validateSwapStringDetailed(wrong, 100000, "rgb:expected", 250, "rgb:abc", HASH);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/from_asset/);
  });

  it("accepts a swapstring where the popup passed a ticker and maker returned a canonical id", () => {
    // Real-world case from the maker's listPairs response: protocol_ids.RGB
    // is missing, getAssetId() falls back to the ticker, the maker's
    // swapstring carries the canonical id. Amounts + payment hash still
    // pin the security property.
    const swap = `100000/btc/250/rgb:GXMKeVdS-EtQapkU/3600/${HASH}`;
    const result = validateSwapStringDetailed(swap, 100000, "btc", 250, "USDT", HASH);
    expect(result.ok).toBe(true);
  });

  it("rejects a swapstring that downgrades a canonical id to a ticker (maker may not change direction)", () => {
    // Reverse direction must still fail — if we sent rgb:abc and the maker
    // echoes back "USDT", we have no way to verify they're the same asset.
    const swap = `100000/btc/250/USDT/3600/${HASH}`;
    const result = validateSwapStringDetailed(swap, 100000, "btc", 250, "rgb:abc", HASH);
    expect(result.ok).toBe(false);
  });

  it("reports a to_amount mismatch", () => {
    const wrong = `100000/btc/249/rgb:abc/3600/${HASH}`;
    const result = validateSwapStringDetailed(wrong, 100000, "btc", 250, "rgb:abc", HASH);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/to_amount.*250.*249/);
  });

  it("reports a to_asset mismatch", () => {
    const wrong = `100000/btc/250/rgb:xyz/3600/${HASH}`;
    const result = validateSwapStringDetailed(wrong, 100000, "btc", 250, "rgb:abc", HASH);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/to_asset/);
  });

  it("reports a payment_hash mismatch", () => {
    const wrong = `100000/btc/250/rgb:abc/3600/${"b".repeat(64)}`;
    const result = validateSwapStringDetailed(wrong, 100000, "btc", 250, "rgb:abc", HASH);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/payment_hash/);
  });

  it("boolean shim still works for legacy callers", () => {
    expect(validateSwapString(VALID, 100000, "btc", 250, "rgb:abc", HASH)).toBe(true);
    expect(validateSwapString("bad", 100000, "btc", 250, "rgb:abc", HASH)).toBe(false);
  });
});

describe("getVenueCounts", () => {
  function pair(venue: "kaleidoswap" | "flashnet" | undefined): SwapPair {
    return createPair({
      baseTicker: "BTC",
      quoteTicker: "USDT",
      venue,
    });
  }

  it('counts both venues plus an "all" total', () => {
    const counts = getVenueCounts([pair("kaleidoswap"), pair("kaleidoswap"), pair("flashnet")]);
    expect(counts).toEqual({ all: 3, kaleidoswap: 2, flashnet: 1 });
  });

  it("returns zeroes for an empty pair list", () => {
    expect(getVenueCounts([])).toEqual({ all: 0, kaleidoswap: 0, flashnet: 0 });
  });

  it("ignores pairs without a venue (legacy / mis-normalised data)", () => {
    const counts = getVenueCounts([pair(undefined), pair("flashnet")]);
    expect(counts).toEqual({ all: 1, kaleidoswap: 0, flashnet: 1 });
  });
});

describe("SWAP_VENUE_META", () => {
  it("exposes a label + sub for both real venues", () => {
    expect(SWAP_VENUE_META.kaleidoswap.label).toBe("KaleidoSwap");
    expect(SWAP_VENUE_META.flashnet.label).toBe("Flashnet");
    expect(SWAP_VENUE_META.kaleidoswap.sub.length).toBeGreaterThan(0);
    expect(SWAP_VENUE_META.flashnet.sub.length).toBeGreaterThan(0);
  });
});

describe("isPairTradable / filterPairsByChannelLiquidity", () => {
  function btcPair(): SwapPair {
    return createPair({ baseTicker: "BTC", quoteTicker: "USDT", venue: "kaleidoswap" });
  }
  function xautPair(): SwapPair {
    return createPair({ baseTicker: "BTC", quoteTicker: "XAUT", venue: "kaleidoswap" });
  }
  function flashnetPair(): SwapPair {
    return createPair({ baseTicker: "BTC", quoteTicker: "USDB", venue: "flashnet" });
  }

  function channel(overrides: Partial<SwapChannel> = {}): SwapChannel {
    return {
      channel_id: "ch_" + Math.random().toString(36).slice(2),
      ready: true,
      is_usable: true,
      outbound_balance_msat: 1_000_000,
      inbound_balance_msat: 1_000_000,
      ...overrides,
    };
  }

  it("always treats Flashnet pairs as tradable (no channel needed)", () => {
    expect(isPairTradable(flashnetPair(), [])).toBe(true);
    expect(isPairTradable(flashnetPair(), [channel({ ready: false })])).toBe(true);
  });

  it("rejects a KaleidoSwap pair when the user has no channel for the asset", () => {
    // BTC channel only — no XAUT channel → XAUT pair must be hidden.
    const channels = [channel({ outbound_balance_msat: 5_000_000, inbound_balance_msat: 0 })];
    expect(isPairTradable(xautPair(), channels)).toBe(false);
  });

  it("accepts a KaleidoSwap BTC/USDT pair when both BTC and USDT have liquid channels", () => {
    // Real-world setup: one BTC LN channel + one USDT RGB-LN channel.
    // Need outbound on BTC side (selling BTC) AND inbound on USDT side
    // (buying USDT), OR the reverse direction must hold.
    const channels = [
      channel({ outbound_balance_msat: 5_000_000, inbound_balance_msat: 5_000_000 }),
      channel({
        asset_id: "USDT",
        outbound_balance_msat: 5_000_000,
        inbound_balance_msat: 5_000_000,
      }),
    ];
    expect(isPairTradable(btcPair(), channels)).toBe(true);
  });

  it("uses maker asset_id for tradability when protocol_ids.RGB is missing", () => {
    // Some makers omit protocol_ids in listPairs and send a top-level asset_id.
    // Resolving through protocol_ids.RGB alone handed channelHasAssetCapacity
    // an undefined id, rendering a funded pair untradable.
    const pair = btcPair();
    pair.quote.asset_id = "rgb:usdt-canonical";
    pair.quote.protocol_ids = {};
    const channels = [
      channel({ outbound_balance_msat: 5_000_000, inbound_balance_msat: 5_000_000 }),
      channel({
        asset_id: "rgb:usdt-canonical",
        outbound_balance_msat: 5_000_000,
        inbound_balance_msat: 5_000_000,
      }),
    ];

    expect(isPairTradable(pair, channels)).toBe(true);
  });

  it("rejects a non-BTC pair when the only matching channel has zero inbound (cannot buy)", () => {
    // User has a USDT channel but it's drained of inbound — they can sell USDT
    // but not buy. The bidirectional check still passes if reversed direction
    // works.
    const channels = [
      channel({ asset_id: "USDT", outbound_balance_msat: 0, inbound_balance_msat: 0 }),
    ];
    expect(
      isPairTradable(
        createPair({ baseTicker: "USDT", quoteTicker: "EUSD", venue: "kaleidoswap" }),
        channels,
      ),
    ).toBe(false);
  });

  it("treats unready / unusable channels as unavailable", () => {
    const channels = [
      channel({
        asset_id: "XAUT",
        ready: false,
        outbound_balance_msat: 5_000_000,
        inbound_balance_msat: 5_000_000,
      }),
    ];
    expect(isPairTradable(xautPair(), channels)).toBe(false);
  });

  it("passes through unchanged when no channel data has loaded yet (defensive)", () => {
    // Empty channel list means "we don't know" — return pairs as-is so the
    // UI doesn't briefly hide everything during cold-start.
    const pairs = [btcPair(), xautPair(), flashnetPair()];
    expect(filterPairsByChannelLiquidity(pairs, [])).toEqual(pairs);
  });

  it("filters out non-tradable KaleidoSwap pairs while keeping Flashnet", () => {
    // BTC channel + USDT RGB-LN channel, no XAUT channel.
    const channels = [
      channel({ outbound_balance_msat: 5_000_000, inbound_balance_msat: 5_000_000 }),
      channel({
        asset_id: "USDT",
        outbound_balance_msat: 5_000_000,
        inbound_balance_msat: 5_000_000,
      }),
    ];
    const result = filterPairsByChannelLiquidity([btcPair(), xautPair(), flashnetPair()], channels);
    // BTC/USDT: tradable. XAUT pair: not (no XAUT channel). Flashnet: always.
    expect(result.map((p) => p.quote.ticker).sort()).toEqual(["USDB", "USDT"]);
  });
});

describe("minAmountOutForSlippage", () => {
  it("applies the bps tolerance with floor rounding", () => {
    expect(minAmountOutForSlippage(10_000, 500)).toBe(9_500); // 5%
    expect(minAmountOutForSlippage(10_000, 100)).toBe(9_900); // 1%
    expect(minAmountOutForSlippage(999, 500)).toBe(949); // floor(949.05)
  });

  it("returns the full amount at zero slippage", () => {
    expect(minAmountOutForSlippage(12_345, 0)).toBe(12_345);
  });

  it("returns 0 for non-positive or non-finite amounts", () => {
    expect(minAmountOutForSlippage(0, 500)).toBe(0);
    expect(minAmountOutForSlippage(-5, 500)).toBe(0);
    expect(minAmountOutForSlippage(Number.NaN, 500)).toBe(0);
    expect(minAmountOutForSlippage(Number.POSITIVE_INFINITY, 500)).toBe(0);
  });
});

describe("Flashnet slippage display", () => {
  const quote = (ticker: string, amount: number, precision: number) => ({
    rfq_id: "flashnet-1",
    from_asset: { asset_id: "a", ticker: "X", amount: 1, precision: 0 },
    to_asset: { asset_id: "b", ticker, amount, precision },
    price: 1,
    fee: { final_fee: 0, fee_asset_precision: 0 },
    timestamp: 0,
    expires_at: 0,
    protocolData: { engine: "flashnet" as const, orchestraQuoteId: "q" },
  });

  it("formats the tolerance as a percentage", () => {
    expect(formatSlippageBps(100)).toBe("1%");
    expect(formatSlippageBps(25)).toBe("0.25%");
  });

  it("shows the floor of a token output at the default 1% tolerance", () => {
    expect(formatFlashnetMinReceived(quote("USDB", 10_000_000, 6), "sats")).toBe("9.9 USDB");
  });

  it("shows a BTC output in the selected unit", () => {
    expect(formatFlashnetMinReceived(quote("BTC", 100_000, 8), "sats")).toBe("99,000 sats");
    expect(formatFlashnetMinReceived(quote("BTC", 100_000, 8), "BTC")).toBe("0.00099 BTC");
  });
});

describe("getSwapQuoteRequestKey / isSameSwapQuoteRequest", () => {
  const pairs = [createPair({ baseTicker: "BTC", quoteTicker: "USDT" })];

  it("keys a quote by direction and amount", () => {
    const key = getSwapQuoteRequestKey(pairs, "USDT", "BTC", "12.5", "BTC");
    expect(key).toEqual({ fromAssetId: "USDT", toAssetId: "BTC", fromAmountApi: 1250 });
  });

  it("treats a flipped pair or edited amount as a different request", () => {
    const key = getSwapQuoteRequestKey(pairs, "USDT", "BTC", "12.5", "BTC");
    expect(
      isSameSwapQuoteRequest(key, getSwapQuoteRequestKey(pairs, "USDT", "BTC", "12.5", "BTC")),
    ).toBe(true);
    expect(
      isSameSwapQuoteRequest(key, getSwapQuoteRequestKey(pairs, "BTC", "USDT", "12.5", "BTC")),
    ).toBe(false);
    expect(
      isSameSwapQuoteRequest(key, getSwapQuoteRequestKey(pairs, "USDT", "BTC", "12", "BTC")),
    ).toBe(false);
  });

  it("returns no key for an empty amount or unknown pair", () => {
    expect(getSwapQuoteRequestKey(pairs, "USDT", "BTC", "", "BTC")).toBeNull();
    expect(getSwapQuoteRequestKey(pairs, "USDT", "XAUT", "1", "BTC")).toBeNull();
    expect(isSameSwapQuoteRequest(null, null)).toBe(false);
  });
});

describe("getSwapSubmitState", () => {
  const base = {
    hasQuote: false,
    isLoadingQuote: false,
    isAmountAboveBalance: false,
    isAmountAboveMaxHtlc: false,
  };

  it("greys out a disabled button when the amount is above the balance, even with an indicative quote", () => {
    expect(getSwapSubmitState({ ...base, isAmountAboveBalance: true })).toEqual({
      variant: "cta-gradient",
      disabled: true,
    });
    expect(getSwapSubmitState({ ...base, isAmountAboveBalance: true, hasQuote: true })).toEqual({
      variant: "cta-gradient",
      disabled: true,
    });
  });

  it("greys out a disabled button when the amount is above the max swap size", () => {
    expect(getSwapSubmitState({ ...base, isAmountAboveMaxHtlc: true, hasQuote: true })).toEqual({
      variant: "cta-gradient",
      disabled: true,
    });
  });

  it("enables the primary CTA only with a quote the wallet can fund", () => {
    expect(getSwapSubmitState({ ...base, hasQuote: true })).toEqual({
      variant: "cta",
      disabled: false,
    });
  });

  it("keeps the existing states while there is no quote yet or one is loading", () => {
    expect(getSwapSubmitState(base)).toEqual({ variant: "default", disabled: true });
    expect(getSwapSubmitState({ ...base, isLoadingQuote: true })).toEqual({
      variant: "cta",
      disabled: true,
    });
  });
});

describe("refusesQuoteAboveBalance", () => {
  it("still quotes an unfunded amount on the input step as an indicative price", () => {
    expect(refusesQuoteAboveBalance("input", 1_000, 0)).toBe(false);
  });

  it("refuses an unfunded amount past the input step", () => {
    expect(refusesQuoteAboveBalance("review", 1_000, 0)).toBe(true);
    expect(refusesQuoteAboveBalance("review", 1_000, 1_000)).toBe(false);
    expect(refusesQuoteAboveBalance("review", 1_000, Number.POSITIVE_INFINITY)).toBe(false);
  });
});

describe("swap amount fill (Max, percentages, clamp)", () => {
  const btc = { ticker: "BTC", name: "Bitcoin", precision: 8, protocol_ids: {} };
  const token = { ticker: "TKN", name: "Token", precision: 0, protocol_ids: {} };

  it("fills sats grouped, as the field groups them when typed", () => {
    expect(formatRawAmountForInput(1_284_500_000, btc, "sats")).toBe("1,284,500");
    expect(formatRawAmountForInput(250_000, btc, "sats", "sat")).toBe("250,000");
    expect(parseInputToApiAmount("1,284,500", btc, "sats")).toBe(1_284_500_000);
    expect(clampInputToMaxAmount("2,000,000", 1_284_500_000, btc, "sats")).toBe("1,284,500");
  });

  it("keeps BTC and token fills ungrouped", () => {
    expect(formatRawAmountForInput(1_284_500_000, btc, "BTC")).toBe("0.012845");
    expect(formatRawAmountForInput(12_345, token, "sats")).toBe("12345");
  });
});
