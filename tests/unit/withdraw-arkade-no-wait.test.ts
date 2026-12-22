import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/runtime/background-api-protocol", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/runtime/background-api-protocol")>()),
  arkOffboard: vi.fn(),
  sendPayment: vi.fn(),
  getPaymentStatus: vi.fn(),
}));

import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { executeWithdrawPlan } from "@/lib/transfers/withdraw-execution";

// Sending on-chain from Arkade: once the exit is broadcast the send is done.
// Its on-chain confirmation is Activity's job, not the Send screen's.
describe("Arkade → on-chain send", () => {
  beforeEach(() => vi.clearAllMocks());

  it("completes as soon as the exit is broadcast, without status polling", async () => {
    vi.mocked(backgroundApi.arkOffboard).mockResolvedValue({ txid: "ab".repeat(32) } as never);

    const result = await executeWithdrawPlan({
      kind: "arkade-offboard",
      address: "tb1qexampleaddress",
      amountSats: 12_345,
    });

    expect(backgroundApi.arkOffboard).toHaveBeenCalledWith("tb1qexampleaddress", 12_345);
    expect(result.status).toBe("confirmed");
    expect(result).not.toHaveProperty("paymentHash");
    expect(backgroundApi.getPaymentStatus).not.toHaveBeenCalled();
  });

  it("still surfaces a failed offboard as an error", async () => {
    vi.mocked(backgroundApi.arkOffboard).mockRejectedValue(new Error("round failed"));

    await expect(
      executeWithdrawPlan({
        kind: "arkade-offboard",
        address: "tb1qexampleaddress",
        amountSats: 1,
      }),
    ).rejects.toThrow("round failed");
  });
});

// Arkade to Arkade: the recipient holds the VTXO once the send resolves; round
// settlement is Activity's job too.
describe("Arkade → Arkade send", () => {
  beforeEach(() => vi.clearAllMocks());

  const plan = {
    kind: "arkade-transfer",
    protocol: "ARKADE",
    paymentRequest: { invoice: "bitcoin:?ark=tark1example", amount: 5_000 },
  } as const;

  it("completes once the send resolves, even when the adapter says pending", async () => {
    vi.mocked(backgroundApi.sendPayment).mockResolvedValue({
      paymentHash: "cd".repeat(32),
      status: "pending",
    } as never);

    const result = await executeWithdrawPlan(plan);

    expect(backgroundApi.sendPayment).toHaveBeenCalledWith(plan.paymentRequest, "ARKADE");
    expect(result.status).toBe("confirmed");
    expect(result).not.toHaveProperty("paymentHash");
    expect(backgroundApi.getPaymentStatus).not.toHaveBeenCalled();
  });

  it("still surfaces a failed send as an error", async () => {
    vi.mocked(backgroundApi.sendPayment).mockRejectedValue(new Error("insufficient VTXOs"));

    await expect(executeWithdrawPlan(plan)).rejects.toThrow("insufficient VTXOs");
  });
});
