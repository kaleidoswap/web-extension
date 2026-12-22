/**
 * An Intents send's lockup is a wallet contract VTXO the engine sums as
 * spendable. Every Arkade balance read (Dashboard, Send max, webln/NWC
 * getBalance, asset lists) goes through LazyArkadeAdapter, so it must leave
 * the lockup out there and report it as locked instead.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const engine = vi.hoisted(() => ({
  vtxos: [] as Record<string, unknown>[],
  balance: { confirmed: 0, unconfirmed: 0, total: 0 },
}));

vi.mock("@/protocols/arkade/adapter", () => ({
  ArkadeAdapter: class {
    async getBtcBalance() {
      return engine.balance;
    }
    async getVtxos() {
      return engine.vtxos;
    }
    async getNodeInfo() {
      return {
        channelsBalanceMsat: engine.balance.confirmed * 1000,
        maxPayableMsat: engine.balance.confirmed * 1000,
      };
    }
    async listAssets() {
      return [
        {
          id: "BTC",
          balance: {
            total: engine.balance.total,
            available: engine.balance.confirmed,
            pending: 0,
            locked: 0,
            totalDisplay: "",
            availableDisplay: "",
          },
        },
        { id: "asset-1", balance: { total: 5, available: 5, pending: 0 } },
      ];
    }
    async getAssetBalance() {
      return (await this.listAssets())[0]!.balance;
    }
  },
}));

import { LazyArkadeAdapter } from "@/protocols/base/LazyProtocolAdapters";
import { excludeIntentsLock, intentsLockedSats } from "@/lib/intents/locked-balance";

const FUNDING = "aa".repeat(32);
const lockup = { fundingTxid: FUNDING, amountSats: 10_100 };

describe("intentsLockedSats", () => {
  it("matches a lockup by funding txid and amount, not the change of the same tx", () => {
    const vtxos = [
      { txid: FUNDING, vout: 0, value: 4_000, state: "preconfirmed" },
      { txid: FUNDING, vout: 1, value: 10_100, state: "preconfirmed" },
      { txid: "bb".repeat(32), vout: 0, value: 10_100, state: "settled" },
    ];
    expect(intentsLockedSats(vtxos, [lockup])).toEqual({ spendable: 10_100, all: 10_100 });
  });

  it("subtracts nothing once the lockup left the VTXO set (claimed or refunded)", () => {
    const vtxos = [{ txid: FUNDING, vout: 0, value: 4_000, state: "settled" }];
    expect(intentsLockedSats(vtxos, [lockup])).toEqual({ spendable: 0, all: 0 });
  });

  it("counts a swept lockup against the total only, as the engine does", () => {
    const vtxos = [{ txid: FUNDING, vout: 1, value: 10_100, state: "swept" }];
    expect(intentsLockedSats(vtxos, [lockup])).toEqual({ spendable: 0, all: 10_100 });
  });

  it("keeps the balance fields consistent after excluding the lock", () => {
    expect(
      excludeIntentsLock(
        { confirmed: 50_000, unconfirmed: 2_000, total: 52_000 },
        { spendable: 10_100, all: 10_100 },
      ),
    ).toEqual({ confirmed: 39_900, unconfirmed: 2_000, total: 41_900, locked: 10_100 });
  });
});

describe("LazyArkadeAdapter balance with an Intents lockup", () => {
  beforeEach(() => {
    engine.balance = { confirmed: 50_000, unconfirmed: 0, total: 50_000 };
    engine.vtxos = [
      { txid: FUNDING, vout: 0, value: 39_900, state: "preconfirmed" },
      { txid: FUNDING, vout: 1, value: 10_100, state: "preconfirmed" },
    ];
  });

  it("excludes the lockup from every balance surface and reports it as locked", async () => {
    const adapter = new LazyArkadeAdapter(async () => [lockup]);

    expect(await adapter.getBtcBalance()).toEqual({
      confirmed: 39_900,
      unconfirmed: 0,
      total: 39_900,
      locked: 10_100,
    });
    expect(await adapter.getNodeInfo()).toMatchObject({
      channelsBalanceMsat: 39_900_000,
      maxPayableMsat: 39_900_000,
    });
    const [btc, other] = await adapter.listAssets();
    expect(btc?.balance).toMatchObject({
      total: 39_900,
      available: 39_900,
      locked: 10_100,
      availableDisplay: "0.00039900",
    });
    expect(other?.balance.total).toBe(5);
    expect(await adapter.getAssetBalance("BTC")).toMatchObject({ available: 39_900 });
  });

  it("leaves the engine figure alone with no lockup at stake", async () => {
    const adapter = new LazyArkadeAdapter(async () => []);
    expect(await adapter.getBtcBalance()).toEqual({
      confirmed: 50_000,
      unconfirmed: 0,
      total: 50_000,
      locked: 0,
    });
  });

  it("keeps the engine figure when the swap records cannot be read", async () => {
    const adapter = new LazyArkadeAdapter(async () => {
      throw new Error("storage unavailable");
    });
    expect((await adapter.getBtcBalance()).confirmed).toBe(50_000);
  });
});
