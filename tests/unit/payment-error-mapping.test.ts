import { describe, expect, it } from "vitest";
import { mapPaymentError, PAYMENT_ERROR_STRINGS } from "@/lib/transfers/payment-error-mapping";

describe("mapPaymentError", () => {
  it("maps FAILURE_NO_ROUTE code", () => {
    const copy = mapPaymentError({ code: "FAILURE_NO_ROUTE", message: "boom" });
    expect(copy.kind).toBe("no_route");
    expect(copy.fundsSafe).toBe(true);
    expect(copy.headline).toMatch(/No route/i);
  });

  it("maps no_route message variants", () => {
    for (const msg of [
      "no_route",
      "No route found",
      "unable to find a path",
      "TemporaryChannelFailure",
      "insufficient liquidity on path",
    ]) {
      expect(mapPaymentError(new Error(msg)).kind, msg).toBe("no_route");
    }
  });

  it("maps insufficient balance", () => {
    expect(mapPaymentError(new Error("Insufficient balance")).kind).toBe("insufficient_balance");
  });

  it("maps invoice expired", () => {
    expect(mapPaymentError(new Error("Invoice expired")).kind).toBe("invoice_expired");
  });

  it("maps timeout", () => {
    expect(mapPaymentError(new Error("Payment timed out")).kind).toBe("timeout");
  });

  it("maps cancel", () => {
    expect(mapPaymentError(new Error("Payment cancelled by user")).kind).toBe("cancelled");
  });

  it("falls back to unknown", () => {
    expect(mapPaymentError(new Error("weird boom")).kind).toBe("unknown");
  });

  it("exposes i18n-registerable strings", () => {
    expect(PAYMENT_ERROR_STRINGS.length).toBeGreaterThan(5);
    expect(PAYMENT_ERROR_STRINGS).toContain("No route to destination");
  });
});
