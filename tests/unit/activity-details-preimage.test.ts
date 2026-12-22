import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ActivityDetailsPanel } from "@/components/activity/ActivityDetailsPanel";
import type { ActivityItem } from "@/components/activity/types";

const item: ActivityItem = {
  id: "payment-1",
  type: "send",
  source: "payment",
  asset: "BTC",
  assetTicker: "sats",
  assetPrecision: 0,
  amount: "21",
  status: "confirmed",
  txid: "ab".repeat(32),
  layer: "LN",
  paymentHash: "ab".repeat(32),
};

function render(overrides: Partial<ActivityItem>): string {
  return renderToStaticMarkup(
    createElement(ActivityDetailsPanel, {
      item: { ...item, ...overrides },
      copiedField: null,
      onCopy: () => {},
      formatBtcAmount: (sats) => String(sats),
    }),
  );
}

describe("ActivityDetailsPanel preimage", () => {
  it("shows a copyable preimage row for a paid Lightning invoice", () => {
    const html = render({ preimage: "cd".repeat(32) });
    expect(html).toContain("Preimage");
    expect(html).toContain("cdcdcdcd");
  });

  it("omits the row when there is no preimage", () => {
    expect(render({})).not.toContain("Preimage");
  });
});
