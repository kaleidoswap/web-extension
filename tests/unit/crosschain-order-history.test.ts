import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  loadCrossChainOrders,
  recordCrossChainOrder,
  type CrossChainOrderRecord,
} from "@/lib/crosschain-order-history";
import { clearStorage } from "./setup";

function makeRecord(overrides: Partial<CrossChainOrderRecord> = {}): CrossChainOrderRecord {
  return {
    orderId: "ord-1",
    status: "completed",
    direction: "withdraw",
    sourceChain: "spark",
    sourceAsset: "USDB",
    sourceKey: "USDB",
    destChain: "base",
    destToken: "USDC",
    destFamily: "evm",
    recipientAddress: "0xrecipient",
    completedAt: 1000,
    ...overrides,
  };
}

describe("crosschain-order-history", () => {
  beforeEach(() => clearStorage());
  afterEach(() => clearStorage());

  it("returns an empty list when nothing is stored", async () => {
    expect(await loadCrossChainOrders()).toEqual([]);
  });

  it("stores a record and reads it back", async () => {
    await recordCrossChainOrder(makeRecord());
    const out = await loadCrossChainOrders();
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ orderId: "ord-1", status: "completed", destToken: "USDC" });
  });

  it("puts the newest record first", async () => {
    await recordCrossChainOrder(makeRecord({ orderId: "old", completedAt: 1 }));
    await recordCrossChainOrder(makeRecord({ orderId: "new", completedAt: 2 }));
    const out = await loadCrossChainOrders();
    expect(out.map((r) => r.orderId)).toEqual(["new", "old"]);
  });

  it("is idempotent per orderId — re-recording replaces, never duplicates", async () => {
    await recordCrossChainOrder(makeRecord({ orderId: "ord-1", status: "processing" as never }));
    await recordCrossChainOrder(makeRecord({ orderId: "ord-1", status: "completed" }));
    const out = await loadCrossChainOrders();
    expect(out).toHaveLength(1);
    expect(out[0].status).toBe("completed");
  });

  it("caps the history at 50 entries, keeping the newest", async () => {
    for (let i = 0; i < 55; i += 1) {
      await recordCrossChainOrder(makeRecord({ orderId: `ord-${i}`, completedAt: i }));
    }
    const out = await loadCrossChainOrders();
    expect(out).toHaveLength(50);
    // Newest first, oldest 5 dropped.
    expect(out[0].orderId).toBe("ord-54");
    expect(out.some((r) => r.orderId === "ord-4")).toBe(false);
  });
  it("records an in-flight order, then updates it in place as the status moves", async () => {
    // Written at submit time so a swap is never invisible, even if the status
    // endpoint is unreadable or the popup closes.
    await recordCrossChainOrder(
      makeRecord({ orderId: "ord-live", status: "processing", sourceAmountRaw: "5000" }),
    );
    // A later poll knows the status and the delivered amount, nothing else.
    await recordCrossChainOrder({
      orderId: "ord-live",
      status: "completed",
      destAmountRaw: "4950000",
    });

    const out = await loadCrossChainOrders();
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      status: "completed",
      destAmountRaw: "4950000",
      // The partial write must NOT erase what submit established.
      sourceAmountRaw: "5000",
      destChain: "base",
      destToken: "USDC",
      recipientAddress: "0xrecipient",
    });
  });

  it("preserves unsafe raw integers exactly through submit and completion writes", async () => {
    const rawAmount = "9007199254740993";
    await recordCrossChainOrder(
      makeRecord({
        orderId: "ord-precision",
        status: "processing",
        sourceAmountRaw: rawAmount,
      }),
    );
    await recordCrossChainOrder({
      orderId: "ord-precision",
      status: "completed",
      destAmountRaw: rawAmount,
    });

    const [record] = await loadCrossChainOrders();
    expect(record.sourceAmountRaw).toBe(rawAmount);
    expect(record.destAmountRaw).toBe(rawAmount);
  });

  it("keeps createdAt from the first write while completedAt tracks the last", async () => {
    await recordCrossChainOrder(
      makeRecord({ orderId: "ord-t", status: "processing", createdAt: 100, completedAt: 100 }),
    );
    await recordCrossChainOrder({ orderId: "ord-t", status: "completed", completedAt: 900 });
    const [rec] = await loadCrossChainOrders();
    expect(rec.createdAt).toBe(100);
    expect(rec.completedAt).toBe(900);
  });

  it("stores a bridge (external → Spark) order alongside withdrawals", async () => {
    await recordCrossChainOrder({
      orderId: "ord-bridge",
      direction: "bridge",
      status: "confirming",
      sourceChain: "polygon",
      sourceAsset: "USDT",
      sourceAmountRaw: "10000000",
      sourceDecimals: 6,
      destChain: "spark",
      destToken: "BTC",
      destDecimals: 8,
      externalTxHash: "0xdeadbeef",
      completedAt: 500,
    });
    const [rec] = await loadCrossChainOrders();
    expect(rec).toMatchObject({
      direction: "bridge",
      sourceChain: "polygon",
      sourceAsset: "USDT",
      sourceDecimals: 6,
      destChain: "spark",
      destToken: "BTC",
      destDecimals: 8,
      externalTxHash: "0xdeadbeef",
    });
  });

  it("normalizes legacy records that predate the direction/source fields", async () => {
    // Shape written by the first release: no direction, no sourceChain/sourceAsset.
    await chrome.storage.local.set({
      crosschainOrderHistory: [
        {
          orderId: "ord-legacy",
          status: "completed",
          sourceKey: "BTC",
          destChain: "base",
          destToken: "USDC",
          destFamily: "evm",
          recipientAddress: "0xold",
          completedAt: 42,
        },
      ],
    });
    const [rec] = await loadCrossChainOrders();
    expect(rec.direction).toBe("withdraw");
    expect(rec.sourceChain).toBe("spark");
    expect(rec.sourceAsset).toBe("BTC");
    expect(rec.completedAt).toBe(42);
  });
});
