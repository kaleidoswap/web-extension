import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { WithdrawConfirmation } from "kaleido-ui";

import { en } from "@/i18n/locales/en";
import {
  arkadeIntentsReviewAmounts,
  arkadeIntentsSolverLabelKey,
} from "@/lib/transfers/arkade-intents-review";

// The 700-sat quote Ark Labs' mainnet solver returned on 2026-09-23.
const QUOTE = {
  rfqId: "rfq-1",
  fundAmountSats: 709,
  invoiceAmountSats: 700,
  feeSats: 9,
  validUntil: 1_790_159_708,
  solverPubkey: "66".repeat(32),
};

describe("arkadeIntentsReviewAmounts", () => {
  it("reviews the quote, not the form", () => {
    expect(arkadeIntentsReviewAmounts(QUOTE, "Arkade solver")).toEqual({
      displayAmount: 700,
      amount: "700",
      estimatedFee: 9,
      feeIsExact: true,
      feeRate: "Arkade solver",
    });
  });

  it("totals to exactly what the lockup is funded with", () => {
    const review = arkadeIntentsReviewAmounts(QUOTE, "Arkade solver");
    const markup = renderToStaticMarkup(
      createElement(WithdrawConfirmation, {
        isConfirming: false,
        isPollingStatus: false,
        setShowConfirmation: vi.fn(),
        selectedAssetId: "BTC",
        selectedAsset: { ticker: "BTC" },
        destination: "lnbc7u1example",
        networkLabel: "Lightning",
        addressType: "lightning",
        decodedRgbInvoice: null,
        witnessAmountSat: 0,
        ...review,
        reviewLabels: {
          recipientReceives: "Recipient receives",
          estimatedNetworkFee: "Solver fee",
          totalDeducted: "Total deducted",
        },
        handleConfirmSend: vi.fn(),
      }),
    );

    expect(markup).toContain("Solver fee");
    expect(markup).toContain(">9 sats<");
    expect(markup).not.toContain("~9 sats");
    expect(markup).toContain("Arkade solver");
    expect(markup).toContain('data-testid="payment-review-total"');
    expect(markup).toContain(QUOTE.fundAmountSats.toLocaleString());
  });
});

describe("arkadeIntentsSolverLabelKey", () => {
  const label = (solver: Parameters<typeof arkadeIntentsSolverLabelKey>[0]) =>
    en.walletUx[
      arkadeIntentsSolverLabelKey(solver).replace("walletUx.", "") as keyof typeof en.walletUx
    ];

  it("names Ark Labs as a third party next to the spread", () => {
    expect(label("arkade-labs")).toBe("Ark Labs solver (third party)");
    const markup = renderToStaticMarkup(
      createElement(WithdrawConfirmation, {
        isConfirming: false,
        isPollingStatus: false,
        setShowConfirmation: vi.fn(),
        selectedAssetId: "BTC",
        selectedAsset: { ticker: "BTC" },
        destination: "lnbc7u1example",
        networkLabel: "Lightning",
        addressType: "lightning",
        decodedRgbInvoice: null,
        witnessAmountSat: 0,
        ...arkadeIntentsReviewAmounts(QUOTE, label("arkade-labs")),
        handleConfirmSend: vi.fn(),
      }),
    );
    expect(markup).toContain("Ark Labs solver (third party)");
  });

  it("keeps the plain label for our own solver", () => {
    expect(label("kaleidoswap")).toBe("Arkade solver");
  });

  it("says unknown when the solver could not be read, never ours", () => {
    expect(label("unknown")).toBe("Solver unknown (may be a third party)");
    expect(label(undefined)).toBe("Solver unknown (may be a third party)");
    expect(label("none")).toBe("Solver unknown (may be a third party)");
  });
});
