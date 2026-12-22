/**
 * A corridor swap has to survive the trip into history intact: both legs, the
 * spread, and a direction. Neither leg is visible to any other activity
 * source, so if this mapping is wrong the swap is simply missing.
 */

import { describe, expect, it } from "vitest";

import { buildArkadeIntentsActivity } from "@/components/activity/arkade-intents-activity";
import type { ArkadeIntentsSwapView } from "@/lib/runtime/background-api-protocol";

function swap(over: Partial<ArkadeIntentsSwapView> = {}): ArkadeIntentsSwapView {
  return {
    id: "rfq-1",
    direction: "send",
    phase: "settled",
    createdAt: 1_760_000_000,
    fromAmountSats: 10_100,
    toAmountSats: 10_000,
    feeSats: 100,
    ...over,
  };
}

describe("arkade intents activity", () => {
  it("shows a send as outbound from the Arkade leg, with the far leg named", () => {
    const [item] = buildArkadeIntentsActivity([swap({ resolvedTxid: "abc" })]);

    expect(item?.direction).toBe("outbound");
    expect(item?.layer).toBe("Arkade");
    // The near leg is what left the wallet — not the invoice amount.
    expect(item?.rawSats).toBe(10_100);
    expect(item?.from).toContain("on Arkade");
    expect(item?.to).toContain("on Lightning");
    expect(item?.fee).toBe(100);
    expect(item?.txid).toBe("abc");
    expect(item?.status).toBe("confirmed");
  });

  it("shows a receive as inbound, crediting what landed rather than what was paid", () => {
    const [item] = buildArkadeIntentsActivity([swap({ direction: "receive" })]);

    expect(item?.direction).toBe("inbound");
    // The payer sent 10,100; 10,000 is what reached the balance.
    expect(item?.rawSats).toBe(10_000);
    expect(item?.to).toContain("on Arkade");
  });

  it("does not present a refund as a completed swap, and leaves never-funded quotes out", () => {
    // A refund is its own neutral status ("Refunded"), never "Failed" and
    // never "Confirmed"; a never-funded quote moved no money, so it is not history.
    const [refunded] = buildArkadeIntentsActivity([swap({ phase: "refunded" })]);
    expect(refunded?.status).toBe("refunded");
    expect(refunded?.label).toBe("Refunded");
    expect(buildArkadeIntentsActivity([swap({ phase: "cancelled" })])).toEqual([]);
    // Still open: money is committed and the outcome is unknown.
    expect(buildArkadeIntentsActivity([swap({ phase: "funded" })])[0]?.status).toBe("pending");
    expect(buildArkadeIntentsActivity([swap({ phase: "needs_recovery" })])[0]?.status).toBe(
      "pending",
    );
  });

  it("falls back from the settling txid to the funding one while still open", () => {
    const [item] = buildArkadeIntentsActivity([
      swap({ phase: "funded", fundingTxid: "funding-tx" }),
    ]);
    expect(item?.txid).toBe("funding-tx");
  });

  it("says why a swap ended the way it did", () => {
    expect(buildArkadeIntentsActivity([swap({ phase: "refunded" })])[0]?.kind).toContain(
      "refunded",
    );
  });

  it("hides unpaid receive invoices and unfunded quotes from activity", () => {
    expect(
      buildArkadeIntentsActivity([
        swap({ direction: "receive", phase: "prepared" }),
        swap({ direction: "receive", phase: "funded", managerState: "pending" }),
        swap({ direction: "receive", phase: "funded" }),
        swap({ direction: "receive", phase: "failed" }),
        swap({ direction: "send", phase: "prepared" }),
      ]),
    ).toEqual([]);

    const [claiming] = buildArkadeIntentsActivity([
      swap({ direction: "receive", phase: "funded", managerState: "claimable" }),
    ]);
    expect(claiming?.status).toBe("pending");
    expect(claiming?.direction).toBe("inbound");
  });
});
