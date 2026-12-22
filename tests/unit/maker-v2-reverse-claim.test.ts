/**
 * The reverse claim, against a mocked swap SDK and a stateful Esplora.
 *
 * Two properties are under test.
 *
 * 1. The preimage leaves the wallet only against a lockup this wallet's own
 *    Esplora shows confirmed at the lockup address with the agreed asset and
 *    amount — whatever the maker says, and whichever transaction the SDK would
 *    pick on its own.
 * 2. A claim, once built, is driven to the chain: resent until Esplora shows
 *    it confirmed, independent of the maker's status, the maker's
 *    availability, the wallet lock and worker restarts.
 */

import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({
  status: "transaction.confirmed" as string,
  makerDown: false,
  constructClaim: vi.fn(),
  broadcast: vi.fn(),
  legacyPreimage: "99".repeat(32),
  /** sha256 of `legacyPreimage`. */
  legacyHash: "af834b2357bae6ad7eccd35c0a050538af38b19023275f58d1f3b39e4d1a0435",
  /** Snapshot of the stored record at the moment the SDK broadcast. */
  storedAtBroadcast: null as unknown,
}));

vi.mock("kaleidoswap", () => {
  class SwapClient {
    apiKeyId = undefined;
    apiKeyEnvironment = undefined;
    constructor(public url: string) {}
    async swap() {
      if (sdk.makerDown) throw new Error("maker unreachable");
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
        derivePreimage: () => ({
          preimage: sdk.legacyPreimage,
          sha256: sdk.legacyHash,
          hash160: "",
        }),
        masterXpub: () => "tpubTEST",
      }),
    },
    SwapScript: {
      fromReverse: () => ({ constructClaim: sdk.constructClaim, free: () => undefined }),
    },
  };
});

import {
  claimMakerV2ReverseSwap,
  handleMakerV2WatchAlarm,
  MAKER_V2_WATCH_ALARM,
  spentOutpoints,
  type MakerV2SettleDeps,
} from "@/background/maker-v2-settle";
import {
  getMakerV2SwapRecord,
  isReverseActive,
  preimageFromNonce,
  reversePreimageKey,
  type MakerV2SwapRecord,
} from "@/background/maker-v2";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

import { TAPROOT_SPEND, TWO_INPUT_SPEND } from "./fixtures/liquid-testnet-tx";
import { useSnapshotStorage } from "./helpers/snapshot-storage";
import { clearStorage } from "./setup";

useSnapshotStorage();

const alarms = {
  create: vi.fn(),
  clear: vi.fn(async () => true),
  get: vi.fn(async () => undefined),
};
(chrome as unknown as { alarms: typeof alarms }).alarms = alarms;
(chrome.runtime as unknown as { getURL: (p: string) => string }).getURL = (p) => p;

const MNEMONIC = "abandon ".repeat(11) + "about";
const ESPLORA = "https://esplora.example/liquidtestnet/api";
const LBTC_TESTNET = "144c654344aa716d6f3abcc1ca90e5641e4e2a7f633bc09fe3baf64585819a49";
const LOCKUP_ADDRESS = "tlq1pqlockupaddress";
const AMOUNT = 49_500;
const LOCKUP_TXID = "1a".repeat(32);
const OTHER_TXID = "2b".repeat(32);
/** 0xb80b = 3000, pushed before OP_CHECKLOCKTIMEVERIFY. */
const REFUND_TREE = { refundLeaf: { output: "02b80bb1" } };

// ── Esplora ────────────────────────────────────────────────────────────────

interface Utxo {
  txid: string;
  vout: number;
  status: { confirmed: boolean; block_height?: number };
  value?: number;
  asset?: string;
  valuecommitment?: string;
  assetcommitment?: string;
}

const chain = {
  down: false,
  utxos: [] as Utxo[],
  /** txid → where Esplora has it. */
  txs: new Map<string, "mempool" | "confirmed">(),
  outspends: new Map<
    string,
    { spent: boolean; txid?: string; vin?: number; confirmed?: boolean }
  >(),
  witnesses: new Map<string, string[]>(),
  rawTx: new Map<string, string>(),
  /** Two blocks past the lockup's: the depth a Liquid claim waits for. */
  tip: 2_001,
  posted: [] as string[],
  /** What POST /tx answers; null accepts (and puts the tx in the mempool). */
  postError: null as string | null,
  requests: [] as string[],
};

function confirmedUtxo(over: Partial<Utxo> = {}): Utxo {
  return {
    txid: LOCKUP_TXID,
    vout: 0,
    status: { confirmed: true, block_height: 2_000 },
    value: AMOUNT,
    asset: LBTC_TESTNET,
    ...over,
  };
}

vi.stubGlobal(
  "fetch",
  vi.fn(async (url: string, init?: RequestInit) => {
    chain.requests.push(url);
    if (chain.down) throw new TypeError("fetch failed");
    if (!url.startsWith(ESPLORA)) return new Response("wrong backend", { status: 500 });
    const path = url.slice(ESPLORA.length);
    if (path === `/address/${encodeURIComponent(LOCKUP_ADDRESS)}/utxo`) {
      return Response.json(chain.utxos);
    }
    if (path === "/blocks/tip/height") return new Response(String(chain.tip));
    let m = /^\/tx\/([0-9a-f]{64})\/status$/.exec(path);
    if (m) {
      const where = chain.txs.get(m[1]);
      return where
        ? Response.json({ confirmed: where === "confirmed" })
        : new Response("Transaction not found", { status: 404 });
    }
    m = /^\/tx\/([0-9a-f]{64})\/outspend\/(\d+)$/.exec(path);
    if (m) {
      const spend = chain.outspends.get(`${m[1]}:${m[2]}`) ?? { spent: false };
      return Response.json({
        spent: spend.spent,
        ...(spend.txid ? { txid: spend.txid, vin: spend.vin ?? 0 } : {}),
        ...(spend.spent ? { status: { confirmed: spend.confirmed ?? false } } : {}),
      });
    }
    m = /^\/tx\/([0-9a-f]{64})\/hex$/.exec(path);
    if (m) {
      const hex =
        chain.rawTx.get(m[1]) ?? (chain.utxos.some((u) => u.txid === m![1]) ? lockupHex(m[1]) : "");
      return hex ? new Response(hex) : new Response("not found", { status: 404 });
    }
    m = /^\/tx\/([0-9a-f]{64})$/.exec(path);
    if (m) {
      return Response.json({ vin: [{ witness: chain.witnesses.get(m[1]) ?? [] }] });
    }
    if (path === "/tx" && init?.method === "POST") {
      const hex = String(init.body);
      chain.posted.push(hex);
      if (chain.postError) {
        return new Response(chain.postError, { status: 400 });
      }
      return new Response("ok");
    }
    return new Response("not found", { status: 404 });
  }),
);

/** Stand-in raw bytes for a lockup the address listing shows. */
function lockupHex(txid: string): string {
  return `0200${txid}`;
}

// ── Claim transactions the mocked SDK hands back ──────────────────────────

function le32(n: number): string {
  return [n, n >>> 8, n >>> 16, n >>> 24]
    .map((b) => (b & 0xff).toString(16).padStart(2, "0"))
    .join("");
}

/** A minimal Elements transaction spending `txid:vout` — enough to parse. */
function claimHex(txid: string, vout: number): string {
  const reversed = txid.match(/../g)?.reverse().join("") ?? "";
  return `02000000` + `00` + `01` + reversed + le32(vout) + `00` + `ffffffff` + `00` + `00000000`;
}

function claimTx(
  txid: string,
  spends: { txid: string; vout: number } = { txid: LOCKUP_TXID, vout: 0 },
) {
  return {
    txid: () => txid,
    hex: () => claimHex(spends.txid, spends.vout),
    broadcast: sdk.broadcast,
    free: () => undefined,
  };
}

// ── Records ────────────────────────────────────────────────────────────────

const deps: MakerV2SettleDeps = {
  getMnemonic: async () => MNEMONIC,
  getLiquidAddress: vi.fn(async () => "tlq1qqclaim"),
  getBitcoinAddress: vi.fn(async () => "tb1qclaim"),
};
const locked: MakerV2SettleDeps = { ...deps, getMnemonic: async () => null };

function sha256Hex(hex: string): string {
  return bytesToHex(sha256(hexToBytes(hex)));
}

/** A reverse record made before random preimages: index-derived preimage. */
function legacyReverse(over: Partial<MakerV2SwapRecord> = {}): MakerV2SwapRecord {
  return {
    id: "rev1",
    kind: "reverse",
    pairId: "BTC/L-BTC",
    address: LOCKUP_ADDRESS,
    expectedAmount: AMOUNT,
    refundKeyIndex: 3,
    network: "signet",
    invoice: "lntbs1",
    invoiceAmount: 50_000,
    createdAt: 1,
    preimageHash: sha256Hex(sdk.legacyPreimage),
    claimAddress: "tlq1qqclaim",
    createResponse: { id: "rev1", swapTree: REFUND_TREE, timeoutBlockHeight: 3_000 },
    status: "transaction.confirmed",
    ...over,
  };
}

async function seed(record: MakerV2SwapRecord) {
  await chrome.storage.local.set({
    [STORAGE_KEYS.MAKER_V2_URL]: "https://maker.signet.kaleidoswap.com/v2",
    [STORAGE_KEYS.PROTOCOLS]: {
      liquid: { network: "testnet", esploraUrl: ESPLORA, waterfalls: false },
    },
    [STORAGE_KEYS.MAKER_V2_SWAPS]: { [record.id]: record },
  });
}

async function stored(id = "rev1"): Promise<MakerV2SwapRecord> {
  const record = await getMakerV2SwapRecord(id);
  if (!record) throw new Error(`no record ${id}`);
  return record;
}

beforeEach(() => {
  clearStorage();
  sdk.status = "transaction.confirmed";
  sdk.makerDown = false;
  sdk.storedAtBroadcast = null;
  sdk.constructClaim.mockReset();
  sdk.broadcast.mockReset().mockImplementation(async () => {
    sdk.storedAtBroadcast = await getMakerV2SwapRecord("rev1");
    return "ok";
  });
  chain.down = false;
  chain.utxos = [];
  chain.txs.clear();
  chain.outspends.clear();
  chain.witnesses.clear();
  chain.rawTx.clear();
  chain.tip = 2_001;
  chain.posted.length = 0;
  chain.postError = null;
  chain.requests.length = 0;
  alarms.clear.mockClear();
});

// ── 1. Lockup verification ─────────────────────────────────────────────────

describe("reverse claim: the lockup is verified on chain before the preimage leaves", () => {
  it("parses the input a real Liquid transaction spends", () => {
    expect(sha256Hex(sdk.legacyPreimage)).toBe(sdk.legacyHash);
    expect(spentOutpoints(TAPROOT_SPEND.hex)).toEqual(TAPROOT_SPEND.inputs);
    expect(spentOutpoints(TWO_INPUT_SPEND.hex)).toEqual(TWO_INPUT_SPEND.inputs);
    expect(spentOutpoints(claimHex(LOCKUP_TXID, 7))).toEqual([{ txid: LOCKUP_TXID, vout: 7 }]);
  });

  it("does not claim while the chain shows the lockup unconfirmed, whatever the maker says", async () => {
    chain.utxos = [confirmedUtxo({ status: { confirmed: false } })];
    await seed(legacyReverse());
    await expect(claimMakerV2ReverseSwap("rev1", deps)).resolves.toMatchObject({
      state: "not-claimable",
      status: "transaction.confirmed",
      reason: expect.stringMatching(/confirmations/),
    });
    expect(sdk.constructClaim).not.toHaveBeenCalled();
    expect(chain.posted).toEqual([]);
  });

  it("does not claim when the chain has no lockup at the address", async () => {
    await seed(legacyReverse());
    await expect(claimMakerV2ReverseSwap("rev1", deps)).resolves.toMatchObject({
      state: "not-claimable",
      reason: expect.stringMatching(/no lockup output/),
    });
    expect(sdk.constructClaim).not.toHaveBeenCalled();
  });

  it("refuses a confirmed lockup of the wrong amount", async () => {
    chain.utxos = [confirmedUtxo({ value: AMOUNT - 1 })];
    await seed(legacyReverse());
    await expect(claimMakerV2ReverseSwap("rev1", deps)).rejects.toThrow(/not the 49500 sat agreed/);
    expect(sdk.constructClaim).not.toHaveBeenCalled();
    expect((await stored()).lastError).toMatch(/not the 49500 sat agreed/);
  });

  it("refuses a confirmed lockup of the wrong asset", async () => {
    chain.utxos = [confirmedUtxo({ asset: "ce".repeat(32) })];
    await seed(legacyReverse());
    await expect(claimMakerV2ReverseSwap("rev1", deps)).rejects.toThrow(/not L-BTC/);
    expect(sdk.constructClaim).not.toHaveBeenCalled();
  });

  it("refuses a confidential lockup the swap holds no blinding key for", async () => {
    chain.utxos = [
      confirmedUtxo({
        value: undefined,
        asset: undefined,
        valuecommitment: "08".padEnd(66, "1"),
        assetcommitment: "0a".padEnd(66, "2"),
      }),
    ];
    await seed(legacyReverse());
    await expect(claimMakerV2ReverseSwap("rev1", deps)).rejects.toThrow(/no blinding key/);
    expect(sdk.constructClaim).not.toHaveBeenCalled();
  });

  it("fails closed when Esplora cannot be read", async () => {
    chain.down = true;
    await seed(legacyReverse());
    await expect(claimMakerV2ReverseSwap("rev1", deps)).rejects.toThrow(
      /not claiming until the chain can be checked/,
    );
    expect(sdk.constructClaim).not.toHaveBeenCalled();
  });

  it("discards a claim the SDK built against any other output (the script binding)", async () => {
    // The lockup at the address is confirmed, but the SDK — falling back to a
    // maker-supplied transaction, say — builds against something else.
    chain.utxos = [confirmedUtxo()];
    sdk.constructClaim.mockResolvedValue(claimTx("12".repeat(32), { txid: OTHER_TXID, vout: 0 }));
    await seed(legacyReverse());
    await expect(claimMakerV2ReverseSwap("rev1", deps)).rejects.toThrow(/Not broadcasting it/);
    expect(sdk.broadcast).not.toHaveBeenCalled();
    expect(chain.posted).toEqual([]);
    expect((await stored()).claimTxHex).toBeUndefined();
  });

  it("discards a claim against an unconfirmed output next to a confirmed one", async () => {
    chain.utxos = [
      confirmedUtxo(),
      confirmedUtxo({ txid: OTHER_TXID, status: { confirmed: false } }),
    ];
    sdk.constructClaim.mockResolvedValue(claimTx("12".repeat(32), { txid: OTHER_TXID, vout: 0 }));
    await seed(legacyReverse());
    await expect(claimMakerV2ReverseSwap("rev1", deps)).rejects.toThrow(/Not broadcasting it/);
    expect(sdk.broadcast).not.toHaveBeenCalled();
  });

  it("waits for a second Liquid confirmation before revealing the preimage", async () => {
    chain.utxos = [confirmedUtxo()];
    chain.tip = 2_000;
    await seed(legacyReverse());
    await expect(claimMakerV2ReverseSwap("rev1", deps)).resolves.toMatchObject({
      state: "not-claimable",
      reason: "the Liquid lockup needs at least 2 confirmations",
    });
    expect(sdk.constructClaim).not.toHaveBeenCalled();
  });

  it("does not claim when the lockup's raw bytes cannot be read", async () => {
    chain.utxos = [confirmedUtxo()];
    chain.rawTx.set(LOCKUP_TXID, "not hex");
    await seed(legacyReverse());
    await expect(claimMakerV2ReverseSwap("rev1", deps)).resolves.toMatchObject({
      state: "not-claimable",
    });
    expect(sdk.constructClaim).not.toHaveBeenCalled();
  });

  it("claims a confirmed lockup by the script path, from the wallet's own Esplora", async () => {
    const txid = "12".repeat(32);
    chain.utxos = [confirmedUtxo()];
    sdk.constructClaim.mockResolvedValue(claimTx(txid));
    await seed(legacyReverse());

    await expect(claimMakerV2ReverseSwap("rev1", deps)).resolves.toEqual({
      state: "broadcast",
      txid,
    });
    expect(sdk.constructClaim).toHaveBeenCalledWith(
      sdk.legacyPreimage,
      expect.objectContaining({
        outputAddress: "tlq1qqclaim",
        swapId: "rev1",
        cooperative: false,
        liquidEsploraUrl: ESPLORA,
        // The verified lockup is pinned, so the SDK cannot pick another.
        claimLockup: { chain: "liquid", hex: lockupHex(LOCKUP_TXID), txid: LOCKUP_TXID },
      }),
    );
    // Every chain read went to the configured backend for the swap's network.
    expect(chain.requests.every((url) => url.startsWith(ESPLORA))).toBe(true);
    // The bytes were stored before the broadcast that reveals the preimage.
    expect(sdk.storedAtBroadcast).toMatchObject({
      claimTxid: txid,
      claimTxHex: claimHex(LOCKUP_TXID, 0),
    });
    expect(await stored()).toMatchObject({
      claimTxid: txid,
      lockupTxid: LOCKUP_TXID,
      lockupVout: 0,
      claimBroadcastAt: expect.any(Number),
    });
  });

  it("never reveals a preimage for maker-supplied recovery terms", async () => {
    chain.utxos = [confirmedUtxo()];
    await seed(legacyReverse({ restored: true, invoiceAmount: 0 }));
    await expect(claimMakerV2ReverseSwap("rev1", deps)).resolves.toMatchObject({
      state: "not-claimable",
      reason: expect.stringContaining("trusted local payment terms"),
    });
    expect(sdk.constructClaim).not.toHaveBeenCalled();
    expect(sdk.broadcast).not.toHaveBeenCalled();
  });

  it("does not broadcast when SDK unblinding rejects amount or asset", async () => {
    chain.utxos = [
      confirmedUtxo({
        value: undefined,
        asset: undefined,
        valuecommitment: "08".padEnd(66, "1"),
        assetcommitment: "0a".padEnd(66, "2"),
      }),
    ];
    await seed(
      legacyReverse({
        createResponse: {
          id: "rev1",
          swapTree: REFUND_TREE,
          timeoutBlockHeight: 3000,
          blindingKey: "ef".repeat(32),
        },
      }),
    );
    sdk.constructClaim.mockRejectedValue(new Error("Liquid swap amount mismatch"));
    await expect(claimMakerV2ReverseSwap("rev1", deps)).rejects.toThrow("amount mismatch");
    expect(sdk.broadcast).not.toHaveBeenCalled();
  });

  it("claims a confirmed confidential lockup the swap can unblind", async () => {
    const txid = "13".repeat(32);
    chain.utxos = [
      confirmedUtxo({
        vout: 1,
        value: undefined,
        asset: undefined,
        valuecommitment: "08".padEnd(66, "1"),
        assetcommitment: "0a".padEnd(66, "2"),
      }),
    ];
    sdk.constructClaim.mockResolvedValue(claimTx(txid, { txid: LOCKUP_TXID, vout: 1 }));
    await seed(
      legacyReverse({
        createResponse: {
          id: "rev1",
          swapTree: REFUND_TREE,
          timeoutBlockHeight: 3_000,
          blindingKey: "ef".repeat(32),
        },
      }),
    );
    await expect(claimMakerV2ReverseSwap("rev1", deps)).resolves.toEqual({
      state: "broadcast",
      txid,
    });
  });

  it("still claims against the chain when the maker cannot be asked", async () => {
    const txid = "14".repeat(32);
    sdk.makerDown = true;
    chain.utxos = [confirmedUtxo()];
    sdk.constructClaim.mockResolvedValue(claimTx(txid));
    await seed(legacyReverse({ status: undefined }));
    await handleMakerV2WatchAlarm(deps);
    expect((await stored()).claimTxid).toBe(txid);
  });

  it("does not claim a swap the maker gave up on before any claim was built", async () => {
    sdk.status = "swap.expired";
    chain.utxos = [confirmedUtxo()];
    await seed(legacyReverse({ status: "swap.expired" }));
    await expect(claimMakerV2ReverseSwap("rev1", deps)).resolves.toMatchObject({
      state: "not-claimable",
      status: "swap.expired",
    });
    expect(sdk.constructClaim).not.toHaveBeenCalled();
  });

  it("never reveals a preimage that does not match the swap", async () => {
    chain.utxos = [confirmedUtxo()];
    await seed(legacyReverse({ preimageHash: "cd".repeat(32) }));
    await expect(claimMakerV2ReverseSwap("rev1", deps)).rejects.toThrow(/does not match/);
    expect(sdk.constructClaim).not.toHaveBeenCalled();
  });

  it("re-derives a random-nonce preimage from the seed and the stored nonce", async () => {
    const nonce = "5a".repeat(32);
    const expected = preimageFromNonce(await reversePreimageKey(MNEMONIC), nonce);
    chain.utxos = [confirmedUtxo()];
    sdk.constructClaim.mockResolvedValue(claimTx("15".repeat(32)));
    await seed(legacyReverse({ preimageNonce: nonce, preimageHash: expected.sha256 }));
    await claimMakerV2ReverseSwap("rev1", deps);
    expect(sdk.constructClaim.mock.calls[0][0]).toBe(expected.preimage);
    expect(sha256Hex(expected.preimage)).toBe(expected.sha256);
    // The old index derivation is not what a nonce record uses.
    expect(expected.preimage).not.toBe(sdk.legacyPreimage);
  });

  it("keeps using the index-derived preimage for a record from before nonces", async () => {
    chain.utxos = [confirmedUtxo()];
    sdk.constructClaim.mockResolvedValue(claimTx("16".repeat(32)));
    await seed(legacyReverse());
    await claimMakerV2ReverseSwap("rev1", deps);
    expect(sdk.constructClaim.mock.calls[0][0]).toBe(sdk.legacyPreimage);
  });
});

// ── 3. Saved claims are driven to the chain ────────────────────────────────

describe("reverse claim: no new claim near the maker's refund timeout", () => {
  /** The fixtures' refund leaf opens at 3000; the Liquid margin is 60 blocks. */
  const CUTOFF = 3_000 - 60;
  const tooClose = { state: "not-claimable", reason: expect.stringMatching(/Liquid timeout/) };

  beforeEach(() => {
    chain.utxos = [confirmedUtxo()];
    sdk.constructClaim.mockResolvedValue(claimTx("18".repeat(32)));
  });

  it("claims until the margin and not from it", async () => {
    chain.tip = CUTOFF;
    await seed(legacyReverse());
    await expect(claimMakerV2ReverseSwap("rev1", deps)).resolves.toMatchObject(tooClose);
    expect(sdk.constructClaim).not.toHaveBeenCalled();

    chain.tip = CUTOFF - 1;
    await expect(claimMakerV2ReverseSwap("rev1", deps)).resolves.toMatchObject({
      state: "broadcast",
    });
  });

  it("reads the deadline from the refund script, not the maker's timeout field", async () => {
    chain.tip = CUTOFF;
    await seed(
      legacyReverse({
        createResponse: { id: "rev1", swapTree: REFUND_TREE, timeoutBlockHeight: 9_999_999 },
      }),
    );
    await expect(claimMakerV2ReverseSwap("rev1", deps)).resolves.toMatchObject(tooClose);
    expect(sdk.constructClaim).not.toHaveBeenCalled();
  });

  it("does not claim when the refund script has no readable deadline", async () => {
    await seed(legacyReverse({ createResponse: { id: "rev1", timeoutBlockHeight: 3_000 } }));
    await expect(claimMakerV2ReverseSwap("rev1", deps)).resolves.toMatchObject({
      state: "not-claimable",
      reason: expect.stringMatching(/claim deadline/),
    });
    expect(sdk.constructClaim).not.toHaveBeenCalled();
  });

  it("discards a claim built while the deadline came too close", async () => {
    sdk.constructClaim.mockImplementation(async () => {
      chain.tip = CUTOFF;
      return claimTx("18".repeat(32));
    });
    await seed(legacyReverse());
    await expect(claimMakerV2ReverseSwap("rev1", deps)).resolves.toMatchObject(tooClose);
    expect(sdk.broadcast).not.toHaveBeenCalled();
    // Stored bytes would be resent by the watcher.
    expect((await stored()).claimTxid).toBeUndefined();
  });

  it("discards a claim when the lockup was spent while it was built", async () => {
    sdk.constructClaim.mockImplementation(async () => {
      chain.outspends.set(`${LOCKUP_TXID}:0`, { spent: true, txid: OTHER_TXID });
      return claimTx("18".repeat(32));
    });
    await seed(legacyReverse());
    await expect(claimMakerV2ReverseSwap("rev1", deps)).resolves.toMatchObject({
      state: "not-claimable",
      reason: expect.stringMatching(/still unspent/),
    });
    expect(sdk.broadcast).not.toHaveBeenCalled();
    expect((await stored()).claimTxid).toBeUndefined();
  });

  it("keeps resending a stored claim after the deadline", async () => {
    chain.tip = 3_001;
    const hex = claimHex(LOCKUP_TXID, 0);
    await seed(legacyReverse({ claimTxid: "78".repeat(32), claimTxHex: hex }));
    await handleMakerV2WatchAlarm(deps);
    expect(chain.posted).toEqual([hex]);
  });
});

describe("reverse claim: a built claim is retried until the chain confirms it", () => {
  const CLAIM_TXID = "78".repeat(32);
  const CLAIM_HEX = claimHex(LOCKUP_TXID, 0);
  /** Claim bytes stored, broadcast never confirmed by the network. */
  const pending = (over: Partial<MakerV2SwapRecord> = {}) =>
    legacyReverse({ claimTxid: CLAIM_TXID, claimTxHex: CLAIM_HEX, ...over });

  it("rebroadcasts the saved claim after the maker reports invoice.settled", async () => {
    // The reviewer's reproduction: bytes saved, no claimBroadcastAt, maker on
    // to invoice.settled.
    sdk.status = "invoice.settled";
    await seed(pending());
    await handleMakerV2WatchAlarm(deps);
    expect(chain.posted).toEqual([CLAIM_HEX]);
    expect((await stored()).claimBroadcastAt).toBeTypeOf("number");
    expect(sdk.constructClaim).not.toHaveBeenCalled();
  });

  it("recovers from a failed first broadcast on the next pass", async () => {
    const txid = "17".repeat(32);
    chain.utxos = [confirmedUtxo()];
    sdk.constructClaim.mockResolvedValue(claimTx(txid));
    sdk.broadcast.mockRejectedValueOnce(new Error("esplora 503"));
    await seed(legacyReverse());

    await handleMakerV2WatchAlarm(deps);
    const afterFailure = await stored();
    expect(afterFailure).toMatchObject({ claimTxid: txid, lastError: "esplora 503" });
    expect(afterFailure.claimBroadcastAt).toBeUndefined();
    expect(isReverseActive(afterFailure)).toBe(true);

    sdk.status = "invoice.settled";
    await handleMakerV2WatchAlarm(deps);
    expect(chain.posted).toEqual([claimHex(LOCKUP_TXID, 0)]);
    expect(sdk.constructClaim).toHaveBeenCalledTimes(1);
    expect(await stored()).toMatchObject({
      claimBroadcastAt: expect.any(Number),
      lastError: undefined,
    });
  });

  it("rebroadcasts while the maker is unreachable", async () => {
    sdk.makerDown = true;
    await seed(pending());
    await handleMakerV2WatchAlarm(deps);
    expect(chain.posted).toEqual([CLAIM_HEX]);
  });

  it("rebroadcasts while the wallet is locked — the bytes need no seed", async () => {
    await seed(pending());
    await handleMakerV2WatchAlarm(locked);
    expect(chain.posted).toEqual([CLAIM_HEX]);
  });

  it("picks the saved claim up after a worker restart", async () => {
    await seed(pending({ status: "invoice.settled" }));
    vi.resetModules();
    const fresh = await import("@/background/maker-v2-settle");
    await fresh.handleMakerV2WatchAlarm(deps);
    expect(chain.posted).toEqual([CLAIM_HEX]);
  });

  it("does not resend a claim the network already has, and follows it to confirmation", async () => {
    chain.txs.set(CLAIM_TXID, "mempool");
    await seed(pending({ status: "invoice.settled" }));
    await handleMakerV2WatchAlarm(deps);
    expect(chain.posted).toEqual([]);
    let record = await stored();
    expect(record.claimBroadcastAt).toBeTypeOf("number");
    expect(isReverseActive(record)).toBe(true);

    chain.txs.set(CLAIM_TXID, "confirmed");
    await handleMakerV2WatchAlarm(deps);
    record = await stored();
    expect(record.claimConfirmedAt).toBeTypeOf("number");
    expect(isReverseActive(record)).toBe(false);

    await handleMakerV2WatchAlarm(deps);
    expect(alarms.clear).toHaveBeenCalledWith(MAKER_V2_WATCH_ALARM);
  });

  it("keeps watching an old record marked broadcast until the chain confirms it", async () => {
    // Before this change claimBroadcastAt ended the watch.
    const record = pending({ claimBroadcastAt: 1, status: "invoice.settled" });
    expect(isReverseActive(record)).toBe(true);
    chain.txs.set(CLAIM_TXID, "confirmed");
    await seed(record);
    await expect(claimMakerV2ReverseSwap("rev1", deps)).resolves.toEqual({
      state: "confirmed",
      txid: CLAIM_TXID,
    });
  });

  it("keeps a built claim alive whatever the maker reports", async () => {
    for (const status of [
      "invoice.settled",
      "invoice.expired",
      "swap.expired",
      "transaction.failed",
    ]) {
      expect(isReverseActive(pending({ status }))).toBe(true);
    }
    expect(isReverseActive(legacyReverse({ status: "swap.expired" }))).toBe(false);
    expect(isReverseActive(legacyReverse({ status: "invoice.settled" }))).toBe(true);
  });

  it("keeps the bytes and the error when the network refuses them without explanation", async () => {
    chain.postError = "sendrawtransaction RPC error: min relay fee not met";
    await seed(pending());
    await handleMakerV2WatchAlarm(deps);
    const record = await stored();
    expect(record).toMatchObject({
      claimTxHex: CLAIM_HEX,
      lastError: expect.stringMatching(/min relay fee/),
    });
    expect(isReverseActive(record)).toBe(true);
  });

  it("adopts an earlier claim of ours it finds spending the lockup", async () => {
    const earlier = "9a".repeat(32);
    chain.postError = '{"code":-25,"message":"bad-txns-inputs-missingorspent"}';
    chain.outspends.set(`${LOCKUP_TXID}:0`, {
      spent: true,
      txid: earlier,
      vin: 0,
      confirmed: true,
    });
    chain.witnesses.set(earlier, [
      "aa".repeat(64),
      sdk.legacyPreimage,
      "bb".repeat(40),
      "c0".repeat(33),
    ]);
    chain.rawTx.set(earlier, "earlier-hex");
    await seed(pending());
    await expect(claimMakerV2ReverseSwap("rev1", deps)).resolves.toEqual({
      state: "confirmed",
      txid: earlier,
    });
    const record = await stored();
    expect(record).toMatchObject({ claimTxid: earlier, claimTxHex: "earlier-hex" });
    expect(isReverseActive(record)).toBe(false);
  });

  it("ends the swap as lost when the maker's refund took the lockup", async () => {
    const refund = "9b".repeat(32);
    chain.postError = '{"code":-25,"message":"bad-txns-inputs-missingorspent"}';
    chain.outspends.set(`${LOCKUP_TXID}:0`, { spent: true, txid: refund, vin: 0, confirmed: true });
    chain.witnesses.set(refund, ["aa".repeat(64), "bb".repeat(40), "c0".repeat(33)]);
    await seed(pending());
    await expect(claimMakerV2ReverseSwap("rev1", deps)).resolves.toEqual({
      state: "lost",
      txid: refund,
    });
    const record = await stored();
    expect(record.lockupLostAt).toBeTypeOf("number");
    expect(isReverseActive(record)).toBe(false);
  });

  it("rebuilds against a confirmed lockup when the saved claim's lockup never confirmed", async () => {
    const rebuilt = "9c".repeat(32);
    chain.postError = '{"code":-25,"message":"bad-txns-inputs-missingorspent"}';
    // The saved claim spends OTHER_TXID, which vanished; a confirmed lockup
    // sits at the address now.
    chain.utxos = [confirmedUtxo()];
    sdk.constructClaim.mockResolvedValue(claimTx(rebuilt));
    await seed(pending({ claimTxHex: claimHex(OTHER_TXID, 0), status: "invoice.settled" }));
    await expect(claimMakerV2ReverseSwap("rev1", deps)).resolves.toEqual({
      state: "broadcast",
      txid: rebuilt,
    });
    expect(await stored()).toMatchObject({ claimTxid: rebuilt, lockupTxid: LOCKUP_TXID });
  });
});
