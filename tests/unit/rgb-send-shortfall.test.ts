import { describe, expect, it, vi } from "vitest";
import type { RgbUnspent } from "@/lib/runtime/background-api-protocol";
import {
  isRgbSendFeeShortfall,
  resolveRgbSendShortfall,
  summarizeColorableSendCapacity,
} from "@/lib/transfers/rgb-send-shortfall";
import {
  isOperationExpiredError,
  pickAutoStartRgbRequest,
  type RgbReceiveRequest,
} from "@/lib/transfers/rgb-requests";

const ASSET_ID = "rgb:usdt-test-asset";

function colorableUtxo(
  outpoint: string,
  btcAmount: number,
  allocations: RgbUnspent["rgb_allocations"] = [],
  pendingBlinded = 0,
): RgbUnspent {
  return {
    utxo: { outpoint, btc_amount: btcAmount, colorable: true },
    rgb_allocations: allocations,
    pending_blinded: pendingBlinded,
  };
}

function vanillaUtxo(outpoint: string, btcAmount: number): RgbUnspent {
  return {
    utxo: { outpoint, btc_amount: btcAmount, colorable: false },
    rgb_allocations: [],
    pending_blinded: 0,
  };
}

describe("#331 RGB-L1 send fee shortfall resolution", () => {
  it("detects fee shortfall and offers a dry-run-verified lower fee rate (issue #331 case)", async () => {
    const unspents = [
      colorableUtxo("tx:0", 1200, [
        { asset_id: ASSET_ID, assignment: { Fungible: 1 }, settled: true },
      ]),
      colorableUtxo("tx:1", 1000),
      colorableUtxo("tx:2", 1000),
      vanillaUtxo("tx:3", 422),
    ];

    const dryRunAtFeeRate = vi.fn(async (rate: number) => {
      if (rate <= 3) return { feeSat: 678 };
      throw new Error("Insufficient allocations");
    });

    const remedy = await resolveRgbSendShortfall({
      unspents,
      vanillaSpendableSats: 422,
      assetId: ASSET_ID,
      requestedAmount: 1,
      feeRate: 16,
      dryRunAtFeeRate,
    });

    expect(remedy.kind).toBe("lower-fee-rate");
    if (remedy.kind === "lower-fee-rate") {
      expect(remedy.suggestedFeeRate).toBe(3);
      expect(remedy.suggestedFeeSat).toBe(678);
      expect(remedy.colorableSats).toBe(3200);
      expect(remedy.currentFeeRate).toBe(16);
    }
    expect(dryRunAtFeeRate).toHaveBeenCalledWith(3);
  });

  it("offers a single larger UTXO when no lower rate works and vanilla BTC can fund it", async () => {
    const unspents = [
      colorableUtxo("tx:0", 1000, [
        { asset_id: ASSET_ID, assignment: { Fungible: 10 }, settled: true },
      ]),
      vanillaUtxo("tx:1", 50_000),
    ];

    const remedy = await resolveRgbSendShortfall({
      unspents,
      vanillaSpendableSats: 50_000,
      assetId: ASSET_ID,
      requestedAmount: 10,
      feeRate: 10,
      witnessAmountSat: 2000,
      dryRunAtFeeRate: async () => {
        throw new Error("Insufficient allocations");
      },
    });

    expect(remedy.kind).toBe("create-larger-utxo");
    if (remedy.kind === "create-larger-utxo") {
      expect(remedy.recommendedUtxoSize).toBeGreaterThanOrEqual(3000);
      expect(remedy.colorableSats).toBe(1000);
    }
  });

  it("asks the user to deposit BTC when neither a lower rate nor vanilla BTC can cover the fee", async () => {
    const unspents = [
      colorableUtxo("tx:0", 546, [
        { asset_id: ASSET_ID, assignment: { Fungible: 10 }, settled: true },
      ]),
      vanillaUtxo("tx:1", 400),
    ];

    const remedy = await resolveRgbSendShortfall({
      unspents,
      vanillaSpendableSats: 400,
      assetId: ASSET_ID,
      requestedAmount: 10,
      feeRate: 16,
      dryRunAtFeeRate: async () => {
        throw new Error("Insufficient allocations");
      },
    });

    expect(remedy.kind).toBe("deposit-btc");
    if (remedy.kind === "deposit-btc") {
      expect(remedy.neededBtcSats).toBeGreaterThan(0);
    }
  });

  it("keeps needs-slot for a genuine lack of free colorable slots on a partial-balance send", async () => {
    const unspents = [
      colorableUtxo("tx:0", 50_000, [
        { asset_id: ASSET_ID, assignment: { Fungible: 100 }, settled: true },
      ]),
      vanillaUtxo("tx:1", 20_000),
    ];

    const capacity = summarizeColorableSendCapacity(unspents, ASSET_ID, 25);
    expect(capacity.isFullBalanceSend).toBe(false);
    expect(capacity.freeColorableCount).toBe(0);

    const check = isRgbSendFeeShortfall({
      colorableSats: capacity.colorableSats,
      inputCount: capacity.colorableInputCount,
      feeRate: 2,
      freeColorableCount: capacity.freeColorableCount,
      isFullBalanceSend: capacity.isFullBalanceSend,
    });
    expect(check.isFeeShortfall).toBe(false);

    const dryRunAtFeeRate = vi.fn();
    const remedy = await resolveRgbSendShortfall({
      unspents,
      vanillaSpendableSats: 20_000,
      assetId: ASSET_ID,
      requestedAmount: 25,
      feeRate: 2,
      dryRunAtFeeRate,
    });

    expect(remedy.kind).toBe("needs-slot");
    expect(dryRunAtFeeRate).not.toHaveBeenCalled();
  });
});

describe("#332 one-tap receive skips stuck/expired-operation requests", () => {
  const baseReq: RgbReceiveRequest = {
    recipientId: "req-1",
    invoice: "rgb:inv-1",
    assetId: null,
    amount: null,
    witness: false,
    createdAt: 100,
    expiresAt: 4_000_000_000,
    minConfirmations: 1,
    status: "waiting",
    archived: false,
  };

  it("skips a newer broken request and selects an older working one", () => {
    const olderWorking: RgbReceiveRequest = { ...baseReq, recipientId: "older", createdAt: 100 };
    const newerBroken: RgbReceiveRequest = {
      ...baseReq,
      recipientId: "newer",
      createdAt: 200,
      refreshError: "Transfer batch 4 could not be refreshed: Operation expired",
    };

    expect(pickAutoStartRgbRequest([olderWorking, newerBroken])?.recipientId).toBe("older");
  });

  it("returns undefined when the only open request has a refreshError (triggers creating a new invoice)", () => {
    const onlyBroken: RgbReceiveRequest = {
      ...baseReq,
      recipientId: "only",
      refreshError: "Transfer batch 9 could not be refreshed: Operation expired",
    };

    expect(pickAutoStartRgbRequest([onlyBroken])).toBeUndefined();
  });

  it("recognizes rgb-lib OperationExpired refresh errors", () => {
    expect(isOperationExpiredError("Transfer batch 7 could not be refreshed: Operation expired")).toBe(
      true,
    );
    expect(isOperationExpiredError("OperationExpired")).toBe(true);
    expect(isOperationExpiredError("NoConsignment")).toBe(false);
    expect(isOperationExpiredError(undefined)).toBe(false);
  });
});
