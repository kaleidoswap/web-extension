import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { SwapScreenFrame } from "@/components/swap/SwapScreenFrame";
import { SwapProgress } from "@/components/swap/SwapProgress";
import { SwapReview } from "@/components/swap/SwapReview";
import { SwapSuccess } from "@/components/swap/SwapSuccess";
import { SwapAssetIcon } from "@/components/swap/SwapAssetIcon";
import { USDT_RGB_CONTRACT_IDS } from "@/lib/assets/known-assets";
import { USDB_TOKEN_ADDRESS } from "@/protocols/types/flashnet";
import type { SwapQuoteView } from "@/components/swap/swap-model";

const validQuote: SwapQuoteView = {
  rfq_id: "rfq-canonical-icons",
  from_asset: { asset_id: "BTC", ticker: "BTC", amount: 100_000, precision: 8 },
  to_asset: { asset_id: "rgb:usdt", ticker: "USDT", amount: 50, precision: 2 },
  price: 0.5,
  fee: { final_fee: 1, fee_asset_precision: 2 },
  timestamp: Math.floor(Date.now() / 1000),
  expires_at: Math.floor(Date.now() / 1000) + 60,
};

function expectCanonicalLightningRoute(markup: string) {
  expect(markup.match(/data-swap-network-badge="lightning"/g)).toHaveLength(2);
  expect(markup.match(/src="\/icons\/lightning\/lightning\.svg"/g)).toHaveLength(2);
  expect(markup.match(/absolute -bottom-1 -right-1[^"]*bg-card/g)).toHaveLength(2);
  expect(markup).not.toContain("/icons/rgb/rgb-logo.svg");
}

describe("Swap completion UI", () => {
  it("uses icon-labelled action hierarchy", () => {
    const markup = renderToStaticMarkup(
      createElement(SwapSuccess, {
        swapResult: null,
        fromNetwork: null,
        toNetwork: null,
        onRetry: vi.fn(),
        onDone: vi.fn(),
      }),
    );

    expect(markup).toMatch(/<button[^>]*><svg[\s\S]*?Swap Again<\/button>/);
    expect(markup).toMatch(/<button[^>]*><svg[\s\S]*?Back to Wallet<\/button>/);
    // The success mark sits on a primary tint; its exact strength is kaleido-ui's.
    expect(markup).toMatch(/rounded-full bg-primary\/[^\s"]+/);
  });

  it("removes scrolling and bottom navigation only from the completed screen", () => {
    const renderFrame = (step: "input" | "success", isRefreshing = false) =>
      renderToStaticMarkup(
        createElement(
          SwapScreenFrame,
          {
            children: null,
            step,
            isRefreshing,
            onRefresh: vi.fn(),
            onBack: vi.fn(),
            onNavigate: vi.fn(),
          },
          createElement("div", null, "Swap content"),
        ),
      );

    const completed = renderFrame("success");
    const input = renderFrame("input");

    expect(completed).not.toContain("<nav");
    expect(completed).not.toContain("overflow-y-auto");
    expect(input).toContain("<nav");
    expect(input).toContain("overflow-y-auto");
  });

  it("matches the Dashboard Total Balance refresh control", () => {
    const markup = renderToStaticMarkup(
      createElement(
        SwapScreenFrame,
        {
          children: null,
          step: "input",
          isRefreshing: true,
          onRefresh: vi.fn(),
          onBack: vi.fn(),
          onNavigate: vi.fn(),
        },
        createElement("div", null, "Swap content"),
      ),
    );

    expect(markup).toMatch(
      /<button[^>]*aria-label="Refresh balances and trading pairs"[^>]*disabled=""[^>]*class="[^"]*size-7[^"]*bg-white\/\[0\.08\][^"]*hover:bg-white\/\[0\.12\][^"]*disabled:opacity-40[^"]*"/,
    );
    expect(markup).toContain("text-icon-sm");
    expect(markup).toContain("text-white/60");
    expect(markup).toContain("animate-spin");
  });

  it("uses canonical Lightning badges in review, processing, and success routes", () => {
    const review = renderToStaticMarkup(
      createElement(SwapReview, {
        reviewQuote: validQuote,
        fromTicker: "BTC",
        toTicker: "USDT",
        fromNetwork: "LN",
        toNetwork: "RGB-LN",
        bitcoinUnit: "sats",
        fromUnitLabel: "sats",
        isLoadingQuote: false,
        quoteSecsLeft: 42,
        onBack: vi.fn(),
        onConfirm: vi.fn(),
        onRefreshQuote: vi.fn(),
      }),
    );
    const processing = renderToStaticMarkup(
      createElement(SwapProgress, {
        swapProgress: "taker",
        fromTicker: "BTC",
        fromUnit: "sats",
        toTicker: "USDT",
        fromNetwork: "LN",
        toNetwork: "RGB-LN",
        fromInput: "1000",
      }),
    );
    const success = renderToStaticMarkup(
      createElement(SwapSuccess, {
        swapResult: {
          fromAmount: "1000",
          fromTicker: "BTC",
          fromUnit: "sats",
          toAmount: "0.5",
          toTicker: "USDT",
          toUnit: "USDT",
          paymentHash: "0123456789abcdef0123456789abcdef",
        },
        fromNetwork: "LN",
        toNetwork: "RGB-LN",
        onRetry: vi.fn(),
        onDone: vi.fn(),
      }),
    );

    expectCanonicalLightningRoute(review);
    expectCanonicalLightningRoute(processing);
    expectCanonicalLightningRoute(success);
  });

  it("prints BTC legs in the display unit on processing and success", () => {
    const processing = renderToStaticMarkup(
      createElement(SwapProgress, {
        swapProgress: "init",
        fromTicker: "BTC",
        fromUnit: "sats",
        toTicker: "USDB",
        fromNetwork: "Spark",
        toNetwork: "Spark",
        fromInput: "150000",
      }),
    );
    const success = renderToStaticMarkup(
      createElement(SwapSuccess, {
        swapResult: {
          fromAmount: "150,000",
          fromTicker: "BTC",
          fromUnit: "sats",
          toAmount: "126.74",
          toTicker: "USDB",
          toUnit: "USDB",
          paymentHash: "",
        },
        fromNetwork: "Spark",
        toNetwork: "Spark",
        onRetry: vi.fn(),
        onDone: vi.fn(),
      }),
    );

    expect(processing).toContain("150000 sats");
    expect(processing).not.toContain("150000 BTC");
    expect(success).toContain("150,000 sats");
    expect(success).not.toContain("150,000 BTC");
    expect(success).toContain('data-from-ticker="BTC"');
  });

  it("exposes the BTC amount summary with its unit on processing and success", () => {
    const amountOf = (markup: string, testId: string) =>
      markup.match(new RegExp(`data-testid="${testId}"[^>]*>([^<]*)<`))?.[1];
    const processing = renderToStaticMarkup(
      createElement(SwapProgress, {
        swapProgress: "execute",
        fromTicker: "BTC",
        fromUnit: "BTC",
        toTicker: "TEST",
        fromNetwork: "LN",
        toNetwork: "RGB-LN",
        fromInput: "0.00001",
      }),
    );
    const success = renderToStaticMarkup(
      createElement(SwapSuccess, {
        swapResult: {
          fromAmount: "1,000",
          fromTicker: "BTC",
          fromUnit: "sats",
          toAmount: "84.5",
          toTicker: "TEST",
          toUnit: "TEST",
          paymentHash: "",
        },
        fromNetwork: "LN",
        toNetwork: "RGB-LN",
        onRetry: vi.fn(),
        onDone: vi.fn(),
      }),
    );

    expect(amountOf(processing, "swap-progress-from-amount")).toBe("0.00001 BTC");
    expect(amountOf(success, "swap-success-from-amount")).toBe("1,000 sats");
    expect(amountOf(success, "swap-success-to-amount")).toBe("84.5 TEST");
  });

  it("uses the canonical Spark Asterisk rather than the generic crypto logo", () => {
    const markup = renderToStaticMarkup(
      createElement(SwapSuccess, {
        swapResult: {
          fromAmount: "1000",
          fromTicker: "BTC",
          fromUnit: "sats",
          toAmount: "1",
          toTicker: "USDB",
          toUnit: "USDB",
          paymentHash: "",
        },
        fromNetwork: "Spark",
        toNetwork: "Spark",
        fromAssetId: "BTC",
        toAssetId: USDB_TOKEN_ADDRESS.mainnet,
        toAssetNetwork: "mainnet",
        onRetry: vi.fn(),
        onDone: vi.fn(),
      }),
    );

    expect(markup.match(/src="\/icons\/spark\/Asterisk\/Spark Asterisk White\.svg"/g)).toHaveLength(
      2,
    );
    expect(markup).toContain("/icons/crypto/btc.png");
    expect(markup).toContain("/icons/crypto/usdb.png");
    expect(markup).not.toContain("/icons/crypto/spark.png");
  });

  it("keeps the native Lightning logo and resolves RGB artwork by contract and network", () => {
    const native = renderToStaticMarkup(
      createElement(SwapAssetIcon, { ticker: "BTC", network: "LN", size: 40 }),
    );
    expect(native).toContain("/icons/crypto/btc.png");
    const rgb = {
      ticker: "USDT",
      network: "RGB" as const,
      assetId: USDT_RGB_CONTRACT_IDS.mainnet,
      size: 40,
    };
    const known = renderToStaticMarkup(
      createElement(SwapAssetIcon, { ...rgb, assetNetwork: "mainnet" }),
    );
    expect(known).toContain("/icons/crypto/usdt.png");
    const wrongNetwork = renderToStaticMarkup(
      createElement(SwapAssetIcon, { ...rgb, assetNetwork: "signet" }),
    );
    expect(wrongNetwork).toContain("/icons/rgb/rgb-protocol.webp");
    expect(wrongNetwork).not.toContain("/icons/crypto/usdt.png");
    const wrongId = renderToStaticMarkup(
      createElement(SwapAssetIcon, {
        ...rgb,
        ticker: "BTC",
        assetId: "rgb:unknown",
        assetNetwork: "mainnet",
      }),
    );
    expect(wrongId).toContain("/icons/rgb/rgb-protocol.webp");
    expect(wrongId).not.toContain("/icons/crypto/btc.png");
  });

  it("shows a single settling state for a Flashnet swap", () => {
    const markup = renderToStaticMarkup(
      createElement(SwapProgress, {
        swapProgress: "flashnet-settling",
        fromTicker: "BTC",
        fromUnit: "sats",
        toTicker: "USDB",
        fromNetwork: "Spark",
        toNetwork: "Spark",
        fromInput: "150000",
      }),
    );

    expect(markup).toContain('data-swap-progress="flashnet-settling"');
    expect(markup).toContain("Settling on Spark…");
    expect(markup).not.toContain("Preparing…");
    expect(markup).not.toContain("Requesting");
    expect(markup).not.toContain("Atomic Swap");
    expect(markup).not.toContain("Completing");
  });

  it("keeps the three-step stepper for a maker swap", () => {
    const markup = renderToStaticMarkup(
      createElement(SwapProgress, {
        swapProgress: "taker",
        fromTicker: "BTC",
        fromUnit: "sats",
        toTicker: "USDT",
        fromNetwork: "LN",
        toNetwork: "RGB-LN",
        fromInput: "1000",
      }),
    );

    expect(markup).toContain("(2/3) Performing atomic swap…");
    expect(markup).toContain("Requesting");
    expect(markup).toContain("Atomic Swap");
    expect(markup).toContain("Completing");
    expect(markup).not.toContain("Settling on Spark");
  });
});
