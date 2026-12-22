import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { mapLightningNwcHistoryItem } from "@/components/activity/use-activity-data";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { MAX_LIGHTNING_NWC_SATS, parseLightningNwcSats } from "@/lib/transfers/lightning-nwc";
import {
  buildWithdrawExecutionPlan,
  executeWithdrawPlan,
} from "@/lib/transfers/withdraw-execution";

const root = resolve(import.meta.dirname, "../..");
const source = (path: string) => readFileSync(resolve(root, path), "utf8");
const paymentHash = "11".repeat(32);
const bolt11 = "payment-request-placeholder";

describe("Lightning transfer UI seam", () => {
  afterEach(() => vi.restoreAllMocks());

  it("accepts only strict positive whole safe sats at the exact msat boundary", () => {
    expect(parseLightningNwcSats("1")).toBe(1);
    expect(parseLightningNwcSats(String(MAX_LIGHTNING_NWC_SATS))).toBe(MAX_LIGHTNING_NWC_SATS);
    expect(() => parseLightningNwcSats("0")).toThrow("positive whole satoshi");
    expect(() => parseLightningNwcSats("1.001")).toThrow("positive whole satoshi");
    expect(() => parseLightningNwcSats(String(MAX_LIGHTNING_NWC_SATS + 1))).toThrow("safe amount");
  });

  it("routes a selected Lightning BOLT11 through its real background action", async () => {
    const pay = vi.spyOn(backgroundApi, "lightningNwcPayInvoice").mockResolvedValue({
      paymentHash,
      amountMsat: "21000",
      amountSats: "21",
      feeMsat: "1000",
      feeSats: "1",
      status: "succeeded",
      settledAtUnixSeconds: 1_700_000_000,
      // A compromised/mis-typed popup mock must not put this in general UI state.
      preimage: "22".repeat(32),
    } as never);
    const genericPay = vi.spyOn(backgroundApi, "sendPayment");

    const plan = buildWithdrawExecutionPlan({
      addressType: "lightning",
      destination: bolt11,
      selectedAssetId: "BTC",
      enteredBtcAmountSats: 21,
      enteredAssetAmountRaw: 21,
      feeRate: 1,
      route: null,
      decodedLnInvoice: {
        paymentHash,
        amount: 21,
        amountMsat: 21_000,
        expiresAt: 1_800_000_000,
        destination: "",
      },
      decodedRgbInvoice: null,
      witnessAmountSat: 1_200,
      donation: false,
      lightningNwc: { requestId: "withdraw-test-1" },
    });

    expect(plan).toEqual({
      kind: "lightning-nwc",
      bolt11,
      requestId: "withdraw-test-1",
      paymentHash,
    });

    const result = await executeWithdrawPlan(plan);

    expect(pay).toHaveBeenCalledWith({ bolt11, requestId: "withdraw-test-1" });
    expect(genericPay).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: "confirmed", paymentProtocol: undefined });
    expect(JSON.stringify(result)).not.toContain("22".repeat(32));
  });

  it("fails closed on a pending provider outcome so the UI cannot report success", async () => {
    vi.spyOn(backgroundApi, "lightningNwcPayInvoice").mockResolvedValue({
      paymentHash,
      amountMsat: "21000",
      amountSats: "21",
      status: "pending",
    });

    await expect(
      executeWithdrawPlan({
        kind: "lightning-nwc",
        bolt11,
        requestId: "withdraw-ambiguous-1",
        paymentHash,
      }),
    ).rejects.toMatchObject({ ambiguous: true, retryable: false, paymentHash });
  });

  it("maps sanitized incoming and outgoing NWC history into the shared Activity model", () => {
    expect(
      mapLightningNwcHistoryItem({
        direction: "incoming",
        paymentHash,
        amountMsat: "21001",
        amountSats: "21.001",
        description: "Lightning deposit",
        status: "paid",
        createdAtUnixSeconds: 1_700_000_000,
        expiresAtUnixSeconds: 1_700_003_600,
        settledAtUnixSeconds: 1_700_000_100,
      }),
    ).toMatchObject({
      id: `lightning-nwc-incoming-${paymentHash}`,
      type: "receive",
      status: "confirmed",
      amount: "21.001",
      rawSats: undefined,
      layer: "LN",
      paymentHash,
      kind: "Lightning deposit",
    });

    expect(
      mapLightningNwcHistoryItem({
        direction: "outgoing",
        paymentHash,
        amountMsat: "21000",
        amountSats: "21",
        feeMsat: "1000",
        feeSats: "1",
        status: "failed",
        failureReason: "No route",
        createdAtUnixSeconds: 1_700_000_000,
      }),
    ).toMatchObject({
      type: "send",
      status: "failed",
      amount: "21",
      rawSats: 21n,
      kind: "Lightning payment",
    });
    expect(
      mapLightningNwcHistoryItem({
        direction: "outgoing",
        paymentHash,
        amountMsat: "21000",
        amountSats: "21",
        status: "succeeded",
        preimage: "cd".repeat(32),
      }),
    ).toMatchObject({ status: "confirmed", preimage: "cd".repeat(32) });
  });

  it("mounts the deposit/withdraw rails on the shared screens and calls real background APIs", () => {
    expect(existsSync(resolve(root, "src/components/deposit/LightningNwcDeposit.tsx"))).toBe(true);

    const deposit = source("src/components/Deposit.tsx");
    const depositPanel = source("src/components/deposit/LightningNwcDeposit.tsx");
    const withdraw = source("src/components/Withdraw.tsx");
    const execution = source("src/hooks/use-withdraw-execution.ts");
    const activity = source("src/components/activity/use-activity-data.ts");

    expect(deposit).toContain("lightningNwcGetStatus");
    expect(depositPanel).toContain("lightningNwcCreateInvoice");
    expect(depositPanel).toContain("lightningNwcLookupInvoice");
    expect(depositPanel).toContain("setAmount(event.target.value)");
    expect(depositPanel).not.toContain('replace(/\\D/g, "")');
    expect(withdraw).toContain("Lightning");
    expect(execution).toContain("lightningNwc");
    expect(activity).toContain("lightningNwcListHistory");
    expect(depositPanel).not.toMatch(/localStorage|chrome\.storage|preimage/i);
  });
});
