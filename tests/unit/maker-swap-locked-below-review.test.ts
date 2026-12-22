import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { formatUsdtExact, lockedBelowReview } from "@/components/swap/btc-lightning-model";
import { MakerSwapProgress } from "@/components/swap/MakerSwapProgress";
import type { MakerV2SwapSummary } from "@/lib/runtime/background-api-protocol";

// A USDT-RGB → on-chain BTC hop: the review showed 10 USDT, the maker's quote
// for the payout invoice locks 9.995.
function summary(over: Partial<MakerV2SwapSummary> = {}): MakerV2SwapSummary {
  return {
    id: "s1",
    pairId: "USDT-RGB/BTC",
    chain: "bitcoin",
    expectedAmount: 9_995_000,
    invoiceAmount: 9_950,
    funded: false,
    kind: "submarine",
    claimed: false,
    claimConfirmed: false,
    lockupLost: false,
    createdAt: 1_000,
    refundable: false,
    timedOut: false,
    refunded: false,
    ...over,
  } as MakerV2SwapSummary;
}

function render(swap: MakerV2SwapSummary, reviewedDebit?: number): string {
  return renderToStaticMarkup(
    createElement(MakerSwapProgress, {
      swapId: swap.id,
      swap,
      fromNetwork: "RGB",
      toNetwork: "Bitcoin",
      payer: null,
      busy: false,
      onPay: vi.fn(),
      onRefund: vi.fn(),
      onDone: vi.fn(),
      reviewedDebit,
    }),
  );
}

describe("formatUsdtExact", () => {
  it("keeps the units a cent-rounded amount would hide", () => {
    expect(formatUsdtExact(9_995_000)).toBe("9.995 USDT");
    expect(formatUsdtExact(9_999_999)).toBe("9.999999 USDT");
    expect(formatUsdtExact(10_000_000)).toBe("10.00 USDT");
  });
});

describe("lockedBelowReview", () => {
  it("flags a submarine that locks less than the review showed", () => {
    expect(lockedBelowReview(summary(), 10_000_000)).toBe(true);
  });

  it("stays quiet when the lock matches the review or nothing was reviewed", () => {
    expect(lockedBelowReview(summary({ expectedAmount: 10_000_000 }), 10_000_000)).toBe(false);
    expect(lockedBelowReview(summary(), undefined)).toBe(false);
  });

  it("ignores reverse and chain swaps", () => {
    expect(lockedBelowReview(summary({ kind: "reverse" }), 10_000_000)).toBe(false);
    expect(lockedBelowReview(summary({ kind: "chain" }), 10_000_000)).toBe(false);
  });
});

describe("MakerSwapProgress after a USDT hop's quote", () => {
  it("shows the exact USDT locked and notes it is under the review", () => {
    const markup = render(summary(), 10_000_000);
    expect(markup).toContain("9.995 USDT");
    expect(markup).toContain(">9.995 USDT<");
    expect(markup).toContain('data-testid="maker-swap-below-review"');
  });

  it("adds no note when the lock is what the review showed", () => {
    expect(render(summary({ expectedAmount: 10_000_000 }), 10_000_000)).not.toContain(
      "maker-swap-below-review",
    );
  });

  it("adds no note for a swap opened from the list", () => {
    expect(render(summary())).not.toContain("maker-swap-below-review");
  });
});
