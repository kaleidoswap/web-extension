/**
 * Refresh swap status and recover a missing Bitcoin lockup transaction ID
 * from the chain. The maker and Esplora are mocked.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const maker = vi.hoisted(() => ({
  statuses: {} as Record<string, string>,
  asked: [] as string[],
}));

vi.mock("kaleidoswap", () => {
  class SwapClient {
    apiKeyId = undefined;
    apiKeyEnvironment = undefined;
    constructor(public url: string) {}
    static forKaleidoMaker(opts: { makerUrl: string }) {
      return new SwapClient(opts.makerUrl);
    }
    async swap(id: string) {
      maker.asked.push(id);
      return { status: maker.statuses[id] ?? "swap.created" };
    }
    free() {}
  }
  return { init: vi.fn(async () => undefined), SwapClient };
});

import {
  reconcileBitcoinFunding,
  reconcileRestoredFundings,
  refreshMakerV2SwapStatuses,
  resetMakerV2StatusRefreshForTests,
} from "@/background/maker-v2-settle";
import { getMakerV2SwapRecord, type MakerV2SwapRecord } from "@/background/maker-v2";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

import { useSnapshotStorage } from "./helpers/snapshot-storage";
import { clearStorage } from "./setup";

useSnapshotStorage();
(chrome as unknown as { alarms: unknown }).alarms = {
  create: vi.fn(),
  clear: vi.fn(async () => true),
  get: vi.fn(async () => undefined),
};
(chrome.runtime as unknown as { getURL: (p: string) => string }).getURL = (p) => p;

const LOCK = "tb1pchainlockup";
const LOCKUP_TXID = "2b".repeat(32);
const net = { txs: [] as unknown[] };

vi.stubGlobal(
  "fetch",
  vi.fn(async (url: string) => {
    if (url.endsWith(`/address/${LOCK}/txs`)) return Response.json(net.txs);
    return new Response("not found", { status: 404 });
  }),
);

function record(over: Partial<MakerV2SwapRecord> = {}): MakerV2SwapRecord {
  return {
    id: "c1",
    kind: "chain",
    pairId: "BTC/L-USDT",
    address: LOCK,
    expectedAmount: 50_000,
    receiveAmount: 30_000_000,
    refundKeyIndex: 4,
    claimKeyIndex: 5,
    claimAddress: "tex1qclaim",
    network: "signet",
    invoice: "",
    invoiceAmount: 50_000,
    createdAt: 1,
    fundedTxid: LOCKUP_TXID,
    status: "transaction.server.confirmed",
    ...over,
  } as MakerV2SwapRecord;
}

async function seed(...records: MakerV2SwapRecord[]) {
  await chrome.storage.local.set({
    [STORAGE_KEYS.MAKER_V2_URL]: "https://maker.signet.kaleidoswap.com/v2",
    [STORAGE_KEYS.PROTOCOLS]: { liquid: { network: "testnet" }, rgbL1: { network: "mutinynet" } },
    [STORAGE_KEYS.MAKER_V2_SWAPS]: Object.fromEntries(records.map((r) => [r.id, r])),
  });
}

beforeEach(() => {
  clearStorage();
  resetMakerV2StatusRefreshForTests();
  maker.statuses = {};
  maker.asked = [];
  net.txs = [];
});

describe("Bitcoin lockup reconciliation", () => {
  it("records the lockup paying the exact amount to the swap's address", async () => {
    const pending = record({ fundedTxid: undefined, fundingStartedAt: 5 });
    await seed(pending);
    net.txs = [
      { txid: "ee".repeat(32), vout: [{ scriptpubkey_address: LOCK, value: 49_999 }] },
      { txid: LOCKUP_TXID, vout: [{ scriptpubkey_address: LOCK, value: 50_000 }] },
    ];
    expect(await reconcileBitcoinFunding(pending)).toBe(LOCKUP_TXID);
    expect((await getMakerV2SwapRecord("c1"))?.fundedTxid).toBe(LOCKUP_TXID);
  });

  it("records nothing without a matching output, or for a send never started", async () => {
    const pending = record({ fundedTxid: undefined, fundingStartedAt: 5 });
    await seed(pending);
    net.txs = [{ txid: "ee".repeat(32), vout: [{ scriptpubkey_address: LOCK, value: 1 }] }];
    expect(await reconcileBitcoinFunding(pending)).toBeNull();
    expect(await reconcileBitcoinFunding(record({ fundedTxid: undefined }))).toBeNull();
    expect((await getMakerV2SwapRecord("c1"))?.fundedTxid).toBeUndefined();
  });
});

describe("restored submarine lockup lookup", () => {
  const restored = (over: Partial<MakerV2SwapRecord> = {}) =>
    record({
      id: "s1",
      kind: undefined,
      pairId: "BTC/BTC",
      claimKeyIndex: undefined,
      claimAddress: undefined,
      fundedTxid: undefined,
      status: "invoice.failedToPay",
      restored: true,
      ...over,
    });

  it("finds the lockup of a restored record that came back without its txid", async () => {
    await seed(
      restored(),
      restored({ id: "s2", restored: undefined }),
      record({ id: "c2", fundedTxid: undefined, restored: true }),
    );
    net.txs = [
      {
        txid: LOCKUP_TXID,
        status: { confirmed: true },
        vout: [{ scriptpubkey_address: LOCK, value: 50_000 }],
      },
    ];
    expect(await reconcileRestoredFundings()).toEqual(["s1"]);
    expect((await getMakerV2SwapRecord("s1"))?.fundedTxid).toBe(LOCKUP_TXID);
    expect((await getMakerV2SwapRecord("s2"))?.fundedTxid).toBeUndefined();
    expect((await getMakerV2SwapRecord("c2"))?.fundedTxid).toBeUndefined();
  });

  it("waits for a confirmed lockup, and takes the earliest of several", async () => {
    const pays = (txid: string, block_height?: number) => ({
      txid,
      status: block_height === undefined ? { confirmed: false } : { confirmed: true, block_height },
      vout: [{ scriptpubkey_address: LOCK, value: 50_000 }],
    });
    await seed(restored());
    net.txs = [pays(LOCKUP_TXID)];
    expect(await reconcileRestoredFundings()).toEqual([]);
    expect((await getMakerV2SwapRecord("s1"))?.fundedTxid).toBeUndefined();
    net.txs = [pays("ee".repeat(32), 120), pays(LOCKUP_TXID, 100), pays("ff".repeat(32))];
    expect(await reconcileRestoredFundings()).toEqual(["s1"]);
    expect((await getMakerV2SwapRecord("s1"))?.fundedTxid).toBe(LOCKUP_TXID);
  });

  it("records nothing when no output pays the restored amount to its address", async () => {
    await seed(restored());
    net.txs = [{ txid: LOCKUP_TXID, vout: [{ scriptpubkey_address: LOCK, value: 49_999 }] }];
    expect(await reconcileRestoredFundings()).toEqual([]);
    expect((await getMakerV2SwapRecord("s1"))?.fundedTxid).toBeUndefined();
  });
});

describe("USDT-RGB lockup reconciliation", () => {
  const rgbSubmarine = (over: Partial<MakerV2SwapRecord> = {}) =>
    record({
      id: "r1",
      kind: "submarine",
      pairId: "USDT-RGB/BTC",
      expectedAmount: 40_000_000,
      rgbLock: {
        assetId: "rgb:usdt",
        amount: 40_000_000,
        recipientId: "tb:wvout:lock",
        blinding: "42",
        htlcSat: 600,
        minConfirmations: 1,
      },
      fundedTxid: undefined,
      fundingStartedAt: 5,
      status: undefined,
      ...over,
    } as Partial<MakerV2SwapRecord>);

  const OTHER_TXID = "ee".repeat(32);
  const wallet = (owns: string[]) => ({
    rgbHtlcLockConsignment: async ({ lockTxid }: { assetId: string; lockTxid: string }) =>
      owns.includes(lockTxid) ? { consignment: "Y29uc2lnbm1lbnQ=", vout: 0 } : null,
  });

  it("records the lockup the RGB wallet funded, with its consignment", async () => {
    const pending = rgbSubmarine();
    await seed(pending);
    net.txs = [
      { txid: OTHER_TXID, vout: [{ scriptpubkey_address: LOCK, value: 600 }] },
      { txid: LOCKUP_TXID, vout: [{ scriptpubkey_address: LOCK, value: 600 }] },
    ];
    expect(await reconcileBitcoinFunding(pending, wallet([LOCKUP_TXID]))).toBe(LOCKUP_TXID);
    const stored = await getMakerV2SwapRecord("r1");
    expect(stored?.fundedTxid).toBe(LOCKUP_TXID);
    expect(stored?.rgbLockConsignment).toBe("Y29uc2lnbm1lbnQ=");
    expect(stored?.rgbLockVout).toBe(0);
  });

  it("records nothing a stranger paid, nothing ambiguous, and nothing without the RGB wallet", async () => {
    const pending = rgbSubmarine();
    await seed(pending);
    net.txs = [
      { txid: OTHER_TXID, vout: [{ scriptpubkey_address: LOCK, value: 600 }] },
      { txid: LOCKUP_TXID, vout: [{ scriptpubkey_address: LOCK, value: 600 }] },
    ];
    expect(await reconcileBitcoinFunding(pending, wallet([]))).toBeNull();
    expect(await reconcileBitcoinFunding(pending, wallet([OTHER_TXID, LOCKUP_TXID]))).toBeNull();
    expect(await reconcileBitcoinFunding(pending)).toBeNull();
    expect((await getMakerV2SwapRecord("r1"))?.fundedTxid).toBeUndefined();
  });

  it("leaves an L-USDT lockup to the SDK", async () => {
    const lusdt = record({
      kind: "submarine",
      pairId: "L-USDT/BTC",
      fundedTxid: undefined,
      fundingStartedAt: 5,
    });
    await seed(lusdt);
    net.txs = [{ txid: LOCKUP_TXID, vout: [{ scriptpubkey_address: LOCK, value: 50_000 }] }];
    expect(await reconcileBitcoinFunding(lusdt)).toBeNull();
  });
});

describe("maker status sweep", () => {
  it("stores the maker's status for open swaps, and skips finished ones", async () => {
    await seed(
      record({ id: "open", createdAt: 3 }),
      record({ id: "claimed", createdAt: 2, claimConfirmedAt: 9 }),
      record({ id: "unfunded", createdAt: 1, fundedTxid: undefined }),
    );
    maker.statuses.open = "transaction.refunded.confirmed";
    expect(await refreshMakerV2SwapStatuses(null, 1_000_000)).toEqual({ checked: 1, updated: 1 });
    expect(maker.asked).toEqual(["open"]);
    expect((await getMakerV2SwapRecord("open"))?.status).toBe("transaction.refunded.confirmed");
  });

  it("runs at most once per throttle window", async () => {
    await seed(record());
    await refreshMakerV2SwapStatuses(null, 1_000_000);
    expect(await refreshMakerV2SwapStatuses(null, 1_005_000)).toEqual({ checked: 0, updated: 0 });
    expect(maker.asked).toHaveLength(1);
  });

  it("reconciles an unrecorded lockup during the sweep", async () => {
    await seed(record({ fundedTxid: undefined, fundingStartedAt: 5 }));
    net.txs = [{ txid: LOCKUP_TXID, vout: [{ scriptpubkey_address: LOCK, value: 50_000 }] }];
    await refreshMakerV2SwapStatuses(null, 1_000_000);
    expect((await getMakerV2SwapRecord("c1"))?.fundedTxid).toBe(LOCKUP_TXID);
  });
});
