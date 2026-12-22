import { describe, expect, it, vi } from "vitest";

const fundArkadeIntentsSend = vi.hoisted(() => vi.fn());
vi.mock("@/lib/runtime/background-api-protocol", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/runtime/background-api-protocol")>()),
  fundArkadeIntentsSend,
}));

/**
 * Which corridor an Arkade → Lightning payment takes.
 *
 * Intents or nothing: a payment the corridor cannot
 * quote is refused with a reason the user can act on — never rerouted through
 * a path nobody prices or monitors.
 */

import {
  buildWithdrawExecutionPlan,
  executeWithdrawPlan,
} from "@/lib/transfers/withdraw-execution";

const INVOICE = "lnbcrt150u1pexample";

const base = {
  addressType: "lightning" as const,
  destination: INVOICE,
  selectedAssetId: "BTC",
  enteredBtcAmountSats: 15_000,
  enteredAssetAmountRaw: 0,
  feeRate: 1,
  route: { account: "ARKADE", protocol: "ARKADE" } as never,
  decodedLnInvoice: { amountMsat: 15_000_000, paymentHash: "ab".repeat(32) } as never,
  witnessAmountSat: 0,
  donation: false,
};

const quote = {
  rfqId: "rfq-1",
  fundAmountSats: 15_150,
  invoiceAmountSats: 15_000,
  feeSats: 150,
  validUntil: 9_999_999_999,
  solverPubkey: "cd".repeat(32),
};

describe("arkade lightning route selection", () => {
  it("takes the Intents corridor when it quoted, carrying only the id", () => {
    const plan = buildWithdrawExecutionPlan({ ...base, arkadeIntentsQuote: quote });
    expect(plan).toEqual({
      kind: "arkade-intents-lightning",
      rfqId: "rfq-1",
      fundAmountSats: 15_150,
      invoiceAmountSats: 15_000,
      feeSats: 150,
    });
    // The address never crosses into the plan: execution funds what the
    // background derived, not something a caller supplied.
    expect(JSON.stringify(plan)).not.toContain("tark1");
  });

  it("refuses the payment when no solver quoted, rather than falling back", () => {
    // With a provider choice per network — ours, Ark
    // Labs', or none — a fallback would route around that choice and keep an
    // unpriced, unmonitored path alive.
    expect(() => buildWithdrawExecutionPlan({ ...base, arkadeIntentsQuote: null })).toThrow(
      /No Intents solver is available/,
    );
  });

  it("leaves other accounts alone even with a quote in hand", () => {
    const spark = { ...base, route: { account: "SPARK", protocol: "SPARK" } as never };
    const plan = buildWithdrawExecutionPlan({ ...spark, arkadeIntentsQuote: quote });
    expect(plan).toMatchObject({ kind: "lightning", protocol: "SPARK" });
  });

  it("reports a funded lockup as a swap to follow, not a confirmed payment", async () => {
    // Funding moves the sats into the lockup; whether the invoice gets paid
    // is the solver's move, which the swap screen tracks.
    fundArkadeIntentsSend.mockResolvedValue({
      rfqId: "rfq-1",
      fundingTxid: "ee".repeat(32),
      fundAmountSats: 15_150,
    });
    const plan = buildWithdrawExecutionPlan({ ...base, arkadeIntentsQuote: quote });
    const result = await executeWithdrawPlan(plan);
    expect(fundArkadeIntentsSend).toHaveBeenCalledWith("rfq-1");
    expect(result).toMatchObject({ status: "swap-funded", swapId: "rfq-1" });
    expect(result).not.toHaveProperty("successTitle");
  });
});
