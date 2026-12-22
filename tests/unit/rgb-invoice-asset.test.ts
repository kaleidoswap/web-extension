import { describe, expect, it } from "vitest";
import { rgbInvoiceAssetMismatch } from "@/lib/transfers/invoice-decode";
import { resolveWithdrawRgbInvoiceState } from "@/lib/transfers/withdraw-execution";
import { isPositiveReceiveAmount, validateNumberInput } from "@/components/deposit/amount-helpers";
import { getEnteredDepositAmount } from "@/hooks/deposit/generation-context";
import { buildDepositGenerationPlan } from "@/lib/transfers/deposit-execution";
import { rgbRequestAmountInput } from "@/lib/transfers/rgb-requests";

describe("RGB invoice asset identity", () => {
  it("rejects a different contract, even with an identical ticker", () => {
    expect(rgbInvoiceAssetMismatch("rgb:other", "rgb:selected")).toBe(true);
    expect(rgbInvoiceAssetMismatch("rgb:selected", "rgb:selected")).toBe(false);
  });
  it("accepts asset-less invoices and preserves the selected asset", () => {
    expect(rgbInvoiceAssetMismatch(null, "rgb:selected")).toBe(false);
    expect(rgbInvoiceAssetMismatch(undefined, "rgb:selected")).toBe(false);
    const state = resolveWithdrawRgbInvoiceState({
      invoice: {},
      witnessAmountSat: 0,
      selectedAssetId: "rgb:selected",
      assets: [
        { asset_id: "rgb:other", ticker: "RGB", precision: 0 },
        { asset_id: "rgb:selected", ticker: "RGB", precision: 0 },
      ],
    });
    expect(state.selectedAssetId).toBe("rgb:selected");
  });
});

it("fixed receive amounts must be finite and greater than zero", () => {
  for (const value of ["", "0", "-1", ".", "Infinity", "NaN", "1e-8", "1E+3"])
    expect(isPositiveReceiveAmount(value)).toBe(false);
  for (const value of ["0.01", "1", "1,000"]) expect(isPositiveReceiveAmount(value)).toBe(true);
});

describe("customizing RGB requests", () => {
  const asset = { asset_id: "rgb:example", ticker: "T", precision: 8 };
  function plan(amount: string) {
    const result = buildDepositGenerationPlan({
      network: "onchain",
      assetId: asset.asset_id,
      walletChoice: "RGB_L1",
      arkSubMode: "ark",
      amountRaw: getEnteredDepositAmount(amount, asset),
      usePrivacy: true,
      accounts: {
        RGB_L1: true,
        RGB: false,
        SPARK: false,
        ARKADE: false,
        LIQUID: false,
        BARK: false,
      },
    });
    if (result.kind !== "rgb-onchain") throw new Error("expected an RGB request");
    return result.request;
  }

  it("preserves one base unit from customization through invoice generation", () => {
    const text = rgbRequestAmountInput({ amount: 1, precision: 8 });
    expect(text).toBe("0.00000001");
    expect(plan(text).assignment).toEqual({ type: "Fungible", value: 1 });
  });

  it("preserves an intentionally blank request", () => {
    const text = rgbRequestAmountInput({ amount: null, precision: 8 });
    expect(text).toBe("");
    expect(plan(text).assignment).toBeUndefined();
  });

  it.each(["1e-8", "1E+3", "0", "0.000000001"])("refuses a fixed amount of %s", (text) => {
    expect(() => plan(text)).toThrow("Invalid amount");
    expect(() => plan(validateNumberInput(text, 8))).toThrow("Invalid amount");
  });
});
