import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { WithdrawConfirmation } from "kaleido-ui";

describe("WithdrawConfirmation payment summary", () => {
  it("separates what the recipient receives, the estimate, and the BTC deduction", () => {
    const markup = renderToStaticMarkup(
      createElement(WithdrawConfirmation, {
        isConfirming: false,
        isPollingStatus: false,
        setShowConfirmation: vi.fn(),
        displayAmount: 1_000,
        selectedAssetId: "BTC",
        selectedAsset: { ticker: "BTC" },
        destination: "bc1qexample",
        networkLabel: "On-chain",
        estimatedFee: 250,
        feeRate: "medium",
        addressType: "bitcoin",
        decodedRgbInvoice: null,
        witnessAmountSat: 0,
        amount: "1000",
        reviewLabels: {
          recipientReceives: "Recipient receives",
          estimatedNetworkFee: "Estimated network fee",
          totalDeducted: "Total deducted",
        },
        handleConfirmSend: vi.fn(),
      }),
    );

    expect(markup).toContain("Recipient receives");
    expect(markup).toContain("1,000");
    expect(markup).toContain("Estimated network fee");
    expect(markup).toContain("~250 sats");
    expect(markup).toContain("Total deducted");
    expect(markup).toContain("1,250");
    expect(markup).toContain('data-testid="payment-review-total"');
  });
});
