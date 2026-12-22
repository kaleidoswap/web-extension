import { describe, expect, it, vi, beforeEach } from "vitest";
import type { UnifiedTransaction } from "@/protocols/types/base";
import { enrichSparkLightningTransactions } from "@/protocols/base/LazyProtocolAdapters";
import { mapSparkActivityItem } from "@/components/activity/use-activity-data";
import { executeWithdrawPlan } from "@/lib/transfers/withdraw-execution";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";

vi.mock("@/lib/runtime/background-api-protocol", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/runtime/background-api-protocol")>();
  return {
    ...actual,
    sendPayment: vi.fn(),
  };
});

const SAMPLE_HASH = "aa".repeat(32);
const SAMPLE_PREIMAGE = "bb".repeat(32);
const SPARK_TRANSFER_ID = "01a17876-e512-e342-0000-4f804fe50001";
const SPARK_SEND_REQUEST_ID = "SparkLightningSendRequest:01a17876-e512-e342-0000-be41bf7124ed";

function makeSparkTx(overrides: Partial<UnifiedTransaction> = {}): UnifiedTransaction {
  return {
    id: SPARK_TRANSFER_ID,
    type: "send",
    status: "confirmed",
    amount: 2000,
    amountDisplay: "2000",
    timestamp: 1_700_000_000_000,
    asset: {
      id: "BTC",
      ticker: "BTC",
      name: "Bitcoin",
      precision: 8,
      protocol: "SPARK",
      layer: "SPARK_SPARK",
      balance: { total: 0, available: 0, pending: 0, totalDisplay: "0", availableDisplay: "0" },
      capabilities: {
        canSend: true,
        canReceive: true,
        canSwap: false,
        supportsLightning: true,
        supportsOnchain: true,
      },
    },
    protocolData: { type: "PREIMAGE_SWAP" },
    ...overrides,
  };
}

describe("Spark Lightning preimage and payment hash", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("enriches matching Spark BTC transfers with paymentHash, preimage, and fee", () => {
    const plainTransfer = makeSparkTx({ id: "plain-spark-transfer-id" });
    const lightningTransfer = makeSparkTx();

    const enriched = enrichSparkLightningTransactions(
      [lightningTransfer, plainTransfer],
      [
        {
          kind: "send",
          requestId: SPARK_SEND_REQUEST_ID,
          invoice: "",
          paymentHash: SAMPLE_HASH,
          state: "settled",
          preimage: SAMPLE_PREIMAGE,
          feeMsat: 2500,
          transferId: SPARK_TRANSFER_ID,
        },
      ],
    );

    expect(enriched[0].fee).toBe(3);
    expect(enriched[0].protocolData).toMatchObject({
      type: "PREIMAGE_SWAP",
      paymentHash: SAMPLE_HASH,
      preimage: SAMPLE_PREIMAGE,
    });
    expect(enriched[1]).toEqual(plainTransfer);
  });

  it("maps enriched Spark Lightning sends to ActivityItem with real paymentHash and preimage", () => {
    const item = mapSparkActivityItem(
      makeSparkTx({
        fee: 3,
        protocolData: {
          type: "PREIMAGE_SWAP",
          paymentHash: SAMPLE_HASH,
          preimage: SAMPLE_PREIMAGE,
        },
      }),
      {},
    );

    expect(item).not.toBeNull();
    expect(item?.txid).toBe(SAMPLE_HASH);
    expect(item?.paymentHash).toBe(SAMPLE_HASH);
    expect(item?.preimage).toBe(SAMPLE_PREIMAGE);
    expect(item?.fee).toBe(3);

    // Pending sends and receives must not expose a preimage as proof of payment
    const pendingItem = mapSparkActivityItem(
      makeSparkTx({
        status: "pending",
        protocolData: { paymentHash: SAMPLE_HASH, preimage: SAMPLE_PREIMAGE },
      }),
      {},
    );
    expect(pendingItem?.preimage).toBeUndefined();

    const receiveItem = mapSparkActivityItem(
      makeSparkTx({
        type: "receive",
        protocolData: { paymentHash: SAMPLE_HASH, preimage: SAMPLE_PREIMAGE },
      }),
      {},
    );
    expect(receiveItem?.preimage).toBeUndefined();
  });

  it("replaces SparkLightningSendRequest id with real BOLT11 paymentHash in txResult while preserving polling id", async () => {
    const sendPaymentMock = vi.mocked(backgroundApi.sendPayment);

    sendPaymentMock.mockResolvedValueOnce({
      paymentHash: SPARK_SEND_REQUEST_ID,
      preimage: SAMPLE_PREIMAGE,
      amount: 2000,
      fee: 2,
      status: "confirmed",
      timestamp: Date.now(),
    });

    const confirmed = await executeWithdrawPlan({
      kind: "lightning",
      protocol: "SPARK",
      paymentRequest: { invoice: "lntbs20u1..." },
      paymentHash: SAMPLE_HASH,
    });

    expect(confirmed.status).toBe("confirmed");
    expect((confirmed.txResult as { paymentHash?: string }).paymentHash).toBe(SAMPLE_HASH);

    sendPaymentMock.mockResolvedValueOnce({
      paymentHash: SPARK_SEND_REQUEST_ID,
      amount: 2000,
      fee: 2,
      status: "pending",
      timestamp: Date.now(),
    });

    const pending = await executeWithdrawPlan({
      kind: "lightning",
      protocol: "SPARK",
      paymentRequest: { invoice: "lntbs20u1..." },
      paymentHash: SAMPLE_HASH,
    });

    expect(pending.status).toBe("pending");
    if (pending.status === "pending") {
      // Polling must still receive the Spark request id for getPaymentStatus
      expect(pending.paymentHash).toBe(SPARK_SEND_REQUEST_ID);
      // Displayed txResult uses the real BOLT11 payment hash
      expect((pending.txResult as { paymentHash?: string }).paymentHash).toBe(SAMPLE_HASH);
    }
  });
});
