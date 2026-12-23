/**
 * Test the Bitcoin refund when the maker has refunded its side of a chain
 * swap (`transaction.refunded.*`) or its lockup was lost. The fixture puts
 * the Bitcoin lockup at output 1. The SDK, maker and Esplora are mocked.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({
  status: "transaction.refunded.confirmed" as string,
  fromChain: vi.fn(),
  constructRefund: vi.fn(),
  recoverSwapAuth: vi.fn(),
  broadcasts: [] as string[],
}));

vi.mock("kaleidoswap", () => {
  class SwapClient {
    apiKeyId = undefined;
    apiKeyEnvironment = undefined;
    constructor(public url: string) {}
    static forKaleidoMaker(opts: { makerUrl: string }) {
      return new SwapClient(opts.makerUrl);
    }
    async swap() {
      return { status: sdk.status };
    }
    recoverSwapAuth = sdk.recoverSwapAuth;
    free() {}
  }
  return {
    init: vi.fn(async () => undefined),
    SwapClient,
    SwapMasterKey: {
      fromWalletMnemonic: () => ({
        deriveSwapKey: (i: bigint) => ({
          publicKey: `02${String(i).padStart(64, "0")}`,
          secretKey: `secret-${i}`,
        }),
      }),
    },
    SwapScript: {
      fromChain: (...args: unknown[]) => {
        sdk.fromChain(...args);
        return { constructRefund: sdk.constructRefund, free: () => undefined };
      },
    },
  };
});

import {
  estimateRefundFeeSat,
  handleMakerV2WatchAlarm,
  previewMakerV2Refund,
  refundMakerV2Swap,
  reviewedFeeRate,
  REFUND_VBYTES_COOPERATIVE,
  type MakerV2SettleDeps,
} from "@/background/maker-v2-settle";
import {
  getMakerV2SwapRecord,
  isChainActive,
  isChainRefundAwaitingUser,
  isSubmarineRefundable,
  listMakerV2Swaps,
  type MakerV2SwapRecord,
} from "@/background/maker-v2";
import { makerRefundState, makerSwapsToRefund } from "@/components/swap/maker-refund-model";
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

const ID = "01AAAAAAAAAAAAAAAAAAAAAAAA";
const MNEMONIC = "abandon ".repeat(11) + "about";
const BTC_LOCK = "tb1pchainlockupaddress";
const FUND_TXID = "2b".repeat(32);
const CLAIM_TXID = "3c".repeat(32);
const REFUND_TXID = "4d".repeat(32);
const SPENDER = "5e".repeat(32);
const LOCK_SAT = 50_000;
const TIMEOUT = 2_000;

const net = {
  btcTip: 1_500,
  spentBy: null as string | null,
  claimOnChain: false,
  claimLookupFails: false,
  feeRate: 3,
};

vi.stubGlobal(
  "fetch",
  vi.fn(async (url: string, init?: RequestInit) => {
    const path = /\/api(\/.*)$/.exec(url)?.[1] ?? url.replace(/^https?:\/\/[^/]+/, "");
    if (path === "/blocks/tip/height") return new Response(String(net.btcTip));
    if (path === "/fee-estimates") return Response.json({ "2": net.feeRate, "1": net.feeRate });
    if (path === `/tx/${FUND_TXID}`) {
      return Response.json({
        status: { confirmed: true },
        vout: [
          { scriptpubkey_address: "tb1qchange", value: 12_345 },
          { scriptpubkey_address: BTC_LOCK, value: LOCK_SAT },
        ],
      });
    }
    if (path === `/tx/${FUND_TXID}/outspend/1`) {
      return Response.json(
        net.spentBy
          ? { spent: true, txid: net.spentBy, vin: 0, status: { confirmed: true } }
          : { spent: false },
      );
    }
    if (path === `/tx/${CLAIM_TXID}/status`) {
      if (net.claimLookupFails) return new Response("busy", { status: 503 });
      return net.claimOnChain
        ? Response.json({ confirmed: false })
        : new Response("not found", { status: 404 });
    }
    if (path === `/tx/${REFUND_TXID}/status`) return new Response("not found", { status: 404 });
    if (path === "/tx" && init?.method === "POST") return new Response(REFUND_TXID);
    return new Response("not found", { status: 404 });
  }),
);

function refundTx() {
  return {
    txid: () => REFUND_TXID,
    hex: () => "02000000refund",
    broadcast: vi.fn(async () => {
      sdk.broadcasts.push(REFUND_TXID);
      return REFUND_TXID;
    }),
    free: () => undefined,
  };
}

const LOCKUP_DETAILS = {
  swapTree: { claimLeaf: {}, refundLeaf: {} },
  lockupAddress: BTC_LOCK,
  serverPublicKey: "03cc",
  timeoutBlockHeight: TIMEOUT,
  amount: LOCK_SAT,
};

/** A funded record with the fields persisted by createMakerV2ChainSwap. */
function storedRecord(over: Partial<MakerV2SwapRecord> = {}): MakerV2SwapRecord {
  return {
    id: ID,
    kind: "chain",
    pairId: "BTC/L-USDT",
    address: BTC_LOCK,
    expectedAmount: LOCK_SAT,
    receiveAmount: 30_000_000,
    assetId: "a".repeat(64),
    feeAssetId: "b".repeat(64),
    swapAuth: "stored-swap-auth",
    refundKeyIndex: 4,
    claimKeyIndex: 5,
    claimAddress: "tex1qclaim",
    network: "signet",
    invoice: "",
    invoiceAmount: LOCK_SAT,
    createdAt: 1,
    preimageHash: "c".repeat(64),
    preimageNonce: "d".repeat(64),
    createResponse: { id: ID, claimDetails: {}, lockupDetails: LOCKUP_DETAILS },
    fundingStartedAt: 2,
    fundedTxid: FUND_TXID,
    status: "transaction.refunded.confirmed",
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

function deps(): MakerV2SettleDeps {
  return {
    getMnemonic: async () => MNEMONIC,
    getLiquidAddress: async () => "tex1qclaim",
    getBitcoinAddress: async () => "tb1qrefund",
  };
}

beforeEach(() => {
  clearStorage();
  sdk.status = "transaction.refunded.confirmed";
  sdk.broadcasts.length = 0;
  sdk.fromChain.mockClear();
  sdk.constructRefund.mockReset().mockImplementation(async () => refundTx());
  sdk.recoverSwapAuth.mockReset().mockResolvedValue("recovered-swap-auth");
  net.btcTip = 1_500;
  net.spentBy = null;
  net.claimOnChain = false;
  net.claimLookupFails = false;
  net.feeRate = 3;
});

describe("refundable-state detection", () => {
  it("recognizes a funded swap as refundable when the maker confirms its refund", async () => {
    const record = storedRecord();
    expect(isChainRefundAwaitingUser(record)).toBe(true);
    expect(isChainActive(record)).toBe(true);
    expect(isSubmarineRefundable(record)).toBe(true);
    await seed(record);
    const [swap] = await listMakerV2Swaps();
    expect(swap).toMatchObject({ refundable: true, refundAwaitingUser: true, refunded: false });
    expect(makerRefundState(swap)).toEqual({ kind: "available" });
    expect(makerSwapsToRefund([swap]).map((s) => s.id)).toEqual([ID]);
  });

  it("covers every maker refund sub-status, and a lost maker lockup with a dead claim", () => {
    for (const status of [
      "transaction.refunded",
      "transaction.refunded.mempool",
      "transaction.refunded.confirmed",
    ]) {
      expect(isChainRefundAwaitingUser(storedRecord({ status }))).toBe(true);
    }
    const lost = storedRecord({
      status: "transaction.server.confirmed",
      claimTxid: CLAIM_TXID,
      lockupLostAt: 9,
    });
    expect(isChainRefundAwaitingUser(lost)).toBe(true);
    expect(isSubmarineRefundable(lost)).toBe(true);
  });

  it("is not refundable once settled, refunding, taken, unfunded, live or an L-BTC lockup", () => {
    expect(isChainRefundAwaitingUser(storedRecord({ claimConfirmedAt: 9 }))).toBe(false);
    expect(isChainRefundAwaitingUser(storedRecord({ refundTxid: REFUND_TXID }))).toBe(false);
    expect(isChainRefundAwaitingUser(storedRecord({ refundConfirmedAt: 9 }))).toBe(false);
    expect(isChainRefundAwaitingUser(storedRecord({ ownLockupSpender: SPENDER }))).toBe(false);
    expect(
      isChainRefundAwaitingUser(
        storedRecord({ fundedTxid: undefined, fundingStartedAt: undefined }),
      ),
    ).toBe(false);
    expect(
      isChainRefundAwaitingUser(storedRecord({ status: "transaction.server.confirmed" })),
    ).toBe(false);
    expect(isChainRefundAwaitingUser(storedRecord({ pairId: "L-BTC/BTC" }))).toBe(false);
  });

  it("keeps an L-USDT lockup watched and refundable after the maker took its own back", () => {
    const record = storedRecord({ pairId: "L-USDT/BTC" });
    expect(isChainRefundAwaitingUser(record)).toBe(true);
    expect(isChainActive(record)).toBe(true);
    expect(isSubmarineRefundable(record)).toBe(true);
  });

  it("shows the block the refund leaf opens at once the maker refused to co-sign", async () => {
    await seed(storedRecord({ refundableAtHeight: TIMEOUT }));
    const [swap] = await listMakerV2Swaps();
    expect(makerRefundState(swap)).toEqual({ kind: "available-from-block", block: TIMEOUT });
  });
});

describe("refund review", () => {
  it("shows the lockup, the fee, what comes back and this wallet's own destination", async () => {
    await seed(storedRecord());
    const preview = await previewMakerV2Refund(ID, deps());
    expect(preview).toEqual({
      state: "ready",
      path: "cooperative",
      destination: "tb1qrefund",
      destinationAccount: { chain: "mutinynet", state: "off" },
      lockupTxid: FUND_TXID,
      lockupVout: 1,
      lockupSat: LOCK_SAT,
      lockupConfirmed: true,
      feeSatPerVb: 3,
      estimatedFeeSat: REFUND_VBYTES_COOPERATIVE * 3,
      receiveSat: LOCK_SAT - REFUND_VBYTES_COOPERATIVE * 3,
      timeoutBlockHeight: TIMEOUT,
      currentHeight: 1_500,
      blocksRemaining: 500,
      swapAuthStored: true,
    });
    // The address the review showed is the one the refund pays.
    expect((await getMakerV2SwapRecord(ID))?.refundAddress).toBe("tb1qrefund");
    expect(sdk.constructRefund).not.toHaveBeenCalled();
  });

  it("falls back to the refund leaf and counts the blocks after a cooperative refusal", async () => {
    await seed(storedRecord({ refundableAtHeight: TIMEOUT }));
    const preview = await previewMakerV2Refund(ID, deps());
    expect(preview).toMatchObject({ state: "waiting", path: "script", blocksRemaining: 500 });
    expect(estimateRefundFeeSat("script", 2)).toBeGreaterThan(
      estimateRefundFeeSat("cooperative", 2),
    );
  });

  it("reports a lockup already taken", async () => {
    await seed(storedRecord());
    net.spentBy = SPENDER;
    expect(await previewMakerV2Refund(ID, deps())).toEqual({
      state: "not-refundable",
      reason: "the lockup is already spent",
    });
  });
});

describe("refund request building", () => {
  it("never refunds unasked: the watcher and an unconfirmed request only surface it", async () => {
    await seed(storedRecord());
    expect(await refundMakerV2Swap(ID, deps())).toEqual({
      state: "awaiting-confirmation",
      status: "transaction.refunded.confirmed",
    });
    await handleMakerV2WatchAlarm(deps());
    expect(sdk.constructRefund).not.toHaveBeenCalled();
    expect(sdk.broadcasts).toEqual([]);
  });

  it("builds the cooperative refund to the own address at no more than the reviewed rate", async () => {
    await seed(storedRecord());
    net.feeRate = 9;
    const outcome = await refundMakerV2Swap(ID, deps(), undefined, {
      userConfirmed: true,
      maxFeeSatPerVb: 4,
    });
    expect(outcome).toEqual({ state: "broadcast", txid: REFUND_TXID });
    expect(sdk.fromChain).toHaveBeenCalledWith(
      "bitcoin",
      "signet",
      "lockup",
      LOCKUP_DETAILS,
      `02${"4".padStart(64, "0")}`,
    );
    expect(sdk.constructRefund).toHaveBeenCalledTimes(1);
    const params = sdk.constructRefund.mock.calls[0][0];
    expect(params).toMatchObject({
      outputAddress: "tb1qrefund",
      swapId: ID,
      keysSecretHex: "secret-4",
      swapAuth: "stored-swap-auth",
      makerBaseUrl: "https://maker.signet.kaleidoswap.com/v2",
      network: "signet",
      feeSatPerVb: 4,
    });
    // Cooperative first: the SDK's default path (POST /v2/swap/chain/{id}/refund).
    expect(params.cooperative).toBeUndefined();
    const record = await getMakerV2SwapRecord(ID);
    expect(record).toMatchObject({
      refundTxid: REFUND_TXID,
      refundTxHex: "02000000refund",
      refundApprovedAt: expect.any(Number),
      refundApprovedFeeRate: 4,
    });
    expect(sdk.broadcasts).toEqual([REFUND_TXID]);
  });

  it("recovers a missing X-Swap-Auth from the maker with the swap key", async () => {
    await seed(storedRecord({ swapAuth: undefined }));
    await refundMakerV2Swap(ID, deps(), undefined, { userConfirmed: true });
    expect(sdk.recoverSwapAuth).toHaveBeenCalledWith(ID, "secret-4");
    expect(sdk.constructRefund.mock.calls[0][0].swapAuth).toBe("recovered-swap-auth");
  });

  it("waits for the timeout after a refusal, then the watcher takes the refund leaf unasked again", async () => {
    await seed(storedRecord());
    sdk.constructRefund.mockReset().mockRejectedValueOnce(new Error("maker refused"));
    expect(await refundMakerV2Swap(ID, deps(), undefined, { userConfirmed: true })).toEqual({
      state: "waiting",
      refundableAtHeight: TIMEOUT,
      currentHeight: 1_500,
    });
    expect((await getMakerV2SwapRecord(ID))?.refundableAtHeight).toBe(TIMEOUT);

    net.btcTip = TIMEOUT;
    sdk.constructRefund.mockReset().mockImplementation(async () => refundTx());
    sdk.constructRefund.mockRejectedValueOnce(new Error("maker refused"));
    await handleMakerV2WatchAlarm(deps());
    const calls = sdk.constructRefund.mock.calls.map((call) => call[0].cooperative);
    expect(calls).toEqual([undefined, false]);
    expect((await getMakerV2SwapRecord(ID))?.refundTxid).toBe(REFUND_TXID);
  });

  it("refunds past a dead claim, but never past a claim the chain has", async () => {
    const dead = storedRecord({ claimTxid: CLAIM_TXID, lockupLostAt: 9 });
    await seed(dead);
    await expect(refundMakerV2Swap(ID, deps())).rejects.toThrow(/claim out/);
    net.claimOnChain = true;
    await expect(refundMakerV2Swap(ID, deps(), undefined, { userConfirmed: true })).rejects.toThrow(
      /on chain/,
    );
    net.claimOnChain = false;
    expect(await refundMakerV2Swap(ID, deps(), undefined, { userConfirmed: true })).toEqual({
      state: "broadcast",
      txid: REFUND_TXID,
    });
  });

  it("records a lockup taken by someone else and stops offering the refund", async () => {
    await seed(storedRecord());
    net.spentBy = SPENDER;
    expect(await refundMakerV2Swap(ID, deps(), undefined, { userConfirmed: true })).toMatchObject({
      state: "not-refundable",
    });
    const record = await getMakerV2SwapRecord(ID);
    expect(record?.ownLockupSpender).toBe(SPENDER);
    expect(isSubmarineRefundable(record!)).toBe(false);
    expect(sdk.constructRefund).not.toHaveBeenCalled();
  });

  it("caps the fee rate at the reviewed one, never under the floor", () => {
    expect(reviewedFeeRate(9, 4)).toBe(4);
    expect(reviewedFeeRate(2, 4)).toBe(2);
    expect(reviewedFeeRate(9, undefined)).toBe(9);
    expect(reviewedFeeRate(9, 0.1)).toBe(1.5);
  });
});

describe("an approved refund behind a dead claim", () => {
  it("is resumed by the watcher without asking again", async () => {
    await seed(storedRecord({ claimTxid: CLAIM_TXID, refundApprovedAt: 5 }));
    await handleMakerV2WatchAlarm(deps());
    expect(sdk.broadcasts).toEqual([REFUND_TXID]);
  });

  it("is not built when the chain cannot say whether the claim is out", async () => {
    net.claimLookupFails = true;
    await seed(storedRecord({ claimTxid: CLAIM_TXID, refundApprovedAt: 5 }));
    await handleMakerV2WatchAlarm(deps());
    await expect(refundMakerV2Swap(ID, deps(), undefined, { userConfirmed: true })).rejects.toThrow(
      /503/,
    );
    expect(sdk.broadcasts).toEqual([]);
  });

  it("is not built while the claim is on chain", async () => {
    net.claimOnChain = true;
    await seed(storedRecord({ claimTxid: CLAIM_TXID, refundApprovedAt: 5 }));
    await handleMakerV2WatchAlarm(deps());
    expect(sdk.broadcasts).toEqual([]);
  });
});
