/**
 * Lightning → USDT-RGB: the create-time terms check and the claim, against a
 * mocked swap SDK, a mocked RGB-L1 wallet and a stateful Esplora.
 *
 * Same rule as the BTC claim — the preimage leaves only in a broadcast,
 * against a lock confirmed on this wallet's Esplora, with the claim stored
 * first — plus the RGB steps: the wallet accepts the lock before anything is
 * built, the colored spend must pay the whole lock to this wallet, and the
 * wallet is told about the broadcast before it happens.
 */

import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({
  status: "transaction.mempool" as string,
  lockTxid: "1a".repeat(32) as string | null,
  handedLock: { consignment: "Y29uc2lnbm1lbnQ=", txid: "1a".repeat(32), vout: 1 },
  handedFor: [] as string[][],
  rpcUrls: [] as string[],
  prepareRgbClaim: vi.fn(),
  finalizeClaim: vi.fn(),
  broadcast: vi.fn(),
  preimage: "99".repeat(32),
  hash: "af834b2357bae6ad7eccd35c0a050538af38b19023275f58d1f3b39e4d1a0435",
  events: [] as string[],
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
      sdk.rpcUrls.push(this.url);
      return { status: sdk.status };
    }
    async reverseTx() {
      sdk.rpcUrls.push(this.url);
      return sdk.lockTxid ? { id: sdk.lockTxid, hex: "maker-supplied-hex-is-ignored" } : null;
    }
    async getReverseRgbLock(id: string, swapAuth: string) {
      sdk.rpcUrls.push(this.url);
      sdk.handedFor.push([id, swapAuth]);
      return sdk.handedLock;
    }
    free() {}
  }
  return {
    init: vi.fn(async () => undefined),
    SwapClient,
    SwapMasterKey: {
      fromWalletMnemonic: () => ({
        deriveSwapKey: () => ({ publicKey: "02".padEnd(66, "a"), secretKey: "11".repeat(32) }),
        derivePreimage: () => ({ preimage: sdk.preimage, sha256: sdk.hash, hash160: "" }),
        masterXpub: () => "tpubTEST",
      }),
    },
    SwapScript: {
      fromReverse: () => ({ prepareRgbClaim: sdk.prepareRgbClaim, free: () => undefined }),
    },
  };
});

import {
  claimMakerV2ReverseSwap,
  supportsRgbHtlcWallet,
  type MakerV2SettleDeps,
  type RgbHtlcOperation,
  type RgbHtlcWallet,
} from "@/background/maker-v2-settle";
import {
  getMakerV2SwapRecord,
  isReverseActive,
  recordChain,
  rgbLockFromCreate,
  USDT_RGB_CONTRACTS,
  type MakerV2RgbLock,
  type MakerV2SwapRecord,
} from "@/background/maker-v2";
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

const MNEMONIC = "abandon ".repeat(11) + "about";
const ESPLORA = "https://esplora.example/signet/api";
const CONTRACT = USDT_RGB_CONTRACTS.signet!;
const LOCK_ADDRESS = "tb1plockaddress";
const LOCK_TXID = "1a".repeat(32);
const CLAIM_TXID = "3c".repeat(32);
const LOCK_OUTPOINT = `${LOCK_TXID}:1`;
const AMOUNT = 40_000_000;

const LOCK: MakerV2RgbLock = {
  assetId: CONTRACT,
  amount: AMOUNT,
  recipientId: "tb:wvout:lock",
  blinding: "123456789",
  htlcSat: 600,
  claimFeeRate: 2,
  transportEndpoints: ["rpcs://proxy.example/0.2/json-rpc"],
  minConfirmations: 1,
};

// ── Esplora ────────────────────────────────────────────────────────────────

const chain = {
  lock: { confirmed: true, value: 600, address: LOCK_ADDRESS } as {
    confirmed: boolean;
    value: number;
    address: string;
  } | null,
  tip: 2_002,
  outspend: { spent: false } as { spent?: boolean },
  claim: null as null | "mempool" | "confirmed",
  posted: [] as string[],
};

vi.stubGlobal(
  "fetch",
  vi.fn(async (url: string, init?: RequestInit) => {
    if (!url.startsWith(ESPLORA)) return new Response("wrong backend", { status: 500 });
    const path = url.slice(ESPLORA.length);
    if (path === "/blocks/tip/height") return new Response(String(chain.tip));
    if (path === "/fee-estimates") return Response.json({ "2": 3 });
    if (path === `/tx/${LOCK_TXID}`) {
      if (!chain.lock) return new Response("not found", { status: 404 });
      return Response.json({
        status: chain.lock.confirmed
          ? { confirmed: true, block_height: 2_000 }
          : { confirmed: false },
        vout: [
          { scriptpubkey_address: "tb1qchange", value: 10_000 },
          { scriptpubkey_address: chain.lock.address, value: chain.lock.value },
        ],
      });
    }
    if (path === `/tx/${LOCK_TXID}/outspend/1`) return Response.json(chain.outspend);
    if (path === `/tx/${LOCK_TXID}/hex`) return new Response("lockhex");
    if (path === `/tx/${CLAIM_TXID}/status`) {
      return chain.claim
        ? Response.json({ confirmed: chain.claim === "confirmed" })
        : new Response("not found", { status: 404 });
    }
    if (path === "/tx" && init?.method === "POST") {
      chain.posted.push(String(init.body));
      chain.claim = "mempool";
      return new Response(CLAIM_TXID);
    }
    return new Response("not found", { status: 404 });
  }),
);

// ── Claim transaction ──────────────────────────────────────────────────────

function le32(n: number): string {
  return [n, n >>> 8, n >>> 16, n >>> 24]
    .map((b) => (b & 0xff).toString(16).padStart(2, "0"))
    .join("");
}

/** A minimal Bitcoin transaction spending `txid:vout`. */
function btcSpendHex(txid: string, vout: number): string {
  const reversed = txid.match(/../g)?.reverse().join("") ?? "";
  return `02000000` + `01` + reversed + le32(vout) + `00` + `ffffffff` + `00` + `00000000`;
}

const CLAIM_HEX = btcSpendHex(LOCK_TXID, 1);

function claimTx() {
  return {
    txid: () => CLAIM_TXID,
    hex: () => CLAIM_HEX,
    broadcast: sdk.broadcast,
    free: () => undefined,
  };
}

function template(over: Record<string, unknown> = {}) {
  return {
    psbt: "cHNidP8BAHECAAAAAQ==",
    swapOutpoint: LOCK_OUTPOINT,
    swapInputIndex: 0,
    commitmentOutputIndex: 0,
    paymentOutputIndex: 1,
    assetId: CONTRACT,
    amount: BigInt(AMOUNT),
    paymentValue: 400n,
    maxFee: 600n,
    requiresFunding: false,
    ...over,
  };
}

// ── RGB-L1 wallet ─────────────────────────────────────────────────────────

function operation(over: Partial<RgbHtlcOperation> = {}): RgbHtlcOperation {
  return {
    operationId: "op1",
    coloredPsbt: "colored-psbt",
    txid: CLAIM_TXID,
    status: "prepared",
    broadcast: "not_attempted",
    allocations: [{ assetId: CONTRACT, vout: 1, amount: AMOUNT }],
    ...over,
  };
}

function makeWallet() {
  return {
    acceptRgbHtlcLock: vi.fn(async () => {
      sdk.events.push("accept");
      return { status: "accepted" as const };
    }),
    rgbHtlcPayoutAddress: vi.fn(async () => ({
      address: "tb1ppayout",
      recipientId: "tb:wvout:payout",
    })),
    prepareRgbHtlcSpend: vi.fn(async () => {
      sdk.events.push("prepare");
      return operation();
    }),
    getRgbHtlcOperation: vi.fn(async () => operation({ broadcast: "attempted" })),
    listRgbHtlcOperationsSpending: vi.fn(async (): Promise<RgbHtlcOperation[]> => []),
    markRgbHtlcBroadcast: vi.fn(async () => {
      sdk.events.push("mark");
    }),
    applyRgbHtlcOperation: vi.fn(async () => {
      sdk.events.push("apply");
    }),
    provideRgbHtlcReceive: vi.fn(async () => {
      sdk.events.push("provide");
      return { status: "provided" as const };
    }),
    abortRgbHtlcOperation: vi.fn(async () => {
      sdk.events.push("abort");
    }),
  } satisfies RgbHtlcWallet;
}

let wallet = makeWallet();

const deps: MakerV2SettleDeps = {
  getMnemonic: async () => MNEMONIC,
  getLiquidAddress: async () => "tlq1qqclaim",
  getBitcoinAddress: async () => "tb1qclaim",
  getRgbHtlcWallet: async () => wallet,
};

// ── Records ────────────────────────────────────────────────────────────────

function sha256Hex(hex: string): string {
  return bytesToHex(sha256(hexToBytes(hex)));
}

function rgbReverse(over: Partial<MakerV2SwapRecord> = {}): MakerV2SwapRecord {
  return {
    id: "rgb1",
    kind: "reverse",
    pairId: "BTC/USDT-RGB",
    address: LOCK_ADDRESS,
    expectedAmount: AMOUNT,
    assetId: CONTRACT,
    rgbLock: LOCK,
    refundKeyIndex: 4,
    network: "signet",
    invoice: "lntbs1",
    invoiceAmount: 50_000,
    createdAt: 1,
    preimageHash: sha256Hex(sdk.preimage),
    createResponse: {
      id: "rgb1",
      timeoutBlockHeight: 3_000,
      swapTree: { refundLeaf: { output: "02b80bb1" } },
    },
    status: "transaction.mempool",
    ...over,
  };
}

async function seed(record: MakerV2SwapRecord) {
  await chrome.storage.local.set({
    [STORAGE_KEYS.MAKER_V2_URL]: "https://maker.signet.kaleidoswap.com/v2",
    [STORAGE_KEYS.PROTOCOLS]: { rgbL1: { network: "mutinynet", indexerUrl: ESPLORA } },
    [STORAGE_KEYS.MAKER_V2_SWAPS]: { [record.id]: record },
  });
}

async function stored(id = "rgb1"): Promise<MakerV2SwapRecord> {
  const record = await getMakerV2SwapRecord(id);
  if (!record) throw new Error(`no record ${id}`);
  return record;
}

beforeEach(() => {
  clearStorage();
  wallet = makeWallet();
  sdk.status = "transaction.mempool";
  sdk.lockTxid = LOCK_TXID;
  sdk.events.length = 0;
  sdk.finalizeClaim.mockReset().mockImplementation(() => ({
    psbt: "final",
    swapInputIndex: 0,
    transaction: claimTx(),
  }));
  sdk.prepareRgbClaim.mockReset().mockImplementation(async () => ({
    template: () => template(),
    finalizeClaim: sdk.finalizeClaim,
    free: () => undefined,
  }));
  sdk.broadcast.mockReset().mockImplementation(async () => {
    const record = await getMakerV2SwapRecord("rgb1");
    sdk.events.push(record?.claimTxid === CLAIM_TXID ? "broadcast(stored)" : "broadcast(unstored)");
    chain.claim = "mempool";
    return CLAIM_TXID;
  });
  chain.lock = { confirmed: true, value: 600, address: LOCK_ADDRESS };
  chain.tip = 2_002;
  chain.outspend = { spent: false };
  chain.claim = null;
  chain.posted.length = 0;
  sdk.handedLock = { consignment: "Y29uc2lnbm1lbnQ=", txid: LOCK_TXID, vout: 1 };
  sdk.handedFor.length = 0;
  sdk.rpcUrls.length = 0;
});

// ── Create ─────────────────────────────────────────────────────────────────

describe("USDT-RGB reverse create: the RGB lock is checked against the pair", () => {
  const pair = { rate: 817, percentageFee: 0.5, lockupFee: 2_500_000 };
  const created = (over: Record<string, unknown> = {}) => ({
    onchainAmount: 38_000_000n,
    rgb: {
      assetId: CONTRACT,
      amount: 38_000_000n,
      recipientId: "tb:wvout:lock",
      blinding: "42",
      htlcSat: 600n,
      claimFeeRate: 2n,
      minConfirmations: 1,
      ...over,
    },
  });

  it("settles USDT-RGB on the Bitcoin chain", () => {
    expect(recordChain({ kind: "reverse", pairId: "BTC/USDT-RGB" })).toBe("bitcoin");
  });

  it("narrows a lock that matches the quote and the advertised rate", () => {
    expect(
      rgbLockFromCreate({ created: created(), contractId: CONTRACT, amountSats: 50_000, pair }),
    ).toEqual({
      assetId: CONTRACT,
      amount: 38_000_000,
      recipientId: "tb:wvout:lock",
      blinding: "42",
      htlcSat: 600,
      claimFeeRate: 2,
      minConfirmations: 1,
    });
  });

  it("refuses another contract", () => {
    expect(() =>
      rgbLockFromCreate({
        created: created({ assetId: "rgb:other" }),
        contractId: CONTRACT,
        amountSats: 50_000,
        pair,
      }),
    ).toThrow(/not USDT/);
  });

  it("refuses a lock that differs from the quoted amount", () => {
    expect(() =>
      rgbLockFromCreate({
        created: created({ amount: 1n }),
        contractId: CONTRACT,
        amountSats: 50_000,
        pair,
      }),
    ).toThrow(/does not match its quote/);
  });

  it("refuses a lock far below what the maker's own rate gives", () => {
    const low = { ...created({ amount: 10_000_000n }), onchainAmount: 10_000_000n };
    expect(() =>
      rgbLockFromCreate({ created: low, contractId: CONTRACT, amountSats: 50_000, pair }),
    ).toThrow(/outside/);
  });

  it("ignores a proxy an older maker still advertises", () => {
    const lock = rgbLockFromCreate({
      created: created({ transportEndpoints: ["rpcs://proxy.example/0.2/json-rpc"] }),
      contractId: CONTRACT,
      amountSats: 50_000,
      pair,
    });
    expect(lock.transportEndpoints).toBeUndefined();
  });
});

// ── Claim ──────────────────────────────────────────────────────────────────

describe("USDT-RGB claim", () => {
  it("waits while the lock is unconfirmed, without touching the RGB wallet", async () => {
    chain.lock = { confirmed: false, value: 600, address: LOCK_ADDRESS };
    await seed(rgbReverse());
    await expect(claimMakerV2ReverseSwap("rgb1", deps)).resolves.toMatchObject({
      state: "not-claimable",
    });
    expect(wallet.acceptRgbHtlcLock).not.toHaveBeenCalled();
    expect(sdk.prepareRgbClaim).not.toHaveBeenCalled();
  });

  it("waits for three confirmations before the preimage can leave", async () => {
    chain.tip = 2_001;
    await seed(rgbReverse());
    await expect(claimMakerV2ReverseSwap("rgb1", deps)).resolves.toMatchObject({
      state: "not-claimable",
      reason: "the lock has 2 of 3 confirmations",
    });
    expect(wallet.acceptRgbHtlcLock).not.toHaveBeenCalled();
  });

  it("waits while the maker has not locked", async () => {
    sdk.lockTxid = null;
    await seed(rgbReverse());
    await expect(claimMakerV2ReverseSwap("rgb1", deps)).resolves.toMatchObject({
      state: "not-claimable",
      reason: expect.stringMatching(/not locked/),
    });
  });

  it("refuses a lock output of the wrong value", async () => {
    chain.lock = { confirmed: true, value: 1, address: LOCK_ADDRESS };
    await seed(rgbReverse());
    await expect(claimMakerV2ReverseSwap("rgb1", deps)).rejects.toThrow(/not the 600 agreed/);
    expect(wallet.acceptRgbHtlcLock).not.toHaveBeenCalled();
  });

  it("keeps a claim private when the refund script is near expiry on reopening", async () => {
    chain.tip = 2_994;
    await seed(
      rgbReverse({
        createResponse: {
          timeoutBlockHeight: 9_000,
          swapTree: { refundLeaf: { output: "02b80bb1" } },
        },
      }),
    );
    await expect(claimMakerV2ReverseSwap("rgb1", deps)).rejects.toThrow("refund deadline");
    expect(sdk.finalizeClaim).not.toHaveBeenCalled();
    expect(sdk.broadcast).not.toHaveBeenCalled();
  });

  it.each([{ spent: true }, {}])(
    "requires a verified unspent RGB lock before publishing (%j)",
    async (outspend) => {
      chain.outspend = outspend;
      await seed(rgbReverse());
      await expect(claimMakerV2ReverseSwap("rgb1", deps)).rejects.toThrow("still unspent");
      expect(sdk.broadcast).not.toHaveBeenCalled();
    },
  );

  it("rechecks a saved claim if the worker stopped before publishing it", async () => {
    await seed(rgbReverse({ claimTxid: CLAIM_TXID, claimTxHex: CLAIM_HEX, rgbOperationId: "op1" }));
    chain.tip = 3_000;
    await expect(claimMakerV2ReverseSwap("rgb1", deps)).rejects.toThrow("refund deadline");
    expect(chain.posted).toEqual([]);
  });

  it("waits while the RGB wallet wants more confirmations", async () => {
    wallet.acceptRgbHtlcLock.mockResolvedValueOnce({ status: "awaitingConfirmations" } as never);
    await seed(rgbReverse());
    await expect(claimMakerV2ReverseSwap("rgb1", deps)).resolves.toMatchObject({
      state: "not-claimable",
    });
    expect(sdk.prepareRgbClaim).not.toHaveBeenCalled();
    expect((await stored()).rgbLockAcceptedAt).toBeUndefined();
  });

  it("does not claim a swap the maker gave up", async () => {
    sdk.status = "swap.expired";
    await seed(rgbReverse());
    await expect(claimMakerV2ReverseSwap("rgb1", deps)).resolves.toMatchObject({
      state: "not-claimable",
    });
    expect(wallet.acceptRgbHtlcLock).not.toHaveBeenCalled();
  });

  it("accepts, colors, stores, marks and broadcasts, then hands the payout over", async () => {
    await seed(rgbReverse());
    await expect(claimMakerV2ReverseSwap("rgb1", deps)).resolves.toEqual({
      state: "broadcast",
      txid: CLAIM_TXID,
    });

    expect(wallet.acceptRgbHtlcLock).toHaveBeenCalledWith({
      recipientId: LOCK.recipientId,
      consignmentEndpoint: LOCK.transportEndpoints![0],
      blinding: LOCK.blinding,
      minConfirmations: 1,
      assetId: CONTRACT,
      amount: AMOUNT,
      lockTxid: LOCK_TXID,
      lockVout: 1,
      assetSchema: "Bfa",
    });
    expect(sdk.handedFor).toEqual([]);
    expect(sdk.prepareRgbClaim).toHaveBeenCalledWith(
      expect.objectContaining({
        outputAddress: "tb1ppayout",
        funding: { kind: "htlcValue", feeRateSatVb: 2n },
        maxFee: 600n,
        bitcoinEsploraUrl: ESPLORA,
        // The lock bytes come from this wallet's Esplora, not the maker.
        lockupTxHex: "lockhex",
        network: "signet",
      }),
    );
    expect(wallet.prepareRgbHtlcSpend).toHaveBeenCalledWith({
      psbt: template().psbt,
      assetId: CONTRACT,
      outputIndex: 1,
      amount: AMOUNT,
      inputOutpoints: [LOCK_OUTPOINT],
    });
    expect(sdk.finalizeClaim).toHaveBeenCalledWith(
      {
        psbt: "colored-psbt",
        allocations: [{ assetId: CONTRACT, vout: 1, amount: BigInt(AMOUNT) }],
      },
      "11".repeat(32),
      sdk.preimage,
    );
    expect(sdk.events).toEqual([
      "accept",
      "prepare",
      "mark",
      "broadcast(stored)",
      "apply",
      "provide",
    ]);

    const record = await stored();
    expect(record).toMatchObject({
      claimTxid: CLAIM_TXID,
      claimTxHex: CLAIM_HEX,
      lockupTxid: LOCK_TXID,
      lockupVout: 1,
      claimAddress: "tb1ppayout",
      rgbPayoutRecipientId: "tb:wvout:payout",
      rgbOperationId: "op1",
    });
    expect(record.rgbProvidedAt).toBeTypeOf("number");
    expect(record.claimConfirmedAt).toBeUndefined();
    expect(isReverseActive(record)).toBe(true);
  });

  it("takes the lock consignment from the maker when the lock has no proxy", async () => {
    await seed(
      rgbReverse({ rgbLock: { ...LOCK, transportEndpoints: undefined }, swapAuth: "auth1" }),
    );
    await expect(claimMakerV2ReverseSwap("rgb1", deps)).resolves.toMatchObject({
      state: "broadcast",
    });
    expect(sdk.handedFor).toEqual([["rgb1", "auth1"]]);
    expect(wallet.acceptRgbHtlcLock).toHaveBeenCalledWith({
      recipientId: LOCK.recipientId,
      consignment: "Y29uc2lnbm1lbnQ=",
      blinding: LOCK.blinding,
      minConfirmations: 1,
      assetId: CONTRACT,
      amount: AMOUNT,
      lockTxid: LOCK_TXID,
      lockVout: 1,
      assetSchema: "Bfa",
    });
  });

  it("claims a website's saved swap with its original maker after a change of maker", async () => {
    const original = "https://old-maker.example/v2";
    await seed(
      rgbReverse({
        dappOrigin: "https://app.example",
        dappMakerUrl: original,
        rgbLock: { ...LOCK, transportEndpoints: undefined },
        swapAuth: "saved-credential",
      }),
    );
    await expect(claimMakerV2ReverseSwap("rgb1", deps)).resolves.toMatchObject({
      state: "broadcast",
    });
    expect(sdk.rpcUrls).toEqual([original, original, original]);
    expect(sdk.handedFor).toEqual([["rgb1", "saved-credential"]]);
    expect(sdk.prepareRgbClaim).toHaveBeenCalledWith(
      expect.objectContaining({ makerBaseUrl: original }),
    );
  });

  it("only offers the claim if the lazy adapter and the engine it loads can execute it", async () => {
    expect(await supportsRgbHtlcWallet(wallet)).toBe(true);
    expect(await supportsRgbHtlcWallet(null)).toBe(false);
    expect(
      await supportsRgbHtlcWallet({ ...wallet, missingMethods: async () => ["acceptRgbHtlcLock"] }),
    ).toBe(false);
  });

  it("refuses a maker consignment for another output", async () => {
    sdk.handedLock = { consignment: "Y29uc2lnbm1lbnQ=", txid: LOCK_TXID, vout: 0 };
    await seed(
      rgbReverse({ rgbLock: { ...LOCK, transportEndpoints: undefined }, swapAuth: "auth1" }),
    );
    await expect(claimMakerV2ReverseSwap("rgb1", deps)).rejects.toThrow(/another output/);
    expect(wallet.acceptRgbHtlcLock).not.toHaveBeenCalled();
  });

  it("does not apply an operation the RGB wallet already applied", async () => {
    wallet.getRgbHtlcOperation.mockResolvedValueOnce(
      operation({ status: "applied", broadcast: "observed" }),
    );
    await seed(rgbReverse());
    await claimMakerV2ReverseSwap("rgb1", deps);
    expect(sdk.events).toEqual(["accept", "prepare", "mark", "broadcast(stored)", "provide"]);
  });

  it("never broadcasts a colored spend that does not pay the whole lock to the payout", async () => {
    wallet.prepareRgbHtlcSpend.mockResolvedValueOnce(
      operation({ allocations: [{ assetId: CONTRACT, vout: 2, amount: AMOUNT }] }),
    );
    await seed(rgbReverse());
    await expect(claimMakerV2ReverseSwap("rgb1", deps)).rejects.toThrow(/whole lock/);
    expect(sdk.broadcast).not.toHaveBeenCalled();
    expect(wallet.markRgbHtlcBroadcast).not.toHaveBeenCalled();
    expect((await stored()).claimTxid).toBeUndefined();
  });

  it("never colors a template that spends something other than the verified lock", async () => {
    sdk.prepareRgbClaim.mockImplementationOnce(async () => ({
      template: () => template({ swapOutpoint: `${"ff".repeat(32)}:0` }),
      finalizeClaim: sdk.finalizeClaim,
      free: () => undefined,
    }));
    await seed(rgbReverse());
    await expect(claimMakerV2ReverseSwap("rgb1", deps)).rejects.toThrow(/verified lock/);
    expect(wallet.prepareRgbHtlcSpend).not.toHaveBeenCalled();
  });

  it("aborts a stale colored spend from an earlier pass before preparing a new one", async () => {
    wallet.listRgbHtlcOperationsSpending.mockResolvedValueOnce([operation({ operationId: "old" })]);
    await seed(rgbReverse({ rgbLockAcceptedAt: 5, claimAddress: "tb1ppayout" }));
    await claimMakerV2ReverseSwap("rgb1", deps);
    expect(wallet.abortRgbHtlcOperation).toHaveBeenCalledWith("old");
    expect(wallet.acceptRgbHtlcLock).not.toHaveBeenCalled();
    expect(wallet.rgbHtlcPayoutAddress).not.toHaveBeenCalled();
  });

  it("refuses to build a second claim over one the RGB wallet saw broadcast", async () => {
    wallet.listRgbHtlcOperationsSpending.mockResolvedValueOnce([
      operation({ operationId: "old", broadcast: "attempted" }),
    ]);
    await seed(rgbReverse({ rgbLockAcceptedAt: 5, claimAddress: "tb1ppayout" }));
    await expect(claimMakerV2ReverseSwap("rgb1", deps)).rejects.toThrow(/lost/);
    expect(sdk.prepareRgbClaim).not.toHaveBeenCalled();
  });

  it("follows a stored claim to confirmation without the maker or the seed", async () => {
    chain.claim = "confirmed";
    await seed(
      rgbReverse({
        claimTxid: CLAIM_TXID,
        claimTxHex: CLAIM_HEX,
        lockupTxid: LOCK_TXID,
        lockupVout: 1,
        rgbOperationId: "op1",
        claimBroadcastAt: 9,
      }),
    );
    const lockedDeps = { ...deps, getMnemonic: async () => null };
    await expect(claimMakerV2ReverseSwap("rgb1", lockedDeps)).resolves.toEqual({
      state: "confirmed",
      txid: CLAIM_TXID,
    });
    expect(wallet.provideRgbHtlcReceive).toHaveBeenCalledWith({
      operationId: "op1",
      assetId: CONTRACT,
      txid: CLAIM_TXID,
    });
    expect(sdk.prepareRgbClaim).not.toHaveBeenCalled();
    const record = await stored();
    expect(record.claimConfirmedAt).toBeTypeOf("number");
    expect(isReverseActive(record)).toBe(false);
  });

  it("resends a stored claim the network lost", async () => {
    await seed(
      rgbReverse({
        claimTxid: CLAIM_TXID,
        claimTxHex: CLAIM_HEX,
        rgbOperationId: "op1",
        rgbProvidedAt: 7,
      }),
    );
    await expect(claimMakerV2ReverseSwap("rgb1", deps)).resolves.toEqual({
      state: "broadcast",
      txid: CLAIM_TXID,
    });
    expect(chain.posted).toEqual([CLAIM_HEX]);
    expect(wallet.provideRgbHtlcReceive).not.toHaveBeenCalled();
  });

  it("refuses the route on an RGB engine without the HTLC surface", async () => {
    await seed(rgbReverse());
    const old = {
      ...deps,
      getRgbHtlcWallet: async () => Promise.reject(new Error("cannot claim USDT-RGB swaps yet")),
    };
    await expect(claimMakerV2ReverseSwap("rgb1", old)).rejects.toThrow(/USDT-RGB/);
  });
});
