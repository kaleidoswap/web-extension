import { beforeEach, describe, expect, it, vi } from "vitest";
import { ownSpendTxids, rememberOwnSpend } from "@/background/own-spends";
import { loadCrossChainOrders, recordCrossChainOrder } from "@/lib/crosschain-order-history";
import { getNostrDappActivity, recordNostrDappActivity } from "@/protocols/nostr/dapp-activity";

describe("#325 — serialized concurrent storage writes", () => {
  const store: Record<string, unknown> = {};

  beforeEach(() => {
    for (const k of Object.keys(store)) delete store[k];
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async (keys: string | string[]) => {
            await Promise.resolve();
            const list = Array.isArray(keys) ? keys : [keys];
            const out: Record<string, unknown> = {};
            for (const k of list) {
              if (k in store) out[k] = store[k];
            }
            return out;
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            await Promise.resolve();
            Object.assign(store, items);
          }),
        },
      },
    };
  });

  it("does not lose txids on concurrent rememberOwnSpend calls (#139)", async () => {
    await Promise.all([
      rememberOwnSpend("txid-1"),
      rememberOwnSpend("txid-2"),
      rememberOwnSpend("txid-3"),
    ]);
    const txids = await ownSpendTxids();
    expect(txids.has("txid-1")).toBe(true);
    expect(txids.has("txid-2")).toBe(true);
    expect(txids.has("txid-3")).toBe(true);
  });

  it("does not overwrite concurrent cross-chain order updates (#204)", async () => {
    await Promise.all([
      recordCrossChainOrder({ orderId: "ord-1", status: "processing", sourceAsset: "BTC" }),
      recordCrossChainOrder({ orderId: "ord-2", status: "completed", sourceAsset: "USDB" }),
    ]);
    const orders = await loadCrossChainOrders();
    expect(orders.map((o) => o.orderId).sort()).toEqual(["ord-1", "ord-2"]);
  });

  it("does not drop concurrent Nostr dApp activity entries (#226)", async () => {
    await Promise.all([
      recordNostrDappActivity({ type: "nwc_payment_paid", origin: "https://a.example" }),
      recordNostrDappActivity({ type: "nwc_payment_paid", origin: "https://b.example" }),
    ]);
    const entries = await getNostrDappActivity();
    expect(entries.map((e) => e.origin).sort()).toEqual(["https://a.example", "https://b.example"]);
  });
});
