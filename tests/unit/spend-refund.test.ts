import { SparkValidationError } from "@buildonspark/spark-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearStorage } from "./setup";
import {
  invoicePaymentStatusLookup,
  isProvablyNotSent,
  releaseSpendIfNotSent,
} from "@/background/spend-refund";
import {
  getOriginPermission,
  type AllowanceWindow,
  reserveSpend,
  setSpendingAllowance,
} from "@/background/permission-store";
import { PolicyError, ProtocolError } from "@/protocols/types/base";

const ORIGIN = "https://pay.example";

describe("isProvablyNotSent", () => {
  it.each([
    ["policy rejection", new PolicyError("DENIED", "over limit")],
    ["insufficient balance", new ProtocolError("x", "SPARK", "INSUFFICIENT_BALANCE")],
    ["validation", new ProtocolError("x", "SPARK", "VALIDATION_ERROR")],
    ["unsupported", new ProtocolError("x", "SPARK", "NOT_SUPPORTED")],
    ["insufficient funds text", new Error("Insufficient funds")],
  ])("treats %s as pre-send", (_label, error) => {
    expect(isProvablyNotSent(error)).toBe(true);
  });

  it.each([
    ["timeout", new Error("request timed out")],
    ["network drop", new Error("Failed to fetch")],
    ["connection code", new ProtocolError("Insufficient funds", "SPARK", "CONNECTION_ERROR")],
    ["unknown failure", new Error("Lightning payment failed")],
    ["non-error", "boom"],
  ])("treats %s as possibly sent", (_label, error) => {
    expect(isProvablyNotSent(error)).toBe(false);
  });
});

describe("releaseSpendIfNotSent", () => {
  let window: AllowanceWindow;
  beforeEach(async () => {
    clearStorage();
    await setSpendingAllowance(ORIGIN, "BTC", 100);
    const reservation = await reserveSpend(ORIGIN, "BTC", 40);
    if (!reservation.reserved) throw new Error("Expected an allowance reservation");
    window = reservation;
  });

  const spent = async () => (await getOriginPermission(ORIGIN))?.allowances?.BTC?.spent;

  it("refunds a pre-send failure without a lookup", async () => {
    const lookup = vi.fn();
    const released = await releaseSpendIfNotSent({
      scope: ORIGIN,
      assetId: "BTC",
      amount: 40,
      window,
      error: new PolicyError("DENIED", "over limit"),
      lookupPaymentStatus: lookup,
    });
    expect(released).toBe(true);
    expect(lookup).not.toHaveBeenCalled();
    expect(await spent()).toBe(0);
  });

  it.each(["fee estimate", "the quote"])(
    "refunds a Spark fee cap rejected against %s",
    async (limit) => {
      const details = new SparkValidationError(`maxFeeSats does not cover ${limit}`, {
        field: "maxFeeSats",
        value: 1,
        expected: "2 sats",
      });
      const error = new ProtocolError(
        `Failed to send payment: ${details.message}`,
        "SPARK",
        "SEND_PAYMENT_ERROR",
        details,
      );
      const lookup = vi.fn();
      expect(details.message).toContain("[field: maxFeeSats,");
      await expect(
        releaseSpendIfNotSent({
          scope: ORIGIN,
          assetId: "BTC",
          amount: 40,
          window,
          error,
          lookupPaymentStatus: lookup,
        }),
      ).resolves.toBe(true);
      expect(lookup).not.toHaveBeenCalled();
      expect(await spent()).toBe(0);
    },
  );

  it("refunds an ambiguous failure only when the lookup confirms it failed", async () => {
    expect(
      await releaseSpendIfNotSent({
        scope: ORIGIN,
        assetId: "BTC",
        amount: 40,
        window,
        error: new Error("timeout"),
        lookupPaymentStatus: async () => ({ status: "pending" }),
      }),
    ).toBe(false);
    expect(await spent()).toBe(40);

    expect(
      await releaseSpendIfNotSent({
        scope: ORIGIN,
        assetId: "BTC",
        amount: 40,
        window,
        error: new Error("timeout"),
        lookupPaymentStatus: async () => ({ status: "failed" }),
      }),
    ).toBe(true);
    expect(await spent()).toBe(0);
  });

  it("keeps the reservation for an ambiguous failure with no lookup", async () => {
    expect(
      await releaseSpendIfNotSent({
        scope: ORIGIN,
        assetId: "BTC",
        amount: 40,
        window,
        error: new Error("network error"),
      }),
    ).toBe(false);
    expect(await spent()).toBe(40);
  });
});

describe("invoicePaymentStatusLookup", () => {
  it("uses the active adapter to distinguish a quote from a send with a funding marker", async () => {
    const invoice = "lnbc1mockinvoice";
    const paymentHash = "ab".repeat(32);
    const getPaymentStatus = vi.fn(async () => ({ status: "pending" as const, paymentHash }));
    const swap = { direction: "send", invoice };
    const listLightningSwaps = vi
      .fn()
      .mockResolvedValueOnce([{ ...swap, status: "quoted" }])
      .mockResolvedValueOnce([{ ...swap, status: "pending" }]);
    const manager = {
      decodeInvoice: vi.fn(),
      getPaymentStatus,
      getActiveAdapter: vi.fn(() => ({ listLightningSwaps })),
    } as unknown as Parameters<typeof invoicePaymentStatusLookup>[0];
    const lookup = invoicePaymentStatusLookup(manager, invoice, paymentHash);

    await expect(lookup()).resolves.toMatchObject({ status: "cancelled" });
    expect(getPaymentStatus).not.toHaveBeenCalled();
    await expect(lookup()).resolves.toMatchObject({ status: "pending" });
    expect(getPaymentStatus).toHaveBeenCalledWith(paymentHash);
  });
});
