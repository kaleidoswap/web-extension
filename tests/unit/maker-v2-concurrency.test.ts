/**
 * Concurrency and reinstall safety of maker-v2 state, under Chrome-like
 * storage (every read an independent snapshot — see helpers/snapshot-storage).
 *
 * - Every mutation of the shared swap map survives every other: patches to
 *   one record, writes to different records, creation, funding, recovery.
 * - Key indices are allocated one at a time.
 * - No two reverse swaps share a preimage — not under concurrency, not after a
 *   reinstall with an understated maker answer, not from stale recovery data —
 *   while records from before random preimages keep their index derivation.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const maker = vi.hoisted(() => ({
  highestIndex: -1,
  restoreCalls: 0,
  restored: [] as unknown[],
  /** When set, swap/restore waits for this before answering. */
  restoreGate: null as Promise<void> | null,
  created: 0,
  /** When set, every create answers with this id. */
  forcedId: null as string | null,
  submarineRequests: [] as Array<{ refundPublicKey: string }>,
  reverseRequests: [] as Array<{ preimageHash: string; claimPublicKey: string }>,
}));

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

vi.mock("@getalby/lightning-tools", () => ({
  // "lntbs1rev:<payment hash>" is a 50,000 sat reverse invoice for that hash.
  decodeInvoice: (invoice: string) =>
    invoice.startsWith("lntbs1rev:")
      ? { satoshi: 50_000, paymentHash: invoice.slice("lntbs1rev:".length) }
      : { satoshi: 50_000, paymentHash: "aa".repeat(32) },
}));

vi.mock("kaleidoswap", () => {
  class SwapClient {
    apiKeyId = undefined;
    apiKeyEnvironment = undefined;
    constructor(public url: string) {}
    async swapRestoreIndex() {
      maker.restoreCalls += 1;
      await tick();
      return { index: maker.highestIndex };
    }
    async swapRestore() {
      if (maker.restoreGate) await maker.restoreGate;
      return maker.restored;
    }
    async createSubmarineSwap(_network: string, request: { refundPublicKey: string }) {
      maker.submarineRequests.push(request);
      await tick();
      maker.created += 1;
      return {
        id: maker.forcedId ?? `sub-${maker.created}`,
        address: "tlq1qlockup",
        expectedAmount: 50_500n,
        timeoutBlockHeight: 2_000n,
      };
    }
    async createReverseSwap(
      _network: string,
      request: { preimageHash: string; claimPublicKey: string },
    ) {
      maker.reverseRequests.push(request);
      await tick();
      maker.created += 1;
      return {
        id: maker.forcedId ?? `rev-${maker.created}`,
        invoice: `lntbs1rev:${request.preimageHash}`,
        lockupAddress: "tlq1qreverselockup",
        refundPublicKey: "03".padEnd(66, "d"),
        swapTree: { claimLeaf: {}, refundLeaf: {} },
        timeoutBlockHeight: 3_000,
        onchainAmount: 49_500n,
      };
    }
    free() {}
  }
  return {
    init: vi.fn(async () => undefined),
    SwapClient,
    SwapMasterKey: {
      fromWalletMnemonic: () => ({
        masterXpub: () => "tpubSWAPACCOUNT",
        deriveSwapKey: (index: bigint) => ({
          publicKey: `pub-${index}`,
          secretKey: "11".repeat(32),
        }),
        // The pre-nonce scheme: one preimage per index.
        derivePreimage: (index: bigint) => ({
          preimage: `legacy-preimage-${index}`,
          sha256: index.toString(16).padStart(2, "0").repeat(32),
          hash160: "",
        }),
      }),
    },
    SwapScript: {},
  };
});

import {
  createMakerV2ReverseSwap,
  createMakerV2SubmarineSwap,
  getMakerV2SwapRecord,
  loadMakerV2Swaps,
  markMakerV2SwapFunded,
  reserveMakerV2Funding,
  recoverMakerV2Swaps,
  updateMakerV2Swap,
  type MakerV2SwapRecord,
} from "@/background/maker-v2";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

import { useSnapshotStorage } from "./helpers/snapshot-storage";
import { clearStorage } from "./setup";

useSnapshotStorage();

(chrome.runtime as unknown as { getURL: (p: string) => string }).getURL = (p) => p;

const MNEMONIC = "abandon ".repeat(11) + "about";

function record(id: string, over: Partial<MakerV2SwapRecord> = {}): MakerV2SwapRecord {
  return {
    id,
    pairId: "L-BTC/BTC",
    address: "tlq1qlockup",
    expectedAmount: 50_500,
    refundKeyIndex: 0,
    network: "signet",
    invoice: "lntbs1",
    invoiceAmount: 50_000,
    createdAt: 1,
    ...over,
  };
}

async function seed(extra: Record<string, unknown> = {}) {
  await chrome.storage.local.set({
    [STORAGE_KEYS.MAKER_V2_URL]: "https://maker.signet.kaleidoswap.com/v2",
    [STORAGE_KEYS.PROTOCOLS]: { liquid: { network: "testnet" } },
    ...extra,
  });
}

async function counter(): Promise<unknown> {
  const stored = await chrome.storage.local.get([STORAGE_KEYS.MAKER_V2_NEXT_KEY_INDEX]);
  return stored[STORAGE_KEYS.MAKER_V2_NEXT_KEY_INDEX];
}

/** Simulate a reinstall: local state gone, configuration re-entered. */
async function reinstall() {
  clearStorage();
  await seed();
}

beforeEach(async () => {
  clearStorage();
  maker.highestIndex = -1;
  maker.restoreCalls = 0;
  maker.restored = [];
  maker.restoreGate = null;
  maker.created = 0;
  maker.forcedId = null;
  maker.submarineRequests.length = 0;
  maker.reverseRequests.length = 0;
});

describe("maker-v2 storage: concurrent writers never lose each other's changes", () => {
  it("stores the approving website together with its reverse swap and maker", async () => {
    await seed();
    const dapp = {
      origin: "https://app.example",
      makerUrl: "https://maker.signet.kaleidoswap.com/v2",
    };
    const quote = await createMakerV2ReverseSwap(MNEMONIC, {
      amountSats: 50_000,
      claimAddress: "tlq1qclaim",
      dapp,
    });
    expect(await getMakerV2SwapRecord(quote.id)).toMatchObject({
      dappOrigin: dapp.origin,
      dappMakerUrl: dapp.makerUrl,
      invoice: quote.invoice,
    });
  });

  it("requires a fresh approval when the maker changed before creation", async () => {
    await seed();
    await expect(
      createMakerV2ReverseSwap(MNEMONIC, {
        amountSats: 50_000,
        claimAddress: "tlq1qclaim",
        dapp: { origin: "https://app.example", makerUrl: "https://old-maker.example/v2" },
      }),
    ).rejects.toThrow("maker changed");
    expect(maker.reverseRequests).toHaveLength(0);
    expect(await loadMakerV2Swaps()).toEqual({});
  });

  it("keeps both patches to one record", async () => {
    await seed({ [STORAGE_KEYS.MAKER_V2_SWAPS]: { race: record("race") } });
    await Promise.all([
      updateMakerV2Swap("race", { claimTxid: "claim-id", claimTxHex: "claim-hex" }),
      updateMakerV2Swap("race", { status: "transaction.confirmed" }),
    ]);
    expect(await getMakerV2SwapRecord("race")).toMatchObject({
      claimTxid: "claim-id",
      claimTxHex: "claim-hex",
      status: "transaction.confirmed",
    });
  });

  it("keeps patches to different records", async () => {
    await seed({
      [STORAGE_KEYS.MAKER_V2_SWAPS]: { a: record("a"), b: record("b", { refundKeyIndex: 1 }) },
    });
    await Promise.all([
      updateMakerV2Swap("a", { status: "invoice.failedToPay" }),
      markMakerV2SwapFunded("b", "fe".repeat(32)),
      updateMakerV2Swap("a", { lastError: "boom" }),
    ]);
    expect(await getMakerV2SwapRecord("a")).toMatchObject({
      status: "invoice.failedToPay",
      lastError: "boom",
    });
    expect((await getMakerV2SwapRecord("b"))?.fundedTxid).toBe("fe".repeat(32));
  });

  it("keeps a record created while another is patched", async () => {
    await seed({
      [STORAGE_KEYS.MAKER_V2_SWAPS]: { a: record("a") },
      [STORAGE_KEYS.MAKER_V2_NEXT_KEY_INDEX]: 1,
    });
    const [quote] = await Promise.all([
      createMakerV2SubmarineSwap(MNEMONIC, { from: "L-BTC", to: "BTC", invoice: "lntbs1" }),
      updateMakerV2Swap("a", { status: "swap.expired" }),
      updateMakerV2Swap("a", { lastError: "late" }),
    ]);
    const swaps = await loadMakerV2Swaps();
    expect(Object.keys(swaps).sort()).toEqual(["a", quote.id].sort());
    expect(swaps.a).toMatchObject({ status: "swap.expired", lastError: "late" });
  });

  it("does not let recovery's older view overwrite writes made while it waited", async () => {
    let open!: () => void;
    maker.restoreGate = new Promise<void>((resolve) => (open = resolve));
    maker.highestIndex = 2;
    // The maker restores "a" with an old status; the local copy moves on.
    maker.restored = [
      {
        id: "a",
        type: "submarine",
        status: "transaction.mempool",
        refundDetails: { keyIndex: 0, lockupAddress: "tlq1qlockup", amount: 50_500 },
      },
      {
        id: "old",
        type: "submarine",
        status: "invoice.failedToPay",
        refundDetails: {
          keyIndex: 2,
          lockupAddress: "tlq1qold",
          amount: 50_500,
          transaction: { id: "cd".repeat(32) },
        },
      },
    ];
    await seed({
      [STORAGE_KEYS.MAKER_V2_SWAPS]: { a: record("a") },
      [STORAGE_KEYS.MAKER_V2_NEXT_KEY_INDEX]: 5,
    });

    const recovery = recoverMakerV2Swaps(MNEMONIC);
    await tick();
    await updateMakerV2Swap("a", { status: "transaction.claimed", fundedTxid: "ab".repeat(32) });
    const created = await createMakerV2SubmarineSwap(MNEMONIC, {
      from: "L-BTC",
      to: "BTC",
      invoice: "lntbs1",
    });
    open();
    const report = await recovery;

    const swaps = await loadMakerV2Swaps();
    expect(Object.keys(swaps).sort()).toEqual(["a", "old", created.id].sort());
    expect(swaps.a).toMatchObject({ status: "transaction.claimed", fundedTxid: "ab".repeat(32) });
    expect(swaps[created.id].refundKeyIndex).toBe(5);
    expect(report.recovered).toEqual(["old"]);
    // Stale maker data never lowers the counter below what was allocated.
    expect(report.nextKeyIndex).toBe(6);
    expect(await counter()).toBe(6);
  });
});

describe("maker-v2 key indices and reverse preimages", () => {
  it("gives two simultaneous submarine creates different indices", async () => {
    await seed({ [STORAGE_KEYS.MAKER_V2_NEXT_KEY_INDEX]: 9 });
    await Promise.all([
      createMakerV2SubmarineSwap(MNEMONIC, { from: "L-BTC", to: "BTC", invoice: "lntbs1" }),
      createMakerV2SubmarineSwap(MNEMONIC, { from: "L-BTC", to: "BTC", invoice: "lntbs1" }),
    ]);
    expect(maker.submarineRequests.map((r) => r.refundPublicKey).sort()).toEqual([
      "pub-10",
      "pub-9",
    ]);
    expect(await counter()).toBe(11);
  });

  it("gives two simultaneous reverse creates different indices and preimages", async () => {
    await seed({ [STORAGE_KEYS.MAKER_V2_NEXT_KEY_INDEX]: 9 });
    const quotes = await Promise.all([
      createMakerV2ReverseSwap(MNEMONIC, { amountSats: 50_000, claimAddress: "tlq1qclaim" }),
      createMakerV2ReverseSwap(MNEMONIC, { amountSats: 50_000, claimAddress: "tlq1qclaim" }),
    ]);
    const records = await Promise.all(quotes.map((q) => getMakerV2SwapRecord(q.id)));
    expect(records.map((r) => r?.refundKeyIndex).sort()).toEqual([10, 9]);
    const hashes = new Set(records.map((r) => r?.preimageHash));
    expect(hashes.size).toBe(2);
    expect(new Set(maker.reverseRequests.map((r) => r.preimageHash))).toEqual(hashes);
    expect(new Set(records.map((r) => r?.preimageNonce)).size).toBe(2);
    const stored = await chrome.storage.local.get([STORAGE_KEYS.MAKER_V2_REVERSE_NONCES]);
    expect(Object.keys(stored[STORAGE_KEYS.MAKER_V2_REVERSE_NONCES] as object).sort()).toEqual(
      [...hashes].sort(),
    );
  });

  it("allocates distinct indices when two first creates race on a fresh install", async () => {
    maker.highestIndex = 3;
    await seed();
    await Promise.all([
      createMakerV2SubmarineSwap(MNEMONIC, { from: "L-BTC", to: "BTC", invoice: "lntbs1" }),
      createMakerV2SubmarineSwap(MNEMONIC, { from: "L-BTC", to: "BTC", invoice: "lntbs1" }),
    ]);
    expect(maker.submarineRequests.map((r) => r.refundPublicKey).sort()).toEqual([
      "pub-4",
      "pub-5",
    ]);
    expect(await counter()).toBe(6);
  });

  it("never reuses a preimage after a reinstall with an understated maker answer", async () => {
    await seed({ [STORAGE_KEYS.MAKER_V2_NEXT_KEY_INDEX]: 7 });
    const first = await createMakerV2ReverseSwap(MNEMONIC, {
      amountSats: 50_000,
      claimAddress: "tlq1qclaim",
    });
    const before = await getMakerV2SwapRecord(first.id);
    expect(before?.refundKeyIndex).toBe(7);

    await reinstall();
    // The maker has seen index 7, and says 6.
    maker.highestIndex = 6;
    const second = await createMakerV2ReverseSwap(MNEMONIC, {
      amountSats: 50_000,
      claimAddress: "tlq1qclaim",
    });
    const after = await getMakerV2SwapRecord(second.id);
    // The key index is reused — the documented, fund-safe cost of trusting
    // the maker's answer after storage loss...
    expect(after?.refundKeyIndex).toBe(7);
    // ...but the preimage is not, and neither is the old index derivation.
    expect(after?.preimageHash).not.toBe(before?.preimageHash);
    expect(after?.preimageHash).not.toBe("07".repeat(32));
    expect(maker.reverseRequests[1].preimageHash).toBe(after?.preimageHash);
  });

  it("never reuses a preimage from stale recovery data", async () => {
    await seed({ [STORAGE_KEYS.MAKER_V2_NEXT_KEY_INDEX]: 3 });
    const first = await createMakerV2ReverseSwap(MNEMONIC, {
      amountSats: 50_000,
      claimAddress: "tlq1qclaim",
    });
    const firstHash = (await getMakerV2SwapRecord(first.id))?.preimageHash;
    // Recovery against a maker whose answer predates that swap.
    maker.highestIndex = 1;
    maker.restored = [];
    const report = await recoverMakerV2Swaps(MNEMONIC);
    expect(report.nextKeyIndex).toBe(4);
    const second = await createMakerV2ReverseSwap(MNEMONIC, {
      amountSats: 50_000,
      claimAddress: "tlq1qclaim",
    });
    const secondRecord = await getMakerV2SwapRecord(second.id);
    expect(secondRecord?.refundKeyIndex).toBe(4);
    expect(secondRecord?.preimageHash).not.toBe(firstHash);
  });

  it("still recovers a swap from before random preimages by its index derivation", async () => {
    maker.highestIndex = 9;
    maker.restored = [
      {
        id: "legacy",
        type: "reverse",
        status: "transaction.confirmed",
        from: "BTC",
        to: "L-BTC",
        claimDetails: {
          keyIndex: 9,
          amount: 49_500,
          lockupAddress: "tlq1qreverselockup",
          serverPublicKey: "03".padEnd(66, "d"),
          timeoutBlockHeight: 3_000,
          preimageHash: "09".repeat(32),
        },
      },
    ];
    await seed();
    const report = await recoverMakerV2Swaps(MNEMONIC);
    expect(report.recovered).toEqual(["legacy"]);
    const recovered = await getMakerV2SwapRecord("legacy");
    expect(recovered).toMatchObject({ preimageHash: "09".repeat(32), refundKeyIndex: 9 });
    expect(recovered?.preimageNonce).toBeUndefined();
  });
});

describe("maker-v2 against a hostile maker", () => {
  it("refuses a create whose id collides with a stored swap, leaving that swap intact", async () => {
    await seed({ [STORAGE_KEYS.MAKER_V2_NEXT_KEY_INDEX]: 5 });
    const existing = record("sub-taken", { refundKeyIndex: 4, refundTxid: "ab".repeat(32) });
    await chrome.storage.local.set({ [STORAGE_KEYS.MAKER_V2_SWAPS]: { "sub-taken": existing } });
    maker.forcedId = "sub-taken";

    await expect(
      createMakerV2SubmarineSwap(MNEMONIC, { from: "L-BTC", to: "BTC", invoice: "lntbs1" }),
    ).rejects.toThrow(/already holds/);
    await expect(
      createMakerV2ReverseSwap(MNEMONIC, { amountSats: 50_000, claimAddress: "tlq1qclaim" }),
    ).rejects.toThrow(/already holds/);
    expect(await getMakerV2SwapRecord("sub-taken")).toEqual(existing);
  });

  it("refuses a key index the maker reports far past this wallet's", async () => {
    maker.highestIndex = 2 ** 31;
    await seed();
    await expect(
      createMakerV2SubmarineSwap(MNEMONIC, { from: "L-BTC", to: "BTC", invoice: "lntbs1" }),
    ).rejects.toThrow(/refusing to skip/);
    expect(maker.submarineRequests).toEqual([]);
    expect(await counter()).toBeUndefined();

    maker.highestIndex = 200_000;
    await expect(
      createMakerV2SubmarineSwap(MNEMONIC, { from: "L-BTC", to: "BTC", invoice: "lntbs1" }),
    ).rejects.toThrow(/refusing to skip/);
    expect(await counter()).toBeUndefined();
  });

  it("refuses recovery that would push the key counter past the cap", async () => {
    await seed({ [STORAGE_KEYS.MAKER_V2_NEXT_KEY_INDEX]: 3 });
    maker.highestIndex = 2 ** 31 - 1;
    await expect(recoverMakerV2Swaps(MNEMONIC)).rejects.toThrow(/refusing to skip/);
    expect(await counter()).toBe(3);
    expect(await loadMakerV2Swaps()).toEqual({});
  });
});

describe("durable funding reservations", () => {
  beforeEach(async () => {
    clearStorage();
    await seed({ [STORAGE_KEYS.MAKER_V2_SWAPS]: { one: record("one"), two: record("two") } });
  });
  it("allows only one concurrent attempt for the same swap", async () => {
    const results = await Promise.allSettled([
      reserveMakerV2Funding("one"),
      reserveMakerV2Funding("one"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await getMakerV2SwapRecord("one"))?.fundingStartedAt).toBeGreaterThan(0);
    // Persistent reservation, including after an ambiguous failure/restart.
    await expect(reserveMakerV2Funding("one")).rejects.toThrow("already started");
  });
  it("rejects a second swap funded for the same invoice", async () => {
    await reserveMakerV2Funding("one");
    await expect(reserveMakerV2Funding("two")).rejects.toThrow("invoice already has");
  });
});
