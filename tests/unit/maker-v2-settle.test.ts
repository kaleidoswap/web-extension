/**
 * The submarine refund path, against a mocked swap SDK and Esplora.
 *
 * What matters here is the bookkeeping around the SDK, not the SDK itself:
 * a refund is only attempted when the maker has given up on the swap, the
 * cooperative path is tried first and the script path only after the
 * timeout, the transaction is recorded before it is broadcast, and a retry
 * never builds a second refund.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({
  status: "invoice.failedToPay",
  statusError: null as Error | null,
  constructRefund: vi.fn(),
  broadcast: vi.fn(),
  fromSubmarine: vi.fn(),
}));

vi.mock("kaleidoswap", () => {
  class SwapClient {
    apiKeyId = undefined;
    apiKeyEnvironment = undefined;
    constructor(public url: string) {}
    async swap() {
      if (sdk.statusError) throw sdk.statusError;
      return { status: sdk.status };
    }
    free() {}
  }
  return {
    init: vi.fn(async () => undefined),
    SwapClient,
    SwapMasterKey: {
      fromWalletMnemonic: () => ({
        deriveSwapKey: () => ({ publicKey: "02".padEnd(66, "a"), secretKey: "11".repeat(32) }),
        masterXpub: () => "tpubTEST",
      }),
    },
    SwapScript: {
      fromSubmarine: (...args: unknown[]) => {
        sdk.fromSubmarine(...args);
        return { constructRefund: sdk.constructRefund, free: () => undefined };
      },
    },
  };
});

import {
  handleMakerV2WatchAlarm,
  MAKER_V2_WATCH_ALARM,
  makerV2TipForListing,
  refundMakerV2Swap,
  refreshMakerV2SwapStatuses,
  type MakerV2SettleDeps,
} from "@/background/maker-v2-settle";
import {
  getMakerV2SwapRecord,
  listMakerV2Swaps,
  isSubmarineActive,
  SUBMARINE_MAKER_PAYING_STATUSES,
  SUBMARINE_UNPAID_LIVE_STATUSES,
  swapsAwaitingClaim,
  type MakerV2SwapRecord,
} from "@/background/maker-v2";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

import { clearStorage } from "./setup";
import { useSnapshotStorage } from "./helpers/snapshot-storage";

useSnapshotStorage();

const alarms = {
  create: vi.fn(),
  clear: vi.fn(async () => true),
  get: vi.fn(async () => undefined),
};
(chrome as unknown as { alarms: typeof alarms }).alarms = alarms;
(chrome.runtime as unknown as { getURL: (p: string) => string }).getURL = (p) => p;

const TIMEOUT_HEIGHT = 1_000;
let tip = 900;
const posted: string[] = [];
const known = new Set<string>();
const confirmed = new Set<string>();
let postError: string | null = null;
const LOCKUP_ADDRESS = "tex1p73w2rp8evxr6y52g964cca2skufnaq4n5q6lufzcwecdtcxvkj4qyc7c2k";
/** What Esplora says of the lockup output; null leaves the funding unknown to it. */
let lockupSpend: null | "unspent" | "spent" = null;

vi.stubGlobal(
  "fetch",
  vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/blocks/tip/height")) return new Response(String(tip));
    const status = /\/tx\/([0-9a-f]+)\/status$/.exec(url);
    if (status)
      return Response.json(
        { confirmed: confirmed.has(status[1]) },
        { status: known.has(status[1]) ? 200 : 404 },
      );
    if (lockupSpend !== null && url.endsWith(`/tx/${"aa".repeat(32)}`)) {
      return Response.json({ vout: [{ scriptpubkey_address: LOCKUP_ADDRESS }] });
    }
    if (lockupSpend !== null && url.endsWith(`/tx/${"aa".repeat(32)}/outspend/0`)) {
      return Response.json(
        lockupSpend === "unspent"
          ? { spent: false }
          : { spent: true, txid: "5e".repeat(32), status: { confirmed: true } },
      );
    }
    if (url.endsWith("/tx") && init?.method === "POST") {
      posted.push(String(init.body));
      if (postError) return new Response(postError, { status: 400 });
      return new Response("txid");
    }
    return new Response("not found", { status: 404 });
  }),
);

const deps: MakerV2SettleDeps = {
  getMnemonic: async () => "abandon ".repeat(11) + "about",
  getLiquidAddress: vi.fn(async () => "tlq1qqrefundaddress"),
  getBitcoinAddress: vi.fn(async () => "tb1qrefundaddress"),
};

function swapRecord(over: Partial<MakerV2SwapRecord> = {}): MakerV2SwapRecord {
  return {
    id: "swap1",
    pairId: "L-BTC/BTC",
    address: "tlq1qlockup",
    expectedAmount: 50_500,
    refundKeyIndex: 3,
    network: "signet",
    invoice: "lntbs1",
    invoiceAmount: 50_000,
    createdAt: 1,
    fundedTxid: "aa".repeat(32),
    createResponse: { id: "swap1", timeoutBlockHeight: TIMEOUT_HEIGHT },
    ...over,
  };
}

async function seed(record: MakerV2SwapRecord) {
  await chrome.storage.local.set({
    [STORAGE_KEYS.MAKER_V2_URL]: "https://maker.signet.kaleidoswap.com/v2",
    [STORAGE_KEYS.PROTOCOLS]: { liquid: { network: "testnet" } },
    [STORAGE_KEYS.MAKER_V2_SWAPS]: { [record.id]: record },
  });
}

function refundTx(txid: string) {
  return {
    txid: () => txid,
    hex: () => `hex-${txid}`,
    broadcast: sdk.broadcast,
    free: () => undefined,
  };
}

describe("maker-v2 submarine refund", () => {
  beforeEach(() => {
    clearStorage();
    sdk.status = "invoice.failedToPay";
    sdk.constructRefund.mockReset();
    sdk.broadcast.mockReset().mockResolvedValue("ok");
    sdk.fromSubmarine.mockReset();
    alarms.create.mockReset();
    alarms.clear.mockClear();
    tip = 900;
    lockupSpend = null;
    posted.length = 0;
    known.clear();
  });

  it("refunds a lockup the maker calls claimed but the chain shows unspent past the timeout", async () => {
    sdk.status = "transaction.claimed";
    lockupSpend = "unspent";
    sdk.constructRefund.mockResolvedValue(refundTx("bb".repeat(32)));
    await seed(swapRecord({ address: LOCKUP_ADDRESS }));
    await handleMakerV2WatchAlarm(deps);
    expect(sdk.constructRefund).not.toHaveBeenCalled();
    expect(isSubmarineActive((await getMakerV2SwapRecord("swap1"))!)).toBe(true);
    tip = TIMEOUT_HEIGHT;
    await handleMakerV2WatchAlarm(deps);
    expect((await getMakerV2SwapRecord("swap1"))?.refundTxid).toBe("bb".repeat(32));
  });

  it("stops watching a claimed swap once its lockup is spent in a block", async () => {
    sdk.status = "transaction.claimed";
    lockupSpend = "spent";
    tip = TIMEOUT_HEIGHT + 1;
    await seed(swapRecord({ address: LOCKUP_ADDRESS }));
    await handleMakerV2WatchAlarm(deps);
    expect(sdk.constructRefund).not.toHaveBeenCalled();
    expect(isSubmarineActive((await getMakerV2SwapRecord("swap1"))!)).toBe(false);
  });

  it("passes the stored per-swap credential to the cooperative refund SDK", async () => {
    await seed(swapRecord({ swapAuth: "test-swap-credential" }));
    sdk.constructRefund.mockResolvedValue(refundTx("bb".repeat(32)));
    await refundMakerV2Swap("swap1", deps);
    expect(sdk.constructRefund).toHaveBeenCalledWith(
      expect.objectContaining({
        swapId: "swap1",
        swapAuth: "test-swap-credential",
      }),
    );
  });

  it("does nothing while the maker still reports the swap as live", async () => {
    sdk.status = "transaction.mempool";
    await seed(swapRecord());
    await expect(refundMakerV2Swap("swap1", deps)).resolves.toEqual({
      state: "not-refundable",
      status: "transaction.mempool",
    });
    expect(sdk.constructRefund).not.toHaveBeenCalled();
  });

  it("watches and refunds an interrupted funding attempt without a saved txid", async () => {
    const record = swapRecord({ fundedTxid: undefined, fundingStartedAt: 1 });
    await seed(record);
    expect(isSubmarineActive(record)).toBe(true);
    sdk.constructRefund.mockResolvedValue(refundTx("bb".repeat(32)));
    await handleMakerV2WatchAlarm(deps);
    expect(sdk.constructRefund).toHaveBeenCalled();
    expect(sdk.broadcast).toHaveBeenCalled();
    expect((await getMakerV2SwapRecord(record.id))?.refundTxid).toBe("bb".repeat(32));
  });

  it("does not broadcast an ambiguous attempt when no refundable output exists", async () => {
    await seed(swapRecord({ fundedTxid: undefined, fundingStartedAt: 1 }));
    tip = TIMEOUT_HEIGHT + 1;
    sdk.constructRefund.mockRejectedValue(new Error("No matching lockup UTXO"));
    await expect(refundMakerV2Swap("swap1", deps)).rejects.toThrow(/No matching/);
    expect(sdk.broadcast).not.toHaveBeenCalled();
    expect((await getMakerV2SwapRecord("swap1"))?.fundingStartedAt).toBe(1);
  });

  it("refuses a swap that was never funded", async () => {
    await seed(swapRecord({ fundedTxid: undefined }));
    await expect(refundMakerV2Swap("swap1", deps)).rejects.toThrow(/never funded/);
  });

  it("does not build an asset refund before finding this wallet's own lockup on chain", async () => {
    // L-USDT refunds are handled in maker-v2-asset-refund.test.ts; without
    // the funding transaction on Esplora nothing is built.
    await seed(swapRecord({ pairId: "L-USDT/BTC" }));
    await expect(refundMakerV2Swap("swap1", deps)).rejects.toThrow(/lockup is not on/);
    expect(sdk.constructRefund).not.toHaveBeenCalled();
  });

  it("rebuilds the script from the stored create response", async () => {
    sdk.constructRefund.mockResolvedValue(refundTx("bb".repeat(32)));
    await seed(swapRecord());
    await refundMakerV2Swap("swap1", deps);
    expect(sdk.fromSubmarine).toHaveBeenCalledWith(
      "liquid",
      "signet",
      { id: "swap1", timeoutBlockHeight: TIMEOUT_HEIGHT },
      expect.any(String),
    );
  });

  it("waits for the timeout when the cooperative refund is refused", async () => {
    sdk.constructRefund.mockRejectedValue(new Error("401 invalid_swap_auth"));
    await seed(swapRecord());

    await expect(refundMakerV2Swap("swap1", deps)).resolves.toEqual({
      state: "waiting",
      refundableAtHeight: TIMEOUT_HEIGHT,
      currentHeight: 900,
    });
    expect((await getMakerV2SwapRecord("swap1"))?.refundableAtHeight).toBe(TIMEOUT_HEIGHT);

    // The next attempt before the timeout does not ask the SDK again.
    sdk.constructRefund.mockClear();
    await refundMakerV2Swap("swap1", deps);
    expect(sdk.constructRefund).not.toHaveBeenCalled();
  });

  it("takes the script path after the timeout and records the refund", async () => {
    const txid = "cc".repeat(32);
    tip = TIMEOUT_HEIGHT;
    sdk.constructRefund
      .mockRejectedValueOnce(new Error("401 invalid_swap_auth"))
      .mockResolvedValueOnce(refundTx(txid));
    await seed(swapRecord());

    await expect(refundMakerV2Swap("swap1", deps)).resolves.toEqual({ state: "broadcast", txid });
    expect(sdk.constructRefund).toHaveBeenLastCalledWith(
      expect.objectContaining({
        cooperative: false,
        outputAddress: "tlq1qqrefundaddress",
        makerBaseUrl: "https://maker.signet.kaleidoswap.com/v2",
        liquidEsploraUrl: expect.stringContaining("liquidtestnet"),
      }),
    );
    const stored = await getMakerV2SwapRecord("swap1");
    expect(stored).toMatchObject({
      refundTxid: txid,
      refundAddress: "tlq1qqrefundaddress",
    });
    expect(stored?.refundBroadcastAt).toBeTypeOf("number");

    // Idempotent: a second call answers from the record.
    sdk.constructRefund.mockClear();
    await expect(refundMakerV2Swap("swap1", deps)).resolves.toEqual({ state: "broadcast", txid });
    expect(sdk.constructRefund).not.toHaveBeenCalled();
  });

  it("resends the recorded bytes after a failed broadcast instead of rebuilding", async () => {
    const txid = "dd".repeat(32);
    sdk.constructRefund.mockResolvedValue(refundTx(txid));
    sdk.broadcast.mockRejectedValueOnce(new Error("esplora timeout"));
    await seed(swapRecord());

    await expect(refundMakerV2Swap("swap1", deps)).rejects.toThrow(/esplora timeout/);
    const afterFailure = await getMakerV2SwapRecord("swap1");
    expect(afterFailure).toMatchObject({ refundTxid: txid, refundTxHex: `hex-${txid}` });
    expect(afterFailure?.refundBroadcastAt).toBeUndefined();

    sdk.constructRefund.mockClear();
    await expect(refundMakerV2Swap("swap1", deps)).resolves.toEqual({ state: "broadcast", txid });
    expect(sdk.constructRefund).not.toHaveBeenCalled();
    expect(posted).toEqual([`hex-${txid}`]);
  });

  it("refunds by the script path once the timeout passes, though the maker says live", async () => {
    // maker-rs expires on wall-clock time only: a funded swap can still read
    // `transaction.confirmed` hundreds of blocks after its timeout.
    const txid = "ab".repeat(32);
    sdk.status = "transaction.confirmed";
    tip = TIMEOUT_HEIGHT + 970;
    sdk.constructRefund.mockResolvedValue(refundTx(txid));
    await seed(swapRecord());

    await expect(refundMakerV2Swap("swap1", deps)).resolves.toEqual({ state: "broadcast", txid });
    // Straight to the script path: no cooperative attempt first.
    expect(sdk.constructRefund).toHaveBeenCalledTimes(1);
    expect(sdk.constructRefund).toHaveBeenCalledWith(
      expect.objectContaining({ cooperative: false, outputAddress: "tlq1qqrefundaddress" }),
    );
    expect(await getMakerV2SwapRecord("swap1")).toMatchObject({
      status: "transaction.confirmed",
      refundTxid: txid,
      refundTxHex: `hex-${txid}`,
    });

    // Still idempotent: answered from the record.
    sdk.constructRefund.mockClear();
    await expect(refundMakerV2Swap("swap1", deps)).resolves.toEqual({ state: "broadcast", txid });
    expect(sdk.constructRefund).not.toHaveBeenCalled();
  });

  it("refunds every unpaid live status at exactly the timeout block", async () => {
    tip = TIMEOUT_HEIGHT;
    for (const status of SUBMARINE_UNPAID_LIVE_STATUSES) {
      clearStorage();
      sdk.status = status;
      sdk.constructRefund.mockReset().mockResolvedValue(refundTx("cd".repeat(32)));
      await seed(swapRecord());
      await expect(refundMakerV2Swap("swap1", deps), status).resolves.toMatchObject({
        state: "broadcast",
      });
    }
  });

  it("refuses a live swap before its timeout block", async () => {
    sdk.status = "transaction.confirmed";
    tip = TIMEOUT_HEIGHT - 1;
    await seed(swapRecord());
    await expect(refundMakerV2Swap("swap1", deps)).resolves.toEqual({
      state: "not-refundable",
      status: "transaction.confirmed",
    });
    expect(sdk.constructRefund).not.toHaveBeenCalled();
  });

  it("refuses a live swap when the tip cannot be read", async () => {
    sdk.status = "transaction.confirmed";
    tip = Number.NaN;
    await seed(swapRecord());
    await expect(refundMakerV2Swap("swap1", deps)).resolves.toMatchObject({
      state: "not-refundable",
    });
    expect(sdk.constructRefund).not.toHaveBeenCalled();
  });

  it("never refunds on height alone while the maker pays, has paid, or is unknown", async () => {
    tip = TIMEOUT_HEIGHT + 500;
    const excluded = [
      ...SUBMARINE_MAKER_PAYING_STATUSES,
      "transaction.refunded",
      "",
      "invoice.someFutureStatus",
    ];
    expect(excluded).toEqual(
      expect.arrayContaining([
        "invoice.pending",
        "invoice.paid",
        "transaction.claim.pending",
        "transaction.claimed",
      ]),
    );
    for (const status of excluded) {
      expect(SUBMARINE_UNPAID_LIVE_STATUSES.has(status), status).toBe(false);
      clearStorage();
      sdk.status = status;
      await seed(swapRecord());
      await expect(refundMakerV2Swap("swap1", deps), status).resolves.toEqual({
        state: "not-refundable",
        status,
      });
    }
    expect(sdk.constructRefund).not.toHaveBeenCalled();
  });

  it("takes a timed-out live asset lockup through the asset refund, never the BTC one", async () => {
    // Past the timeout an unpaid L-USDT lockup is refundable like a BTC one,
    // but only through the wallet-funded PSET path (maker-v2-asset-refund.test.ts).
    sdk.status = "transaction.confirmed";
    tip = TIMEOUT_HEIGHT + 500;
    await seed(swapRecord({ pairId: "L-USDT/BTC" }));
    await expect(refundMakerV2Swap("swap1", deps)).rejects.toThrow(/lockup is not on/);
    expect(sdk.constructRefund).not.toHaveBeenCalled();
  });

  it("shares one attempt between concurrent callers", async () => {
    sdk.constructRefund.mockResolvedValue(refundTx("ee".repeat(32)));
    await seed(swapRecord());
    await Promise.all([refundMakerV2Swap("swap1", deps), refundMakerV2Swap("swap1", deps)]);
    expect(sdk.constructRefund).toHaveBeenCalledTimes(1);
  });
});

describe("maker-v2 watcher", () => {
  beforeEach(() => {
    clearStorage();
    sdk.status = "invoice.failedToPay";
    sdk.constructRefund.mockReset();
    sdk.broadcast.mockReset().mockResolvedValue("ok");
    alarms.clear.mockClear();
    tip = 900;
  });

  it("stops itself when no swap needs watching", async () => {
    await seed(swapRecord({ fundedTxid: undefined }));
    await handleMakerV2WatchAlarm(deps);
    expect(alarms.clear).toHaveBeenCalledWith(MAKER_V2_WATCH_ALARM);
  });

  it("refunds a funded swap the maker failed", async () => {
    const txid = "ff".repeat(32);
    sdk.constructRefund.mockResolvedValue(refundTx(txid));
    await seed(swapRecord());
    await handleMakerV2WatchAlarm(deps);
    expect(await getMakerV2SwapRecord("swap1")).toMatchObject({
      status: "invoice.failedToPay",
      refundTxid: txid,
    });
  });

  it("refunds a live swap once its timeout block passes", async () => {
    const txid = "ef".repeat(32);
    sdk.status = "transaction.confirmed";
    tip = TIMEOUT_HEIGHT + 1;
    sdk.constructRefund.mockResolvedValue(refundTx(txid));
    await seed(swapRecord());
    await handleMakerV2WatchAlarm(deps);
    expect(sdk.constructRefund).toHaveBeenCalledWith(
      expect.objectContaining({ cooperative: false }),
    );
    expect(await getMakerV2SwapRecord("swap1")).toMatchObject({
      status: "transaction.confirmed",
      refundTxid: txid,
    });
  });

  it("leaves a live swap alone before its timeout block", async () => {
    sdk.status = "transaction.confirmed";
    tip = TIMEOUT_HEIGHT - 1;
    await seed(swapRecord());
    await handleMakerV2WatchAlarm(deps);
    expect(sdk.constructRefund).not.toHaveBeenCalled();
    expect((await getMakerV2SwapRecord("swap1"))?.lastError).toBeUndefined();
  });

  it("leaves a swap the maker is paying alone past its timeout", async () => {
    sdk.status = "invoice.pending";
    tip = TIMEOUT_HEIGHT + 500;
    await seed(swapRecord());
    await handleMakerV2WatchAlarm(deps);
    expect(sdk.constructRefund).not.toHaveBeenCalled();
  });

  it("records a settled swap and leaves it alone", async () => {
    sdk.status = "transaction.claimed";
    await seed(swapRecord());
    await handleMakerV2WatchAlarm(deps);
    expect((await getMakerV2SwapRecord("swap1"))?.status).toBe("transaction.claimed");
    expect(sdk.constructRefund).not.toHaveBeenCalled();
  });

  it("waits while the wallet is locked", async () => {
    await seed(swapRecord());
    await handleMakerV2WatchAlarm({ ...deps, getMnemonic: async () => null });
    expect(sdk.constructRefund).not.toHaveBeenCalled();
    expect(alarms.clear).not.toHaveBeenCalled();
  });
});

// A signet invoice and its payment hash: the hop payout of a USDT-RGB sell.
const HOP_INVOICE =
  "lntbs476160n1p43n8pgdp8ddskcetfv3hhxampwqs8yetkv4e8xefqwdmkzuqnp4qwveczq4f9q9pj47ey3wjdt4vlsk76jreecz4srms75z79feew0m7pp5msd6fjymsp0rwtdfj752uped5cvpyxskg9g0l5l0ttczndj5yn7qsp5adec0qys5lea3lnj6qazhcug4xrf4unkutyd9raju7q549spgh3s9qyysgqcqzd8xqrpc8rzjqwpnjxjfs472wstd23t38l4dxcs8relq3x5lfdswexg45t0hxkexjttpuvqqq8qqqgqqqqlgqqqqqqqqfqrzjq0337wkjj3akg6gftl590g3e2ng5agp96v4d4t3ja9ehfgsduxjx6flfeuqq0rgqqyqqqqlgqqqqqqqqfqrzjqdd04vnxhapq59969r9tjffd405n8q46v6kxm65yxp8rsks3hjxnyxslcyqqp8qqqcqqqqlgqqqqqqqqfqnxrsumlwe2kg6k6rq6ngpcl2yufc0sz2wcvxjqur2tnmxdvzh578ax7skf4ellkv3xtue9p2udkey2a5wf8hsycxrnlvvph249f06eqqqfdn5z";
const HOP_HASH = "dc1ba4c89b805e372da997a8ae072da618121a164150ffd3ef5af029b65424fc";

function reverseRecord(over: Partial<MakerV2SwapRecord> = {}): MakerV2SwapRecord {
  return swapRecord({
    id: "rev1",
    kind: "reverse",
    pairId: "BTC/BTC",
    address: "tb1plockup",
    invoice: HOP_INVOICE,
    preimageHash: HOP_HASH,
    fundedTxid: undefined,
    createdAt: 2,
    ...over,
  });
}

describe("maker-v2 claims awaiting unlock", () => {
  const notify = vi.fn(async () => "n1");

  beforeEach(() => {
    clearStorage();
    sdk.status = "invoice.failedToPay";
    notify.mockClear();
    (chrome as unknown as { notifications: { create: typeof notify } }).notifications = {
      create: notify,
    };
  });

  it("counts a hop payout once its submarine is funded, and nothing else", () => {
    const submarine = swapRecord({ invoice: HOP_INVOICE, pairId: "USDT-RGB/BTC" });
    expect(swapsAwaitingClaim({ rev1: reverseRecord() })).toHaveLength(0);
    expect(
      swapsAwaitingClaim({ rev1: reverseRecord(), swap1: submarine }).map((r) => r.id),
    ).toEqual(["rev1"]);
    expect(
      swapsAwaitingClaim({ rev1: reverseRecord({ claimTxid: "cc".repeat(32) }), swap1: submarine }),
    ).toHaveLength(0);
    expect(
      swapsAwaitingClaim({ rev1: reverseRecord({ status: "transaction.mempool" }) }),
    ).toHaveLength(1);
    expect(
      swapsAwaitingClaim({ rev1: reverseRecord({ status: "invoice.expired" }), swap1: submarine }),
    ).toHaveLength(0);
  });

  it("flags a locked wallet's pending claim once and clears it on unlock", async () => {
    await seed(reverseRecord({ status: "transaction.mempool" }));
    const locked = { ...deps, getMnemonic: async () => null };
    const key = STORAGE_KEYS.MAKER_V2_CLAIMS_AWAITING_UNLOCK;

    await handleMakerV2WatchAlarm(locked);
    await handleMakerV2WatchAlarm(locked);
    expect((await chrome.storage.local.get(key))[key]).toBe(1);
    expect(notify).toHaveBeenCalledTimes(1);

    await handleMakerV2WatchAlarm(deps);
    expect((await chrome.storage.local.get(key))[key]).toBeUndefined();
  });

  it("does not flag a locked wallet with nothing to claim", async () => {
    await seed(swapRecord());
    await handleMakerV2WatchAlarm({ ...deps, getMnemonic: async () => null });
    const key = STORAGE_KEYS.MAKER_V2_CLAIMS_AWAITING_UNLOCK;
    expect((await chrome.storage.local.get(key))[key]).toBeUndefined();
    expect(notify).not.toHaveBeenCalled();
  });
});

describe("maker-v2 funding never seen on chain", () => {
  let addressTxCount = 0;
  const shared = vi.mocked(fetch).getMockImplementation()!;

  beforeEach(() => {
    clearStorage();
    sdk.status = "swap.expired";
    addressTxCount = 0;
    vi.mocked(fetch).mockImplementation(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/blocks/tip/height")) return new Response(String(tip));
      if (/\/address\/[^/]+$/.test(url)) {
        return Response.json({
          chain_stats: { tx_count: addressTxCount },
          mempool_stats: { tx_count: 0 },
        });
      }
      if (url.endsWith("/txs")) return Response.json([]);
      return new Response("not found", { status: 404 });
    });
  });
  afterEach(() => {
    vi.mocked(fetch).mockImplementation(shared);
  });

  const unrecorded = (over: Partial<MakerV2SwapRecord> = {}) =>
    swapRecord({
      pairId: "BTC/BTC",
      address: "tb1qlockup",
      fundedTxid: undefined,
      fundingStartedAt: Date.now() - 2 * 60 * 60_000,
      ...over,
    });
  const sweep = () =>
    refreshMakerV2SwapStatuses("abandon ".repeat(11) + "about", Date.now(), { force: true });
  const listed = async () => (await listMakerV2Swaps()).find((swap) => swap.id === "swap1");

  it("hints an expired, unseen funding without changing what is watched", async () => {
    await seed(unrecorded());
    await sweep();
    const record = await getMakerV2SwapRecord("swap1");
    expect(record?.fundingNotSeenAt).toBeTypeOf("number");
    expect(isSubmarineActive(record!)).toBe(true);
    expect(await listed()).toMatchObject({
      fundingNotSeen: true,
      funded: true,
      fundingUnresolved: true,
      refundable: false,
    });
  });

  it("drops the hint once anything touches the lockup address", async () => {
    await seed(unrecorded());
    await sweep();
    addressTxCount = 1;
    await sweep();
    expect((await getMakerV2SwapRecord("swap1"))?.fundingNotSeenAt).toBeUndefined();
    expect((await listed())?.fundingNotSeen).toBeUndefined();
  });

  it("gives no hint inside the grace period or while the maker holds the swap open", async () => {
    await seed(unrecorded({ fundingStartedAt: Date.now() - 60_000 }));
    await sweep();
    expect((await getMakerV2SwapRecord("swap1"))?.fundingNotSeenAt).toBeUndefined();
    sdk.status = "swap.created";
    await seed(unrecorded());
    await sweep();
    expect((await getMakerV2SwapRecord("swap1"))?.fundingNotSeenAt).toBeUndefined();
  });

  it("ignores a stale hint once a lockup txid is recorded", async () => {
    await seed(unrecorded({ fundedTxid: "aa".repeat(32), fundingNotSeenAt: 1 }));
    expect((await listed())?.fundingNotSeen).toBeUndefined();
  });
});

describe("maker-v2 swap list", () => {
  beforeEach(() => {
    clearStorage();
    tip = 900;
  });

  it("shows a live swap past its timeout as refundable", async () => {
    await seed(swapRecord({ status: "transaction.confirmed" }));
    tip = TIMEOUT_HEIGHT;
    const current = await makerV2TipForListing();
    expect(current).toEqual([{ chain: "liquid", network: "signet", height: TIMEOUT_HEIGHT }]);
    const [swap] = await listMakerV2Swaps(current);
    expect(swap).toMatchObject({
      refundable: true,
      timedOut: true,
      timeoutBlockHeight: TIMEOUT_HEIGHT,
    });
  });

  it("keeps a live swap unrefundable before its timeout or without a tip", async () => {
    await seed(swapRecord({ status: "transaction.confirmed" }));
    const [early] = await listMakerV2Swaps({ network: "signet", height: TIMEOUT_HEIGHT - 1 });
    expect(early).toMatchObject({ refundable: false, timedOut: false });
    const [unknown] = await listMakerV2Swaps(null);
    expect(unknown).toMatchObject({ refundable: false, timedOut: false });
    const [otherChain] = await listMakerV2Swaps({ network: "mainnet", height: TIMEOUT_HEIGHT });
    expect(otherChain).toMatchObject({ refundable: false, timedOut: false });
  });

  it("does not show a swap the maker is paying as refundable", async () => {
    await seed(swapRecord({ status: "invoice.pending" }));
    expect(await makerV2TipForListing()).toBeNull();
    const [swap] = await listMakerV2Swaps({ network: "signet", height: TIMEOUT_HEIGHT + 500 });
    expect(swap).toMatchObject({ refundable: false, timedOut: false });
  });

  it("still shows a failed swap as refundable without a tip", async () => {
    await seed(swapRecord({ status: "invoice.failedToPay" }));
    const [swap] = await listMakerV2Swaps();
    expect(swap).toMatchObject({ refundable: true, timedOut: false });
  });
});

describe("maker-v2 reverse swaps are claimed, not refunded", () => {
  // The claim itself is covered in maker-v2-reverse-claim.test.ts.
  it("refuses to refund a reverse swap", async () => {
    clearStorage();
    await seed(
      swapRecord({ id: "rev1", kind: "reverse", pairId: "BTC/L-BTC", fundedTxid: undefined }),
    );
    await expect(refundMakerV2Swap("rev1", deps)).rejects.toThrow(/claimed, not refunded/);
  });
});

describe("maker-v2 refund recovery regressions", () => {
  const txid = "de".repeat(32);
  const saved = () =>
    swapRecord({
      refundTxid: txid,
      refundTxHex: "saved-refund",
      refundBroadcastAt: 1,
      status: "transaction.refunded",
    });
  beforeEach(() => {
    clearStorage();
    sdk.status = "transaction.confirmed";
    sdk.statusError = null;
    sdk.constructRefund.mockReset().mockResolvedValue(refundTx(txid));
    sdk.broadcast.mockReset().mockResolvedValue("ok");
    alarms.clear.mockClear();
    posted.length = 0;
    known.clear();
    confirmed.clear();
    postError = null;
    tip = TIMEOUT_HEIGHT + 10;
  });

  it.each(["manual", "watcher"])(
    "%s refunds a matured lockup while the maker is offline",
    async (mode) => {
      sdk.statusError = new Error("maker offline");
      await seed(swapRecord({ status: "transaction.confirmed" }));
      if (mode === "manual") await refundMakerV2Swap("swap1", deps);
      else await handleMakerV2WatchAlarm(deps);
      expect(sdk.constructRefund).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ cooperative: false }),
      );
      expect((await getMakerV2SwapRecord("swap1"))?.refundTxid).toBe(txid);
    },
  );

  it("refunds offline even before the first status was persisted", async () => {
    sdk.statusError = new Error("maker offline");
    await seed(swapRecord());
    await refundMakerV2Swap("swap1", deps);
    expect(sdk.constructRefund).toHaveBeenCalledWith(
      expect.objectContaining({ cooperative: false }),
    );
  });

  it.each([TIMEOUT_HEIGHT - 1, Number.NaN])(
    "does not bypass the timelock offline at height %s",
    async (height) => {
      tip = height;
      sdk.statusError = new Error("maker offline");
      await seed(swapRecord({ status: "invoice.failedToPay" }));
      await expect(refundMakerV2Swap("swap1", deps)).resolves.toMatchObject({
        state: "not-refundable",
      });
      expect(sdk.constructRefund).not.toHaveBeenCalled();
    },
  );

  it.each([...SUBMARINE_MAKER_PAYING_STATUSES])(
    "preserves the paying guard offline for %s",
    async (status) => {
      sdk.statusError = new Error("maker offline");
      await seed(swapRecord({ status }));
      await refundMakerV2Swap("swap1", deps);
      expect(sdk.constructRefund).not.toHaveBeenCalled();
    },
  );

  it("rebroadcasts a dropped refund while locked, with the maker offline and account on another network", async () => {
    sdk.statusError = new Error("maker offline");
    await seed(saved());
    await chrome.storage.local.set({
      [STORAGE_KEYS.PROTOCOLS]: { liquid: { network: "mainnet" } },
    });
    await handleMakerV2WatchAlarm({ ...deps, getMnemonic: async () => null });
    expect(posted).toEqual(["saved-refund"]);
    expect(sdk.constructRefund).not.toHaveBeenCalled();
    expect(isSubmarineActive((await getMakerV2SwapRecord("swap1"))!)).toBe(true);
  });

  it("follows a mempool refund through confirmation and reports pending until then", async () => {
    await seed(saved());
    known.add(txid);
    await handleMakerV2WatchAlarm(deps);
    expect(posted).toEqual([]);
    expect((await listMakerV2Swaps())[0]).toMatchObject({
      refunded: false,
      refundTxid: txid,
      refundable: false,
    });
    confirmed.add(txid);
    await handleMakerV2WatchAlarm(deps);
    const record = (await getMakerV2SwapRecord("swap1"))!;
    expect(record.refundConfirmedAt).toBeTypeOf("number");
    expect(isSubmarineActive(record)).toBe(false);
    expect((await listMakerV2Swaps())[0].refunded).toBe(true);
    await expect(refundMakerV2Swap("swap1", deps)).resolves.toEqual({ state: "confirmed", txid });
    await handleMakerV2WatchAlarm(deps);
    expect(alarms.clear).toHaveBeenCalledWith(MAKER_V2_WATCH_ALARM);
  });

  it("resumes a dropped refund after a worker restart", async () => {
    await seed(saved());
    vi.resetModules();
    const fresh = await import("@/background/maker-v2-settle");
    await fresh.handleMakerV2WatchAlarm({ ...deps, getMnemonic: async () => null });
    expect(posted).toEqual(["saved-refund"]);
  });

  it("keeps signed refund bytes after an ambiguous input-spent error", async () => {
    await seed(saved());
    postError = "bad-txns-inputs-missingorspent";
    await expect(refundMakerV2Swap("swap1", deps)).rejects.toThrow(/missingorspent/);
    expect(await getMakerV2SwapRecord("swap1")).toMatchObject({
      refundTxid: txid,
      refundTxHex: "saved-refund",
    });
    postError = null;
    await refundMakerV2Swap("swap1", deps);
    expect(posted).toEqual(["saved-refund", "saved-refund"]);
    expect(sdk.constructRefund).not.toHaveBeenCalled();
  });
});
