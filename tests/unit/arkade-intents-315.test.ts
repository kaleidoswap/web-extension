import { describe, expect, it } from "vitest";
import { buildArkadeIntentsActivity } from "@/components/activity/arkade-intents-activity";
import type { ArkadeIntentsSwapView } from "@/background/arkade-intents-swaps";

describe("Arkade Intents #315 — activity visibility for ambiguously funded sends", () => {
  const basePrepared: ArkadeIntentsSwapView = {
    id: "rfq-ambiguous-1",
    direction: "send",
    phase: "prepared",
    createdAt: 1_700_000_000,
    fromAmountSats: 25_000,
    toAmountSats: 24_500,
    feeSats: 500,
  };

  it("hides prepared sends that never attempted funding", () => {
    expect(buildArkadeIntentsActivity([basePrepared])).toHaveLength(0);
  });

  it("shows prepared sends where funding was attempted (#165)", () => {
    const items = buildArkadeIntentsActivity([{ ...basePrepared, fundingAttempted: true }]);
    expect(items).toHaveLength(1);
    expect(items[0]?.status).toBe("pending");
  });
});
