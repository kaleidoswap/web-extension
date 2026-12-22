/**
 * The Liquid send guard through the real SEND_ASSET / SEND_BTC routes: a
 * pre-broadcast failure is retryable, an ambiguous one blocks the asset until
 * a rescan shows nothing new spending it, and a send the history shows on the
 * network stays blocked with its txid.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  LIQUID_UNRESOLVED_MIN_AGE_MS,
  LIQUID_UNRESOLVED_RECHECK_MS,
} from "@/background/liquid-send-guard";
import { ownSpendTxids, rememberOwnSpend } from "@/background/own-spends";
import { handleRouteMessage } from "@/background/routes";
import type { MiddlewareDeps } from "@/background/middleware";

import { clearStorage } from "./setup";

const USDT = "ce091c998b83c78bb71a632313ba3760f1763d9cfcffae02258ffa9865a37bd2";
const LBTC = "144c654344aa716d6f3abcc1ca90e5641e4e2a7f633bc09fe3baf64585819a49";

const row = (txid: string, type: string, balance: Array<[string, number]>) => ({
  txid,
  type,
  fee: "40",
  height: null,
  timestamp: null,
  balance: balance.map(([asset_id, value]) => ({ asset_id, value: String(value) })),
});

function makeLiquid(history: { rows: unknown[] }) {
  const adapter = {
    protocolName: "LIQUID",
    isConnected: () => true,
    listTransfers: vi.fn(async () => history.rows),
    refreshBalances: vi.fn(async () => undefined),
    sendAsset: vi.fn(),
    sendBtcOnchain: vi.fn(),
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
  return { adapter, deps };
}

async function sendAsset(deps: MiddlewareDeps) {
  return handleRouteMessage({
    action: "SEND_ASSET",
    data: { protocol: "LIQUID", assetId: USDT, amount: 250, recipientId: "tlq1qqrecipient" },
    deps,
  });
}

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (err) {
    return err as Error & { data?: { transferError?: { decision: { action: string } } } };
  }
  throw new Error("expected the send to fail");
}

beforeEach(() => {
  clearStorage();
  vi.useFakeTimers({ now: new Date("2026-11-06T12:00:00Z") });
});

afterEach(() => {
  vi.useRealTimers();
});

/** Let the hold age past the point where a clean rescan may lift it. */
function ageTheHold() {
  vi.setSystemTime(Date.now() + LIQUID_UNRESOLVED_MIN_AGE_MS + 1_000);
}

describe("Liquid send guard", () => {
  it("offers a retry after a pre-broadcast failure and does not block the asset", async () => {
    const history = { rows: [row("aa", "incoming", [[USDT, 1000]])] };
    const { adapter, deps } = makeLiquid(history);
    adapter.sendAsset.mockRejectedValueOnce(
      new Error("LiquidAccount.sendAsset: Insufficient funds"),
    );

    const err = await failure(sendAsset(deps));
    expect(err.data?.transferError?.decision).toMatchObject({
      action: "retry",
      allowsResend: true,
    });

    adapter.sendAsset.mockResolvedValueOnce({ paymentHash: "bb".repeat(32), status: "pending" });
    await expect(sendAsset(deps)).resolves.toMatchObject({ status: "pending" });
  });

  it("blocks the asset after an ambiguous failure until a rescan shows nothing was sent", async () => {
    const history = { rows: [row("aa", "incoming", [[USDT, 1000]])] };
    const { adapter, deps } = makeLiquid(history);
    adapter.sendAsset.mockRejectedValueOnce(new Error("Esplora returned status 502"));

    const err = await failure(sendAsset(deps));
    expect(err.data?.transferError?.decision).toMatchObject({
      action: "inspect",
      allowsResend: false,
    });

    // Seconds later a clean rescan is no evidence: the forced sync may have
    // been skipped and the indexer may not have the transaction yet.
    const tooSoon = await failure(sendAsset(deps));
    expect(tooSoon.message).toMatch(/unresolved outcome/);
    expect(adapter.sendAsset).toHaveBeenCalledTimes(1);

    // Once the hold is old enough, a clean rescan is recorded but one is not
    // enough: a listing can still be behind the broadcast it should show.
    ageTheHold();
    const firstClean = await failure(sendAsset(deps));
    expect(firstClean.message).toMatch(/unresolved outcome/);
    // A second clean rescan, spaced apart, lifts it and the corrected send goes ahead.
    vi.setSystemTime(Date.now() + LIQUID_UNRESOLVED_RECHECK_MS + 1_000);
    adapter.sendAsset.mockResolvedValueOnce({ paymentHash: "cc".repeat(32), status: "pending" });
    await expect(sendAsset(deps)).resolves.toMatchObject({ status: "pending" });
    expect(adapter.refreshBalances).toHaveBeenCalled();
  });

  it("does not take a spend of another amount, or the wallet's own lockup, for the held send", async () => {
    const history = { rows: [row("aa", "incoming", [[USDT, 1000]])] };
    const { adapter, deps } = makeLiquid(history);
    adapter.sendAsset.mockRejectedValueOnce(new Error("Esplora returned status 502"));
    await failure(sendAsset(deps));

    // An unrelated USDT spend of a different amount, and a maker lockup of the
    // same amount that the wallet registered as its own, land in the history.
    history.rows = [
      row("other", "outgoing", [
        [USDT, -999],
        [LBTC, -40],
      ]),
      row("lockup", "outgoing", [
        [USDT, -250],
        [LBTC, -40],
      ]),
      ...history.rows,
    ];
    await rememberOwnSpend("lockup");
    const held = await failure(sendAsset(deps));
    // Neither is the send: the hold stays, with no txid attributed.
    expect(held.message).toMatch(/unresolved outcome/);
    expect(adapter.sendAsset).toHaveBeenCalledTimes(1);
  });

  it("keeps one hold for L-BTC across the asset route and the BTC route", async () => {
    const history = { rows: [row("aa", "incoming", [[LBTC, 100_000]])] };
    const { adapter, deps } = makeLiquid(history);
    adapter.sendAsset.mockRejectedValueOnce(new Error("Esplora returned status 502"));
    // L-BTC sent by its asset id through SEND_ASSET...
    await failure(
      handleRouteMessage({
        action: "SEND_ASSET",
        data: { protocol: "LIQUID", assetId: LBTC, amount: 5_000, recipientId: "tlq1qqrecipient" },
        deps,
      }),
    );
    // ...holds the same L-BTC that SEND_BTC would send.
    const blocked = await failure(
      handleRouteMessage({
        action: "SEND_BTC",
        data: { protocol: "LIQUID", address: "tlq1qqrecipient", amountSat: 5_000 },
        deps,
      }),
    );
    expect(blocked.message).toMatch(/unresolved outcome/);
    expect(adapter.sendBtcOnchain).not.toHaveBeenCalled();
  });

  it("refuses a second send while one is in flight", async () => {
    const history = { rows: [row("aa", "incoming", [[USDT, 1000]])] };
    const { adapter, deps } = makeLiquid(history);
    let release!: () => void;
    const pending = new Promise<unknown>((resolve) => {
      release = () => resolve({ paymentHash: "dd".repeat(32), status: "pending" });
    });
    adapter.sendAsset.mockImplementationOnce(() => pending);
    const first = sendAsset(deps);
    // Let the route reach the send: the guard's checks are a few awaits deep.
    for (let i = 0; i < 50 && adapter.sendAsset.mock.calls.length === 0; i++) {
      await Promise.resolve();
    }
    expect(adapter.sendAsset).toHaveBeenCalledTimes(1);
    const second = await failure(sendAsset(deps));
    expect(second.message).toMatch(/already in progress/);
    release();
    await expect(first).resolves.toMatchObject({ status: "pending" });
  });

  it("does not lift the hold on a rescan that failed, however old the hold is", async () => {
    const history = { rows: [row("aa", "incoming", [[USDT, 1000]])] };
    const { adapter, deps } = makeLiquid(history);
    adapter.sendAsset.mockRejectedValueOnce(new Error("Esplora returned status 502"));
    await failure(sendAsset(deps));
    ageTheHold();
    adapter.refreshBalances.mockRejectedValueOnce(new Error("Esplora returned status 502"));
    const stillHeld = await failure(sendAsset(deps));
    expect(stillHeld.message).toMatch(/unresolved outcome/);
    expect(adapter.sendAsset).toHaveBeenCalledTimes(1);
  });

  it("refuses to send at all when the pre-send history cannot be read", async () => {
    const history = { rows: [row("aa", "incoming", [[USDT, 1000]])] };
    const { adapter, deps } = makeLiquid(history);
    adapter.listTransfers.mockRejectedValueOnce(new Error("Esplora returned status 502"));
    const err = await failure(sendAsset(deps));
    expect(err.message).toMatch(/history/);
    expect(adapter.sendAsset).not.toHaveBeenCalled();
  });

  it("keeps the block, naming the txid, when the history shows the send on the network", async () => {
    const history = { rows: [row("aa", "incoming", [[USDT, 1000]])] };
    const { adapter, deps } = makeLiquid(history);
    adapter.sendAsset.mockImplementationOnce(async () => {
      // The transaction went out; the engine lost the hash.
      history.rows = [
        ...history.rows,
        row("dd", "outgoing", [
          [USDT, -250],
          [LBTC, -40],
        ]),
      ];
      throw new Error("Liquid asset send did not return a transaction ID");
    });

    const first = await failure(sendAsset(deps));
    expect(first.data?.transferError?.decision).toMatchObject({ action: "inspect" });

    const second = await failure(sendAsset(deps));
    expect(second.message).toMatch(/on the network \(dd\)/);
    expect(adapter.sendAsset).toHaveBeenCalledTimes(1);

    // The outcome is known now, so the hold is released: the next send is a
    // new payment, not a retry of the one on the network.
    adapter.sendAsset.mockResolvedValueOnce({ paymentHash: "ee".repeat(32), status: "pending" });
    await expect(sendAsset(deps)).resolves.toMatchObject({ status: "pending" });
  });

  it("guards an L-BTC send through SEND_BTC the same way", async () => {
    const history = { rows: [row("aa", "incoming", [[LBTC, 100_000]])] };
    const { adapter, deps } = makeLiquid(history);
    adapter.sendBtcOnchain.mockImplementationOnce(async () => {
      history.rows = [...history.rows, row("ee", "outgoing", [[LBTC, -5_040]])];
      throw new Error("Liquid send did not return a transaction ID");
    });
    const send = () =>
      handleRouteMessage({
        action: "SEND_BTC",
        data: { protocol: "LIQUID", address: "tlq1qqrecipient", amountSat: 5_000 },
        deps,
      });
    const first = await failure(send());
    expect(first.data?.transferError?.decision).toMatchObject({ action: "inspect" });
    const second = await failure(send());
    expect(second.message).toMatch(/on the network \(ee\)/);
    expect(adapter.sendBtcOnchain).toHaveBeenCalledTimes(1);
  });

  it("keeps a held L-BTC send unresolved until its own debit appears", async () => {
    const history = { rows: [row("before", "incoming", [[LBTC, 100_000]])] };
    const { adapter, deps } = makeLiquid(history);
    const send = () =>
      handleRouteMessage({
        action: "SEND_BTC",
        data: { protocol: "LIQUID", address: "tlq1qqrecipient", amountSat: 5_000 },
        deps,
      });
    adapter.sendBtcOnchain.mockRejectedValueOnce(
      new Error("Liquid send returned no transaction ID"),
    );
    await failure(send());

    history.rows.unshift(
      row("other-asset", "outgoing", [
        [USDT, -6_000],
        [LBTC, -40],
      ]),
    );
    await expect(send()).rejects.toThrow(/unresolved outcome/);

    history.rows.push(row("held-send", "outgoing", [[LBTC.toUpperCase(), -5_040]]));
    await expect(send()).rejects.toThrow(/on the network \(held-send\)/);
    expect(adapter.sendBtcOnchain).toHaveBeenCalledTimes(1);
  });

  it("registers a successful send of either route as the wallet's own spend", async () => {
    // The engine names an asset send's transaction `paymentHash` and an
    // L-BTC send's `txid`; both must land in the set a later guard excludes.
    const history = { rows: [row("aa", "incoming", [[LBTC, 100_000]])] };
    const { adapter, deps } = makeLiquid(history);
    adapter.sendAsset.mockResolvedValueOnce({ paymentHash: "ab".repeat(32), status: "pending" });
    adapter.sendBtcOnchain.mockResolvedValueOnce({ txid: "cd".repeat(32), fee: 40 });
    await sendAsset(deps);
    await handleRouteMessage({
      action: "SEND_BTC",
      data: { protocol: "LIQUID", address: "tlq1qqrecipient", amountSat: 5_000 },
      deps,
    });
    const own = await ownSpendTxids();
    expect(own.has("ab".repeat(32))).toBe(true);
    expect(own.has("cd".repeat(32))).toBe(true);
  });
});
