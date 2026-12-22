import { describe, expect, it } from "vitest";
import { mapRefundError, REFUND_ERROR_STRINGS } from "@/lib/intents/refund-error-mapping";

describe("mapRefundError", () => {
  it("maps raw phase funded to still_funded", () => {
    const copy = mapRefundError({ phase: "funded" });
    expect(copy.cause).toBe("still_funded");
    expect(copy.causeDetail).toMatch(/funded/i);
    expect(copy.fundsSafe).toBe(true);
  });

  it("maps not_yet outcome", () => {
    expect(mapRefundError({ outcomeKind: "not_yet" }).cause).toBe("not_yet");
  });

  it("maps recover outcome", () => {
    expect(mapRefundError({ outcomeKind: "recover" }).cause).toBe("needs_recovery");
  });

  it("maps pending", () => {
    expect(mapRefundError({ outcomeKind: "pending" }).cause).toBe("pending");
  });

  it("maps settled", () => {
    expect(mapRefundError({ outcomeKind: "settled" }).cause).toBe("settled");
  });

  it("falls back to unknown", () => {
    expect(mapRefundError({ message: "weird" }).cause).toBe("unknown");
  });

  it("exposes i18n strings", () => {
    expect(REFUND_ERROR_STRINGS).toContain("Unable to refund now");
  });
});
