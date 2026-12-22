import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { SendReview } from "@/components/withdraw/SendReview";

const props = {
  isConfirming: false,
  isPollingStatus: false,
  onBack: vi.fn(),
  displayAmount: 21000,
  amount: "21000",
  selectedAssetId: "BTC",
  destination: "lnbc210u1p4jxxxxxxxxxxxxxxxxxxxxxxxxxxxxgpknsqfd",
  networkLabel: "Lightning",
  fee: { kind: "none" as const },
  feeRate: "",
  reviewLabels: {
    recipientReceives: "Recipient receives",
    estimatedNetworkFee: "Estimated network fee",
    totalDeducted: "Total deducted",
  },
  onConfirm: vi.fn(),
};

describe("Send review network logos", () => {
  it("shows the paying account's logo beside its name, not only text", () => {
    const markup = renderToStaticMarkup(
      createElement(SendReview, { ...props, routeAccount: "Spark" }),
    );
    expect(markup).toMatch(/data-testid="payment-review-from-account"[^>]*>[\s\S]*<img[^>]*src="[^"]+"/);
    expect(markup).toContain("Spark");
  });

  it("omits the paying-account line when it is the network itself", () => {
    const markup = renderToStaticMarkup(
      createElement(SendReview, { ...props, routeAccount: "Lightning" }),
    );
    expect(markup).not.toContain("payment-review-from-account");
  });
});
