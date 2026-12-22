/**
 * After a Liquid broadcast the cached snapshot is dropped and the next read
 * rescans the chain first, so a balance read or a second send right after
 * the first cannot be served the pre-send state.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { handleAssetMessage, noteLiquidTransactionBroadcast } from "@/background/assets";
import type { MiddlewareDeps } from "@/background/middleware";

import { clearStorage } from "./setup";

function makeLiquid() {
  const state = { total: 100_000 };
  const adapter = {
    protocolName: "LIQUID",
    isConnected: () => true,
    listAssets: vi.fn(async () => [
      {
        id: "lbtc",
        protocol: "LIQUID",
        layer: "BTC_LIQUID",
        balance: { total: state.total, pending: 0 },
      },
    ]),
    refreshBalances: vi.fn(async () => {
      // The rescan is what makes the wallet see its spent inputs and change.
      state.total = 95_000;
    }),
    getBtcBalance: vi.fn(async () => ({ confirmed: 0, unconfirmed: 0, total: 0 })),
  };
  const protocolManager = {
    getAdapter: (protocol: string) => {
      if (protocol !== "LIQUID") throw new Error(`No adapter for ${protocol}`);
      return adapter;
    },
    getActiveAdapter: () => adapter,
    getActiveProtocol: () => "LIQUID",
    getSupportedProtocols: () => ["LIQUID"],
  } as unknown as MiddlewareDeps["protocolManager"];
  const deps: MiddlewareDeps = { protocolManager, ensureAdapterConnected: vi.fn(async () => {}) };
  const readBalance = () =>
    handleAssetMessage({
      action: "GET_ONCHAIN_BALANCE",
      data: { protocol: "LIQUID" },
      deps,
      ensureArkadeConnected: vi.fn(async () => {}),
      ensureSparkConnected: vi.fn(async () => {}),
    }) as Promise<{ confirmed: number }>;
  return { adapter, deps, readBalance };
}

beforeEach(() => {
  clearStorage();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Liquid snapshot after a send", () => {
  it("rescans before the next read instead of serving the pre-send snapshot", async () => {
    const { adapter, deps, readBalance } = makeLiquid();
    expect((await readBalance()).confirmed).toBe(100_000);
    expect(adapter.refreshBalances).not.toHaveBeenCalled();

    // The send went out. Within the snapshot's TTL, a read must not come back
    // with the balance the send has already spent from.
    noteLiquidTransactionBroadcast(deps);
    const read = readBalance();
    await vi.advanceTimersByTimeAsync(3_000);
    expect((await read).confirmed).toBe(95_000);
    expect(adapter.refreshBalances).toHaveBeenCalledTimes(1);
    // The rescan was ordered before the read, not after it.
    expect(adapter.refreshBalances.mock.invocationCallOrder[0]).toBeLessThan(
      adapter.listAssets.mock.invocationCallOrder.at(-1)!,
    );
  });

  it("does not cache a read that was in flight when the send went out", async () => {
    const { adapter, deps, readBalance } = makeLiquid();
    let releaseList!: () => void;
    const listing = new Promise<void>((resolve) => {
      releaseList = resolve;
    });
    const original = adapter.listAssets.getMockImplementation()!;
    adapter.listAssets.mockImplementationOnce(async () => {
      await listing;
      return original();
    });
    const earlyRead = readBalance();
    await Promise.resolve();
    // The send goes out while that read is still listing the pre-send state.
    noteLiquidTransactionBroadcast(deps);
    releaseList();
    const lateRead = readBalance();
    await vi.advanceTimersByTimeAsync(3_000);
    // Neither read gets the pre-send balance stamped fresh.
    expect((await earlyRead).confirmed).toBe(95_000);
    expect((await lateRead).confirmed).toBe(95_000);
    expect(adapter.refreshBalances).toHaveBeenCalled();
  });

  it("keeps the rescan pending when it fails, instead of caching the state it was meant to replace", async () => {
    const { adapter, deps, readBalance } = makeLiquid();
    noteLiquidTransactionBroadcast(deps);
    adapter.refreshBalances.mockRejectedValueOnce(new Error("Esplora down"));
    const read = readBalance();
    read.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(read).rejects.toThrow(/Esplora down/);
    // The worker's own retry, scheduled by the failure, rescans and succeeds.
    await vi.advanceTimersByTimeAsync(3_000);
    expect(adapter.refreshBalances).toHaveBeenCalledTimes(2);
    expect((await readBalance()).confirmed).toBe(95_000);
  });

  it("gives a second broadcast during the wait its own rescan window", async () => {
    const { adapter, deps, readBalance } = makeLiquid();
    noteLiquidTransactionBroadcast(deps);
    const read = readBalance();
    await vi.advanceTimersByTimeAsync(1_000);
    // A second send, 1s in: the rescan must wait for its window, not the first's.
    noteLiquidTransactionBroadcast(deps);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(adapter.refreshBalances).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await read).confirmed).toBe(95_000);
    expect(adapter.refreshBalances).toHaveBeenCalledTimes(1);
  });

  it("refuses the adapter's local balance while the rescan a send asked for is still owed", async () => {
    const { adapter, deps, readBalance } = makeLiquid();
    noteLiquidTransactionBroadcast(deps);
    // Esplora keeps rate-limiting, so the worker's own retries fail too.
    adapter.refreshBalances.mockRejectedValue(new Error("429 Too Many Requests"));
    const read = readBalance();
    read.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(read).rejects.toThrow(/429/);
    // Inside the rate-limit cooldown there is no snapshot; the pre-send local
    // figure must not stand in for it.
    await expect(readBalance()).rejects.toThrow(/being refreshed/);
    expect(adapter.getBtcBalance).not.toHaveBeenCalled();
    // Let the module's rate-limit cooldown expire so it does not leak into later tests.
    vi.setSystemTime(Date.now() + 121_000);
    adapter.refreshBalances.mockResolvedValue(undefined);
    await vi.advanceTimersByTimeAsync(3_000);
  });

  it("rescans on the first read after a worker restart that lost the pending rescan", async () => {
    // The worker was evicted right after a send: the marker is in local
    // storage, the module state is gone.
    await chrome.storage.local.set({ liquid_rescan_due_at: Date.now() - 1_000 });
    vi.resetModules();
    const fresh = await import("@/background/assets");
    const { adapter, deps } = makeLiquid();
    const read = fresh.handleAssetMessage({
      action: "GET_ONCHAIN_BALANCE",
      data: { protocol: "LIQUID" },
      deps,
      ensureArkadeConnected: vi.fn(async () => {}),
      ensureSparkConnected: vi.fn(async () => {}),
    }) as Promise<{ confirmed: number }>;
    await vi.advanceTimersByTimeAsync(10);
    expect((await read).confirmed).toBe(95_000);
    expect(adapter.refreshBalances).toHaveBeenCalledTimes(1);
    // Done: the marker is gone, a later restart will not rescan again.
    expect(await chrome.storage.local.get("liquid_rescan_due_at")).toEqual({});
  });

  it("answers concurrent reads after a restart only once the persisted marker is applied", async () => {
    // Two reads race on the first tick after an eviction. Neither may build
    // a snapshot from the pre-send state while the marker is still loading.
    await chrome.storage.local.set({ liquid_rescan_due_at: Date.now() - 1_000 });
    vi.resetModules();
    const fresh = await import("@/background/assets");
    const { adapter, deps } = makeLiquid();
    const read = () =>
      fresh.handleAssetMessage({
        action: "GET_ONCHAIN_BALANCE",
        data: { protocol: "LIQUID" },
        deps,
        ensureArkadeConnected: vi.fn(async () => {}),
        ensureSparkConnected: vi.fn(async () => {}),
      }) as Promise<{ confirmed: number }>;
    const first = read();
    const second = read();
    await vi.advanceTimersByTimeAsync(10);
    expect((await first).confirmed).toBe(95_000);
    expect((await second).confirmed).toBe(95_000);
    expect(adapter.refreshBalances).toHaveBeenCalledTimes(1);
    expect(adapter.listAssets.mock.invocationCallOrder[0]).toBeGreaterThan(
      adapter.refreshBalances.mock.invocationCallOrder[0],
    );
  });

  it("rescans in the worker on its own, without a popup asking", async () => {
    const { adapter, deps } = makeLiquid();
    noteLiquidTransactionBroadcast(deps);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(adapter.refreshBalances).toHaveBeenCalledTimes(1);
    expect(adapter.listAssets).toHaveBeenCalled();
  });
});
