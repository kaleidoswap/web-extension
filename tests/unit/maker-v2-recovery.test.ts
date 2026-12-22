/**
 * Swap-key indices must never be handed out twice. After a reinstall the
 * local counter is gone and the maker is the only record of which indices
 * this seed has used, so the first allocation asks it, and Recover swaps
 * rebuilds the records a refund needs.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const maker = vi.hoisted(() => ({
  highestIndex: -1 as number,
  restoreIndexError: null as Error | null,
  restored: [] as unknown[],
  restoreCalls: [] as Array<{ xpub: string; path: string | undefined }>,
  createRequests: [] as unknown[],
  reverseInvoiceSats: 50_000,
  /** The invoice's payment hash; null echoes the hash the wallet asked for. */
  reverseInvoiceHash: null as string | null,
  reverseRequests: [] as Array<{ preimageHash: string }>,
  /** The nonce map as stored when the maker was asked to create. */
  noncesAtCreate: null as unknown,
}));

vi.mock("@getalby/lightning-tools", () => ({
  decodeInvoice: (invoice: string) =>
    invoice === "lntbs1reverse"
      ? {
          satoshi: maker.reverseInvoiceSats,
          paymentHash: maker.reverseInvoiceHash ?? maker.reverseRequests.at(-1)?.preimageHash ?? "",
        }
      : { satoshi: 50_000 },
}));

vi.mock("kaleidoswap", () => {
  class SwapClient {
    apiKeyId = undefined;
    apiKeyEnvironment = undefined;
    constructor(public url: string) {}
    async swapRestoreIndex(xpub: string, path?: string) {
      maker.restoreCalls.push({ xpub, path });
      if (maker.restoreIndexError) throw maker.restoreIndexError;
      return { index: maker.highestIndex };
    }
    async swapRestore() {
      return maker.restored;
    }
    async createReverseSwap(_network: string, request: { preimageHash: string }) {
      maker.reverseRequests.push(request);
      maker.noncesAtCreate = (
        await chrome.storage.local.get(["makerV2ReversePreimageNonces"])
      ).makerV2ReversePreimageNonces;
      return {
        id: "rev-1",
        invoice: "lntbs1reverse",
        lockupAddress: "tlq1qreverselockup",
        refundPublicKey: "03".padEnd(66, "d"),
        swapTree: { claimLeaf: {}, refundLeaf: {} },
        timeoutBlockHeight: 3_000,
        onchainAmount: 49_500n,
        swapAuth: "ef".repeat(32),
      };
    }
    async createSubmarineSwap(_network: string, request: unknown) {
      maker.createRequests.push(request);
      return {
        id: `new-${maker.createRequests.length}`,
        address: "tlq1qlockup",
        expectedAmount: 50_500n,
        timeoutBlockHeight: 2_000n,
        swapAuth: "ab".repeat(32),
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
        derivePreimage: (index: bigint) => ({
          preimage: "99".repeat(32),
          sha256: index === 9n ? "ab".repeat(32) : "00".repeat(32),
          hash160: "",
        }),
      }),
    },
    SwapScript: {},
  };
});

import {
  assertReverseTerms,
  assertReverseInvoiceNetwork,
  createMakerV2ReverseSwap,
  preimageFromNonce,
  reversePreimageKey,
  createMakerV2SubmarineSwap,
  getMakerV2SwapRecord,
  recoverMakerV2Swaps,
  type MakerV2SwapRecord,
} from "@/background/maker-v2";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

import { clearStorage } from "./setup";

(chrome.runtime as unknown as { getURL: (p: string) => string }).getURL = (p) => p;

const MNEMONIC = "abandon ".repeat(11) + "about";

async function seed(extra: Record<string, unknown> = {}) {
  await chrome.storage.local.set({
    [STORAGE_KEYS.MAKER_V2_URL]: "https://maker.signet.kaleidoswap.com/v2",
    [STORAGE_KEYS.PROTOCOLS]: { liquid: { network: "testnet" } },
    ...extra,
  });
}

async function storedCounter(): Promise<unknown> {
  const stored = await chrome.storage.local.get([STORAGE_KEYS.MAKER_V2_NEXT_KEY_INDEX]);
  return stored[STORAGE_KEYS.MAKER_V2_NEXT_KEY_INDEX];
}

const restoredSubmarine = {
  id: "old-1",
  type: "submarine",
  status: "invoice.failedToPay",
  createdAt: 1_700_000_000n,
  from: "L-BTC",
  to: "BTC",
  invoice: "lntbs1old",
  refundDetails: {
    tree: { claimLeaf: { output: "aa", version: 196 }, refundLeaf: { output: "bb", version: 196 } },
    amount: 50_500n,
    keyIndex: 7,
    transaction: { id: "cd".repeat(32), vout: 0 },
    lockupAddress: "tlq1qoldlockup",
    serverPublicKey: "03".padEnd(66, "c"),
    timeoutBlockHeight: 1_234,
    blindingKey: "ef".repeat(32),
  },
};

describe("maker-v2 key index on a fresh install", () => {
  beforeEach(() => {
    clearStorage();
    maker.highestIndex = -1;
    maker.restoreIndexError = null;
    maker.restored = [];
    maker.restoreCalls.length = 0;
    maker.createRequests.length = 0;
  });

  it("starts past the highest index the maker has seen for this seed", async () => {
    maker.highestIndex = 4;
    await seed();
    const quote = await createMakerV2SubmarineSwap(MNEMONIC, {
      from: "L-BTC",
      to: "BTC",
      invoice: "lntbs1",
    });
    expect(maker.restoreCalls).toEqual([{ xpub: "tpubSWAPACCOUNT", path: "m" }]);
    expect((await getMakerV2SwapRecord(quote.id))?.refundKeyIndex).toBe(5);
    expect(await storedCounter()).toBe(6);
  });

  it("refuses to allocate when the maker cannot say", async () => {
    maker.restoreIndexError = new Error("503");
    await seed();
    await expect(
      createMakerV2SubmarineSwap(MNEMONIC, { from: "L-BTC", to: "BTC", invoice: "lntbs1" }),
    ).rejects.toThrow(/Refusing to pick a key/);
    expect(await storedCounter()).toBeUndefined();
    expect(maker.createRequests).toHaveLength(0);
  });

  it("does not ask again once a counter is stored", async () => {
    await seed({ [STORAGE_KEYS.MAKER_V2_NEXT_KEY_INDEX]: 2 });
    await createMakerV2SubmarineSwap(MNEMONIC, { from: "L-BTC", to: "BTC", invoice: "lntbs1" });
    expect(maker.restoreCalls).toHaveLength(0);
    expect(await storedCounter()).toBe(3);
  });

  it("stores a create response the SDK can parse back", async () => {
    await seed({ [STORAGE_KEYS.MAKER_V2_NEXT_KEY_INDEX]: 0 });
    const quote = await createMakerV2SubmarineSwap(MNEMONIC, {
      from: "L-BTC",
      to: "BTC",
      invoice: "lntbs1",
    });
    const record = await getMakerV2SwapRecord(quote.id);
    // Numbers, not bigint or decimal strings, and the credential is not
    // duplicated into it.
    expect(record?.createResponse).toEqual({
      id: quote.id,
      address: "tlq1qlockup",
      expectedAmount: 50_500,
      timeoutBlockHeight: 2_000,
    });
    expect(record?.swapAuth).toBe("ab".repeat(32));
  });
});

describe("maker-v2 swap recovery", () => {
  beforeEach(() => {
    clearStorage();
    maker.highestIndex = -1;
    maker.restoreIndexError = null;
    maker.restored = [];
    maker.restoreCalls.length = 0;
  });

  it("rebuilds a refundable record and raises the counter past every used index", async () => {
    maker.highestIndex = 5;
    maker.restored = [restoredSubmarine];
    await seed({ [STORAGE_KEYS.MAKER_V2_NEXT_KEY_INDEX]: 1 });

    const report = await recoverMakerV2Swaps(MNEMONIC);

    expect(report).toEqual({
      nextKeyIndex: 8,
      found: 1,
      recovered: ["old-1"],
      refundable: ["old-1"],
    });
    expect(await storedCounter()).toBe(8);
    const record = await getMakerV2SwapRecord("old-1");
    expect(record).toMatchObject({
      restored: true,
      refundKeyIndex: 7,
      network: "signet",
      fundedTxid: "cd".repeat(32),
      status: "invoice.failedToPay",
      createdAt: 1_700_000_000_000,
    });
    // The submarine create-response shape SwapScript.fromSubmarine parses.
    expect(record?.createResponse).toEqual({
      id: "old-1",
      address: "tlq1qoldlockup",
      bip21: "",
      acceptZeroConf: false,
      claimPublicKey: "03".padEnd(66, "c"),
      expectedAmount: 50_500,
      swapTree: restoredSubmarine.refundDetails.tree,
      timeoutBlockHeight: 1_234,
      blindingKey: "ef".repeat(32),
    });
  });

  it("leaves a swap it already has untouched and never lowers the counter", async () => {
    const local = {
      id: "old-1",
      pairId: "L-BTC/BTC",
      address: "tlq1qoldlockup",
      expectedAmount: 50_500,
      refundKeyIndex: 7,
      swapAuth: "keep-me",
      createResponse: { original: true },
      invoice: "lntbs1old",
      invoiceAmount: 50_000,
      createdAt: 1,
    } satisfies MakerV2SwapRecord;
    maker.highestIndex = 2;
    maker.restored = [restoredSubmarine];
    await seed({
      [STORAGE_KEYS.MAKER_V2_SWAPS]: { "old-1": local },
      [STORAGE_KEYS.MAKER_V2_NEXT_KEY_INDEX]: 20,
    });

    const report = await recoverMakerV2Swaps(MNEMONIC);

    expect(report.recovered).toEqual([]);
    expect(report.nextKeyIndex).toBe(20);
    expect(await getMakerV2SwapRecord("old-1")).toEqual(local);
  });
});

describe("maker-v2 reverse swaps", () => {
  beforeEach(() => {
    clearStorage();
    maker.reverseInvoiceSats = 50_000;
    maker.reverseInvoiceHash = null;
    maker.reverseRequests.length = 0;
    maker.noncesAtCreate = null;
    maker.restored = [];
  });

  it("checks the invoice against the requested amount and this wallet's preimage", () => {
    const ok = {
      amountSats: 50_000,
      preimageHash: "ab".repeat(32),
      invoice: { satoshi: 50_000, paymentHash: "AB".repeat(32) },
      onchainAmount: 49_500,
    };
    expect(() => assertReverseTerms(ok)).not.toThrow();
    expect(() =>
      assertReverseTerms({ ...ok, invoice: { ...ok.invoice, satoshi: 60_000 } }),
    ).toThrow(/not the 50000 sat requested/);
    expect(() =>
      assertReverseTerms({ ...ok, invoice: { ...ok.invoice, paymentHash: "cd".repeat(32) } }),
    ).toThrow(/not locked to this wallet's preimage/);
    expect(() => assertReverseTerms({ ...ok, onchainAmount: 40_000 })).toThrow(/below/);
    expect(() => assertReverseTerms({ ...ok, onchainAmount: 50_001 })).toThrow(/unusable/);
  });

  it("creates with a fresh random preimage and stores its nonce, never the preimage", async () => {
    await seed({ [STORAGE_KEYS.MAKER_V2_NEXT_KEY_INDEX]: 9 });
    const quote = await createMakerV2ReverseSwap(MNEMONIC, {
      amountSats: 50_000,
      claimAddress: "tlq1qclaim",
    });
    expect(quote).toEqual({
      id: "rev-1",
      invoice: "lntbs1reverse",
      invoiceAmount: 50_000,
      onchainAmount: 49_500,
      chain: "liquid",
      asset: "L-BTC",
    });
    const record = await getMakerV2SwapRecord("rev-1");
    const nonce = record?.preimageNonce ?? "";
    expect(nonce).toMatch(/^[0-9a-f]{64}$/);
    const preimage = preimageFromNonce(await reversePreimageKey(MNEMONIC), nonce);
    expect(maker.reverseRequests[0]).toEqual({
      from: "BTC",
      to: "L-BTC",
      preimageHash: preimage.sha256,
      claimPublicKey: "pub-9",
      invoiceAmount: 50_000n,
    });
    // Not the index-derived preimage of older swaps.
    expect(preimage.sha256).not.toBe("ab".repeat(32));
    expect(record).toMatchObject({
      kind: "reverse",
      refundKeyIndex: 9,
      preimageHash: preimage.sha256,
      claimAddress: "tlq1qclaim",
      expectedAmount: 49_500,
    });
    expect(JSON.stringify(record)).not.toContain(preimage.preimage);
    // The nonce was durable before the maker heard of the hash.
    expect(maker.noncesAtCreate).toEqual({
      [preimage.sha256]: { nonce, keyIndex: 9, createdAt: expect.any(Number) },
    });
    expect(await storedCounter()).toBe(10);
  });

  it("recovers a lost record of a random-preimage swap from its stored nonce", async () => {
    await seed({ [STORAGE_KEYS.MAKER_V2_NEXT_KEY_INDEX]: 4 });
    await createMakerV2ReverseSwap(MNEMONIC, { amountSats: 50_000, claimAddress: "tlq1qclaim" });
    const created = await getMakerV2SwapRecord("rev-1");
    // The record is cleared; the append-only nonce map is not.
    await chrome.storage.local.set({ [STORAGE_KEYS.MAKER_V2_SWAPS]: {} });
    maker.restored = [
      {
        id: "rev-1",
        type: "reverse",
        status: "transaction.confirmed",
        from: "BTC",
        to: "L-BTC",
        claimDetails: {
          tree: { claimLeaf: {}, refundLeaf: {} },
          amount: 49_500n,
          keyIndex: 4,
          lockupAddress: "tlq1qreverselockup",
          serverPublicKey: "03".padEnd(66, "d"),
          timeoutBlockHeight: 3_000,
          preimageHash: created?.preimageHash,
        },
      },
    ];
    const report = await recoverMakerV2Swaps(MNEMONIC);
    expect(report.recovered).toEqual(["rev-1"]);
    expect(await getMakerV2SwapRecord("rev-1")).toMatchObject({
      preimageHash: created?.preimageHash,
      preimageNonce: created?.preimageNonce,
      restored: true,
    });
  });

  it("stores nothing when the maker's invoice is not bound to the preimage", async () => {
    maker.reverseInvoiceHash = "cd".repeat(32);
    await seed({ [STORAGE_KEYS.MAKER_V2_NEXT_KEY_INDEX]: 9 });
    await expect(
      createMakerV2ReverseSwap(MNEMONIC, { amountSats: 50_000, claimAddress: "tlq1qclaim" }),
    ).rejects.toThrow(/preimage/);
    expect(await getMakerV2SwapRecord("rev-1")).toBeNull();
  });

  it("recovers a reverse swap only when its preimage re-derives from the seed", async () => {
    const claimDetails = (keyIndex: number) => ({
      tree: { claimLeaf: {}, refundLeaf: {} },
      amount: 49_500n,
      keyIndex,
      lockupAddress: "tlq1qreverselockup",
      serverPublicKey: "03".padEnd(66, "d"),
      timeoutBlockHeight: 3_000,
      preimageHash: "ab".repeat(32),
    });
    maker.restored = [
      {
        id: "rev-ours",
        type: "reverse",
        status: "transaction.confirmed",
        from: "BTC",
        to: "L-BTC",
        claimDetails: claimDetails(9),
      },
      {
        id: "rev-other",
        type: "reverse",
        status: "transaction.confirmed",
        from: "BTC",
        to: "L-BTC",
        claimDetails: claimDetails(4),
      },
    ];
    await seed({ [STORAGE_KEYS.MAKER_V2_NEXT_KEY_INDEX]: 0 });
    const report = await recoverMakerV2Swaps(MNEMONIC);
    expect(report.recovered).toEqual(["rev-ours"]);
    expect(report.nextKeyIndex).toBe(10);
    expect((await getMakerV2SwapRecord("rev-ours"))?.createResponse).toMatchObject({
      lockupAddress: "tlq1qreverselockup",
      refundPublicKey: "03".padEnd(66, "d"),
      onchainAmount: 49_500,
      timeoutBlockHeight: 3_000,
    });
  });
});

describe("legacy submarine refund data repair", () => {
  const legacy = (): MakerV2SwapRecord => ({
    id: "old-1",
    pairId: "L-BTC/BTC",
    address: "tlq1qoldlockup",
    expectedAmount: 50_500,
    refundKeyIndex: 7,
    swapAuth: "keep-me",
    invoice: "lntbs1old",
    invoiceAmount: 50_000,
    createdAt: 1,
    fundedTxid: "cd".repeat(32),
    status: "invoice.failedToPay",
    refundAddress: "wallet-refund-address",
    lastError: "missing script",
  });
  beforeEach(() => {
    clearStorage();
    maker.highestIndex = 7;
    maker.restoreIndexError = null;
    maker.restored = [restoredSubmarine];
  });

  it("fills only the missing create response, preserving credentials and settlement state", async () => {
    const local = legacy();
    await seed({ [STORAGE_KEYS.MAKER_V2_SWAPS]: { "old-1": local } });
    const report = await recoverMakerV2Swaps(MNEMONIC);
    const repaired = await getMakerV2SwapRecord("old-1");
    expect(repaired).toMatchObject(local);
    expect(repaired?.createResponse).toMatchObject({
      id: "old-1",
      address: local.address,
      expectedAmount: local.expectedAmount,
      timeoutBlockHeight: 1234,
      swapTree: restoredSubmarine.refundDetails.tree,
    });
    expect(repaired?.restored).toBeUndefined();
    expect(report.recovered).toEqual(["old-1"]);
    expect(report.refundable).toEqual(["old-1"]);
    expect((await recoverMakerV2Swaps(MNEMONIC)).recovered).toEqual([]);
  });

  it.each([
    { network: "mainnet" as const },
    { address: "different-address" },
    { refundKeyIndex: 8 },
    { expectedAmount: 1 },
    { pairId: "L-USDT/BTC" },
    { kind: "reverse" as const },
  ])("does not graft mismatching restore data onto a local record: %j", async (patch) => {
    const local = { ...legacy(), ...patch };
    await seed({ [STORAGE_KEYS.MAKER_V2_SWAPS]: { "old-1": local } });
    expect((await recoverMakerV2Swaps(MNEMONIC)).recovered).toEqual([]);
    expect(await getMakerV2SwapRecord("old-1")).toEqual(local);
  });
});

describe("reverse invoice network", () => {
  it("rejects mainnet invoices for signet and vice versa", () => {
    expect(() => assertReverseInvoiceNetwork("lnbc500u1test", "signet")).toThrow(/network/);
    expect(() => assertReverseInvoiceNetwork("lntbs500u1test", "mainnet")).toThrow(/network/);
    expect(() => assertReverseInvoiceNetwork("lntb500u1test", "signet")).toThrow(/network/);
    expect(() => assertReverseInvoiceNetwork("lntbs500u1test", "signet")).not.toThrow();
    expect(() => assertReverseInvoiceNetwork("LNBC500U1TEST", "mainnet")).not.toThrow();
  });
});
