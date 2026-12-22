import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearStorage } from "./setup";
import {
  assertBitcoinOnlyInvoice,
  awaitPaymentSettlement,
  executeSiteLightningPayment,
  invoiceRgbAsset,
  lightningFeeCapSats,
  MAX_AUTOMATIC_PAYMENT_FEE_SATS,
  PAYMENT_PENDING_MESSAGE,
  reserveLightningSpend,
} from "@/background/site-lightning-payment";
import { getOriginPermission, setSpendingAllowance } from "@/background/permission-store";
import type { PaymentResult } from "@/protocols/types/base";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { makeBolt11 } from "../helpers/bolt11-fixture";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";

const SCOPE = "https://shop.example";
const INVOICE = makeBolt11({ amount: "210n" });
const ASSET_ID = "rgb:2dkSTbr-jFhznbPmo-TQafzswCN-av4gTsJjX-ttx6CNou5-M98k8Zd";
const noSleep = { sleep: async () => {} };

function manager(overrides: Record<string, unknown> = {}) {
  const adapter = { listPayments: vi.fn().mockResolvedValue([]), ...overrides };
  const getPaymentStatus = vi.fn().mockResolvedValue({ paymentHash: "h", status: "pending" });
  const m = {
    decodeInvoice: vi.fn().mockResolvedValue({}),
    getPaymentStatus,
    getActiveAdapter: () => adapter,
  } as unknown as ProtocolManager & { getPaymentStatus: typeof getPaymentStatus };
  return { adapter, manager: m };
}

function payment(overrides: Partial<PaymentResult> = {}): PaymentResult {
  return { paymentHash: "h", amount: 21, fee: 0, status: "pending", timestamp: 0, ...overrides };
}

describe("invoices that carry an RGB asset", () => {
  it.each([
    [{ asset_id: ASSET_ID }, ASSET_ID],
    [{ assetId: ASSET_ID }, ASSET_ID],
    [{ asset: ASSET_ID }, ASSET_ID],
    [{ asset_amount: 5 }, true],
    [{ assetAmount: 5 }, true],
  ])("detects %o", (fields, expected) => {
    expect(invoiceRgbAsset({ amount: 21, ...fields })).toBe(expected);
  });

  it("ignores Bitcoin-only decodes", () => {
    expect(invoiceRgbAsset({ amount: 21, paymentHash: "h" })).toBeUndefined();
    expect(invoiceRgbAsset({ asset: "BTC", asset_id: "", asset_amount: 0 })).toBeUndefined();
    expect(() => assertBitcoinOnlyInvoice({ amount: 21 })).not.toThrow();
  });

  it("refuses an asset invoice and names the RGB payment method", () => {
    expect(() => assertBitcoinOnlyInvoice({ asset_id: ASSET_ID })).toThrow(
      expect.objectContaining({
        code: "METHOD_NOT_SUPPORTED",
        message: expect.stringContaining("window.rgb.payLnInvoice()"),
      }),
    );
  });
});

describe("routing fee caps", () => {
  beforeEach(() => clearStorage());

  it("caps only Lightning invoices paid from Spark", () => {
    expect(lightningFeeCapSats({ protocol: "SPARK", invoice: INVOICE })).toBe(
      MAX_AUTOMATIC_PAYMENT_FEE_SATS,
    );
    expect(lightningFeeCapSats({ protocol: "SPARK", keysend: true })).toBeUndefined();
    expect(lightningFeeCapSats({ protocol: "RGB_LN", invoice: INVOICE })).toBeUndefined();
    expect(lightningFeeCapSats({ protocol: "BARK", invoice: INVOICE })).toBeUndefined();
    expect(lightningFeeCapSats({ protocol: "SPARK", invoice: "sp1qxyz" })).toBeUndefined();
  });

  it("reserves the principal plus the fee cap", async () => {
    await setSpendingAllowance(SCOPE, "BTC", 2_000);
    const reservation = await reserveLightningSpend(SCOPE, 21, 1_000);
    expect(reservation).toMatchObject({ reserved: true, feeCapSats: 1_000, remaining: 979 });
    expect((await getOriginPermission(SCOPE))?.allowances?.BTC.spent).toBe(1_021);
  });

  it("reserves nothing without an enforceable cap, but reports the budget", async () => {
    await setSpendingAllowance(SCOPE, "BTC", 2_000);
    const reservation = await reserveLightningSpend(SCOPE, 21, undefined);
    expect(reservation).toMatchObject({ reserved: false, hasAllowance: true, remaining: 2_000 });
    expect((await getOriginPermission(SCOPE))?.allowances?.BTC.spent).toBe(0);
  });
});

describe("awaitPaymentSettlement", () => {
  it("settles a confirmed payment with its preimage at once", async () => {
    const { manager: m } = manager();
    await expect(
      awaitPaymentSettlement(m, payment({ status: "confirmed", preimage: "ab".repeat(32) }), {}),
    ).resolves.toEqual({ outcome: "settled", preimage: "ab".repeat(32), feePaidMsat: undefined });
    expect(m.getPaymentStatus).not.toHaveBeenCalled();
  });

  it("reports a failed payment without polling", async () => {
    const { manager: m } = manager();
    await expect(awaitPaymentSettlement(m, payment({ status: "failed" }), {})).resolves.toEqual({
      outcome: "failed",
    });
    expect(m.getPaymentStatus).not.toHaveBeenCalled();
  });

  it("polls a pending payment until it settles, then reads its preimage", async () => {
    const { manager: m } = manager({
      listPayments: vi.fn().mockResolvedValue({
        payments: [
          { payment_hash: "h", inbound: true, preimage: "00".repeat(32) },
          { payment_hash: "h", inbound: false, preimage: "cd".repeat(32) },
        ],
      }),
    });
    m.getPaymentStatus
      .mockResolvedValueOnce({ paymentHash: "h", status: "pending" })
      .mockResolvedValueOnce({ paymentHash: "h", status: "confirmed", fee: 2 });
    await expect(awaitPaymentSettlement(m, payment(), {}, noSleep)).resolves.toEqual({
      outcome: "settled",
      preimage: "cd".repeat(32),
      feePaidMsat: 2_000,
    });
    expect(m.getPaymentStatus).toHaveBeenCalledTimes(2);
  });

  it("reports a pending payment that fails while polled", async () => {
    const { manager: m } = manager();
    m.getPaymentStatus.mockResolvedValue({ paymentHash: "h", status: "failed", error: "no route" });
    await expect(awaitPaymentSettlement(m, payment(), {}, noSleep)).resolves.toEqual({
      outcome: "failed",
      reason: "no route",
    });
  });

  it("stays pending once the deadline passes", async () => {
    const { manager: m } = manager();
    let clock = 0;
    const result = await awaitPaymentSettlement(
      m,
      payment(),
      {},
      {
        timeoutMs: 10,
        pollMs: 4,
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
      },
    );
    expect(result).toEqual({ outcome: "pending" });
    expect(m.getPaymentStatus.mock.calls.length).toBeGreaterThan(1);
  });

  it("stops polling when the wallet cannot look the payment up", async () => {
    const { manager: m } = manager();
    m.getPaymentStatus.mockResolvedValue({ paymentHash: "h", status: "unknown" });
    await expect(awaitPaymentSettlement(m, payment(), {}, noSleep)).resolves.toEqual({
      outcome: "pending",
    });
    expect(m.getPaymentStatus).toHaveBeenCalledOnce();
  });

  it("settles only with a preimage that hashes to the invoice's payment hash", async () => {
    const preimage = "ab".repeat(32);
    const hash = bytesToHex(sha256(hexToBytes(preimage)));
    const { manager: m } = manager();
    for (const status of ["confirmed", "error"] as PaymentResult["status"][]) {
      await expect(
        awaitPaymentSettlement(
          m,
          payment({ status, preimage: "cd".repeat(32) }),
          { invoicePaymentHash: hash },
          { ...noSleep, timeoutMs: 0 },
        ),
      ).resolves.not.toMatchObject({ outcome: "settled" });
    }
    await expect(
      awaitPaymentSettlement(m, payment({ status: "error" as PaymentResult["status"], preimage }), {
        invoicePaymentHash: hash.toUpperCase(),
      }),
    ).resolves.toEqual({ outcome: "settled", preimage, feePaidMsat: undefined });
  });

  it("ignores a recovered preimage that does not match the payment hash", async () => {
    const hash = bytesToHex(sha256(hexToBytes("ab".repeat(32))));
    const { manager: m } = manager({
      listPayments: vi
        .fn()
        .mockResolvedValue([{ payment_hash: hash, inbound: false, preimage: "cd".repeat(32) }]),
    });
    await expect(
      awaitPaymentSettlement(m, payment({ paymentHash: hash, status: "confirmed" }), {}),
    ).resolves.toEqual({ outcome: "unproven" });
  });

  it("does not report a settled payment without a preimage as paid", async () => {
    const { manager: m } = manager();
    await expect(
      awaitPaymentSettlement(m, payment({ status: "confirmed", preimage: "" }), {}),
    ).resolves.toEqual({ outcome: "unproven" });
  });
});

describe("executeSiteLightningPayment", () => {
  beforeEach(() => clearStorage());

  async function reserved() {
    await setSpendingAllowance(SCOPE, "BTC", 2_000);
    return await reserveLightningSpend(SCOPE, 21, 1_000);
  }

  it("returns the reservation when the wallet reports a failed payment", async () => {
    const reservation = await reserved();
    const { manager: m } = manager();
    await expect(
      executeSiteLightningPayment({
        manager: m,
        scope: SCOPE,
        reservation,
        amountSats: 21,
        send: async () => payment({ status: "failed" }),
      }),
    ).rejects.toThrow("Lightning payment failed");
    expect((await getOriginPermission(SCOPE))?.allowances?.BTC.spent).toBe(0);
  });

  it("keeps the reservation and reports a payment still pending at the deadline", async () => {
    const reservation = await reserved();
    const { manager: m } = manager();
    await expect(
      executeSiteLightningPayment({
        manager: m,
        scope: SCOPE,
        reservation,
        amountSats: 21,
        send: async () => payment(),
        settlement: { timeoutMs: 0, ...noSleep },
      }),
    ).rejects.toThrow(PAYMENT_PENDING_MESSAGE);
    expect((await getOriginPermission(SCOPE))?.allowances?.BTC.spent).toBe(1_021);
  });

  it("returns a refused send's reservation", async () => {
    const reservation = await reserved();
    const { manager: m } = manager();
    const { PolicyError } = await import("@/protocols/types/base");
    await expect(
      executeSiteLightningPayment({
        manager: m,
        scope: SCOPE,
        reservation,
        amountSats: 21,
        send: async () => {
          throw new PolicyError("LIMIT", "Spend limit reached");
        },
      }),
    ).rejects.toThrow("Spend limit reached");
    expect((await getOriginPermission(SCOPE))?.allowances?.BTC.spent).toBe(0);
  });

  it("settles the reserved fee cap to the fee paid", async () => {
    const reservation = await reserved();
    const { manager: m } = manager();
    await expect(
      executeSiteLightningPayment({
        manager: m,
        scope: SCOPE,
        reservation,
        amountSats: 21,
        send: async () => payment({ status: "confirmed", preimage: "ab".repeat(32), fee: 4 }),
      }),
    ).resolves.toMatchObject({ preimage: "ab".repeat(32), fee: 4, status: "confirmed" });
    expect((await getOriginPermission(SCOPE))?.allowances?.BTC.spent).toBe(25);
  });
});
