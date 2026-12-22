/**
 * On-chain BTC routes of the maker-rs v2 venue: Bitcoin → Lightning
 * (submarine `BTC/BTC`) and Lightning → Bitcoin (reverse `BTC/BTC`).
 *
 * The Liquid paths have their own suites; what is checked here is that a
 * swap settling on Bitcoin follows the Bitcoin account (RGB-L1) end to end:
 * its network, its Esplora, its address, its fee rate, its transaction
 * format — and never the Liquid account's.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({
  status: "invoice.failedToPay",
  createSubmarine: vi.fn(),
  createReverse: vi.fn(),
  fromSubmarine: vi.fn(),
  fromReverse: vi.fn(),
  constructRefund: vi.fn(),
  constructClaim: vi.fn(),
  broadcast: vi.fn(),
}));

vi.mock("@getalby/lightning-tools", () => ({
  decodeInvoice: (invoice: string) =>
    invoice === "lntbs1reverse"
      ? {
          satoshi: 50_000,
          paymentHash:
            (sdk.createReverse.mock.lastCall?.[1] as { preimageHash?: string } | undefined)
              ?.preimageHash ?? "",
        }
      : { satoshi: 50_000 },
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
    async swapRestoreIndex() {
      return { index: -1 };
    }
    async createSubmarineSwap(network: string, request: unknown) {
      sdk.createSubmarine(network, request);
      return {
        id: "sub-btc",
        address: "tb1plockup",
        expectedAmount: 50_430n,
        timeoutBlockHeight: 2_000n,
        swapAuth: "ab".repeat(32),
      };
    }
    async createReverseSwap(network: string, request: unknown) {
      sdk.createReverse(network, request);
      return {
        id: "rev-btc",
        invoice: "lntbs1reverse",
        lockupAddress: "tb1preverselockup",
        refundPublicKey: "03".padEnd(66, "d"),
        swapTree: { claimLeaf: {}, refundLeaf: {} },
        timeoutBlockHeight: 3_000,
        onchainAmount: 49_570n,
        swapAuth: "ef".repeat(32),
      };
    }
    free() {}
  }
  return {
    init: vi.fn(async () => undefined),
    SwapClient,
    SwapMasterKey: {
      fromWalletMnemonic: () => ({
        masterXpub: () => "tpubTEST",
        deriveSwapKey: (index: bigint) => ({
          publicKey: `02${"a".repeat(62)}${index}`.slice(0, 66),
          secretKey: "11".repeat(32),
        }),
        derivePreimage: () => ({ preimage: "99".repeat(32), sha256: PREIMAGE_HASH, hash160: "" }),
      }),
    },
    SwapScript: {
      fromSubmarine: (...args: unknown[]) => {
        sdk.fromSubmarine(...args);
        return { constructRefund: sdk.constructRefund, free: () => undefined };
      },
      fromReverse: (...args: unknown[]) => {
        sdk.fromReverse(...args);
        return { constructClaim: sdk.constructClaim, free: () => undefined };
      },
    },
  };
});

import {
  bitcoinEsploraFor,
  claimMakerV2ReverseSwap,
  makerV2TipForListing,
  refundMakerV2Swap,
  spentOutpoints,
  verifyReverseLockup,
  type MakerV2SettleDeps,
} from "@/background/maker-v2-settle";
import {
  assertSwapNetworkCurrent,
  bitcoinToSwapNetwork,
  createMakerV2ReverseSwap,
  createMakerV2SubmarineSwap,
  getMakerV2SwapRecord,
  listMakerV2Swaps,
  recordChain,
  resolveMakerV2Network,
  type MakerV2SwapRecord,
} from "@/background/maker-v2";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

import { clearStorage } from "./setup";
import { useSnapshotStorage } from "./helpers/snapshot-storage";

useSnapshotStorage();

(chrome.runtime as unknown as { getURL: (p: string) => string }).getURL = (p) => p;
(chrome as unknown as { alarms: unknown }).alarms = {
  create: vi.fn(),
  clear: vi.fn(async () => true),
  get: vi.fn(async () => undefined),
};

const MNEMONIC = "abandon ".repeat(11) + "about";
const PREIMAGE_HASH = "cd".repeat(32);
const BTC_ESPLORA = "https://esplora.mutinynet.kaleidoswap.com";
const LOCKUP_TXID = "4e".repeat(32);
const REFUND_TIMEOUT = 2_000;

/** A segwit Bitcoin transaction spending `txid:vout`: version, marker+flag, one input. */
function bitcoinSpendHex(txid: string, vout: number): string {
  const le = (n: number) =>
    [0, 8, 16, 24].map((s) => ((n >>> s) & 0xff).toString(16).padStart(2, "0")).join("");
  const txidLe = txid.match(/../g)!.reverse().join("");
  return (
    "02000000" +
    "0001" +
    "01" +
    txidLe +
    le(vout) +
    "00" +
    "fdffffff" +
    "01" +
    "00".repeat(8) +
    "00"
  );
}

let fetchCalls: string[] = [];
let tipHeight = 1_500;
let feeEstimates: Record<string, number> | null = { "2": 3.2 };
let lockupUtxos: unknown[] = [];

vi.stubGlobal(
  "fetch",
  vi.fn(async (url: string) => {
    fetchCalls.push(url);
    if (url.endsWith("/blocks/tip/height")) return new Response(String(tipHeight));
    if (url.endsWith("/fee-estimates")) {
      return feeEstimates ? Response.json(feeEstimates) : new Response("down", { status: 503 });
    }
    if (url.includes("/address/") && url.endsWith("/utxo")) return Response.json(lockupUtxos);
    if (/\/tx\/[0-9a-f]+\/status$/.test(url)) return new Response("not found", { status: 404 });
    if (/\/tx\/[0-9a-f]{64}\/hex$/.test(url)) return new Response("0200");
    if (/\/outspend\/\d+$/.test(url)) return Response.json({ spent: false });
    return new Response("not found", { status: 404 });
  }),
);

const deps: MakerV2SettleDeps = {
  getMnemonic: async () => MNEMONIC,
  getLiquidAddress: vi.fn(async () => "tlq1qqliquid"),
  getBitcoinAddress: vi.fn(async () => "tb1qwalletbtc"),
};

async function seed(
  protocols: Record<string, unknown>,
  swaps: Record<string, MakerV2SwapRecord> = {},
) {
  await chrome.storage.local.set({
    [STORAGE_KEYS.MAKER_V2_URL]: "https://maker.signet.kaleidoswap.com/v2",
    [STORAGE_KEYS.PROTOCOLS]: protocols,
    [STORAGE_KEYS.MAKER_V2_SWAPS]: swaps,
  });
}

/** Liquid on mainnet, Bitcoin on signet: the two accounts disagree on purpose. */
const SPLIT = { liquid: { network: "mainnet" }, rgbL1: { network: "mutinynet" } };

function btcSubmarine(over: Partial<MakerV2SwapRecord> = {}): MakerV2SwapRecord {
  return {
    id: "sub-btc",
    pairId: "BTC/BTC",
    address: "tb1plockup",
    expectedAmount: 50_430,
    refundKeyIndex: 4,
    network: "signet",
    invoice: "lntbs1",
    invoiceAmount: 50_000,
    createdAt: 1,
    fundedTxid: "aa".repeat(32),
    createResponse: { id: "sub-btc", timeoutBlockHeight: REFUND_TIMEOUT },
    ...over,
  };
}

function btcReverse(over: Partial<MakerV2SwapRecord> = {}): MakerV2SwapRecord {
  return {
    kind: "reverse",
    id: "rev-btc",
    pairId: "BTC/BTC",
    address: "tb1preverselockup",
    expectedAmount: 49_570,
    refundKeyIndex: 5,
    preimageHash: PREIMAGE_HASH,
    claimAddress: "tb1qclaimdest",
    network: "signet",
    invoice: "lntbs1reverse",
    invoiceAmount: 50_000,
    createdAt: 2,
    createResponse: {
      id: "rev-btc",
      swapTree: { refundLeaf: { output: "02b80bb1" } },
      timeoutBlockHeight: 3_000,
    },
    ...over,
  };
}

function builtTx(txid: string, hex: string) {
  return { txid: () => txid, hex: () => hex, broadcast: sdk.broadcast, free: () => undefined };
}

beforeEach(() => {
  clearStorage();
  for (const fn of [
    sdk.createSubmarine,
    sdk.createReverse,
    sdk.fromSubmarine,
    sdk.fromReverse,
    sdk.constructRefund,
    sdk.constructClaim,
  ]) {
    fn.mockReset();
  }
  sdk.broadcast.mockReset().mockResolvedValue("ok");
  sdk.status = "invoice.failedToPay";
  fetchCalls = [];
  tipHeight = 1_500;
  feeEstimates = { "2": 3.2 };
  lockupUtxos = [];
});

describe("which chain and network a swap belongs to", () => {
  it("reads the settling chain off the pair", () => {
    expect(recordChain({ pairId: "BTC/BTC" })).toBe("bitcoin");
    expect(recordChain({ kind: "reverse", pairId: "BTC/BTC" })).toBe("bitcoin");
    expect(recordChain({ pairId: "L-BTC/BTC" })).toBe("liquid");
    expect(recordChain({ kind: "reverse", pairId: "BTC/L-BTC" })).toBe("liquid");
    expect(recordChain({})).toBe("liquid");
  });

  it("maps only the Bitcoin networks a maker serves", () => {
    expect(bitcoinToSwapNetwork("mainnet")).toBe("mainnet");
    expect(bitcoinToSwapNetwork("mutinynet")).toBe("signet");
    expect(() => bitcoinToSwapNetwork("signet")).toThrow(/mainnet or Mutinynet/);
    expect(() => bitcoinToSwapNetwork("testnet")).toThrow(/mainnet or Mutinynet/);
    expect(() => bitcoinToSwapNetwork("regtest")).toThrow(/mainnet or Mutinynet/);
  });

  it("follows the Bitcoin account for on-chain BTC and the Liquid account for Liquid", async () => {
    await seed(SPLIT);
    expect(await resolveMakerV2Network("bitcoin")).toBe("signet");
    expect(await resolveMakerV2Network("liquid")).toBe("mainnet");
    expect(await resolveMakerV2Network()).toBe("mainnet");
    await expect(
      assertSwapNetworkCurrent({ id: "b", network: "signet", pairId: "BTC/BTC" }),
    ).resolves.toBeUndefined();
    await expect(
      assertSwapNetworkCurrent({ id: "l", network: "signet", pairId: "L-BTC/BTC" }),
    ).rejects.toThrow(/Liquid account/);
  });

  it("prefers the Bitcoin account's own Esplora on the same network", async () => {
    await seed({ rgbL1: { network: "mutinynet", indexerUrl: "https://my.esplora/api/" } });
    expect(await bitcoinEsploraFor("signet")).toBe("https://my.esplora/api");
    expect(await bitcoinEsploraFor("mainnet")).toBe("https://blockstream.info/api");
    await seed({ rgbL1: { network: "mutinynet" } });
    expect(await bitcoinEsploraFor("signet")).toBe(BTC_ESPLORA);
  });
});

describe("creating on-chain BTC swaps", () => {
  it("creates a Bitcoin → Lightning swap on the Bitcoin account's network", async () => {
    await seed(SPLIT);
    const quote = await createMakerV2SubmarineSwap(MNEMONIC, {
      from: "BTC",
      to: "BTC",
      invoice: "lntbs1",
    });
    expect(sdk.createSubmarine).toHaveBeenCalledWith(
      "signet",
      expect.objectContaining({ from: "BTC", to: "BTC", invoice: "lntbs1" }),
    );
    expect(quote).toMatchObject({ id: "sub-btc", pairId: "BTC/BTC", chain: "bitcoin" });
    expect(await getMakerV2SwapRecord("sub-btc")).toMatchObject({
      pairId: "BTC/BTC",
      network: "signet",
      expectedAmount: 50_430,
    });
  });

  it("refuses a route it does not fund before asking the maker", async () => {
    await seed(SPLIT);
    await expect(
      createMakerV2SubmarineSwap(MNEMONIC, { from: "ARKD", to: "BTC", invoice: "lntbs1" }),
    ).rejects.toThrow(/not a submarine route/);
    expect(sdk.createSubmarine).not.toHaveBeenCalled();
  });

  it.each(["signet", "testnet", "regtest"])(
    "refuses unsupported Bitcoin network %s before asking the maker",
    async (network) => {
      await seed({ rgbL1: { network } });
      await expect(
        createMakerV2SubmarineSwap(MNEMONIC, { from: "BTC", to: "BTC", invoice: "lntbs1" }),
      ).rejects.toThrow(/mainnet or Mutinynet/);
      expect(sdk.createSubmarine).not.toHaveBeenCalled();
    },
  );

  it("creates a Lightning → Bitcoin swap that claims to the given BTC address", async () => {
    await seed(SPLIT);
    const quote = await createMakerV2ReverseSwap(MNEMONIC, {
      amountSats: 50_000,
      claimAddress: "tb1qclaimdest",
      to: "BTC",
    });
    expect(sdk.createReverse).toHaveBeenCalledWith(
      "signet",
      expect.objectContaining({ from: "BTC", to: "BTC", invoiceAmount: 50_000n }),
    );
    expect(quote).toMatchObject({ id: "rev-btc", onchainAmount: 49_570, chain: "bitcoin" });
    expect(await getMakerV2SwapRecord("rev-btc")).toMatchObject({
      kind: "reverse",
      pairId: "BTC/BTC",
      claimAddress: "tb1qclaimdest",
      network: "signet",
    });
  });

  it("refuses a Lightning → Bitcoin lock below the reviewed receive, storing nothing", async () => {
    await seed(SPLIT);
    await expect(
      createMakerV2ReverseSwap(MNEMONIC, {
        amountSats: 50_000,
        claimAddress: "tb1qclaimdest",
        to: "BTC",
        minReceive: 49_571,
      }),
    ).rejects.toThrow(/less than the 49571 you approved/);
    expect(await getMakerV2SwapRecord("rev-btc")).toBeNull();
  });
});

describe("Bitcoin transactions and lockups", () => {
  it("reads the outpoints a segwit Bitcoin transaction spends", () => {
    expect(spentOutpoints(bitcoinSpendHex(LOCKUP_TXID, 1), "bitcoin")).toEqual([
      { txid: LOCKUP_TXID, vout: 1 },
    ]);
    // Legacy layout: no marker, the input count follows the version.
    const legacy = bitcoinSpendHex(LOCKUP_TXID, 0).replace(/^020000000001/, "02000000");
    expect(spentOutpoints(legacy, "bitcoin")).toEqual([{ txid: LOCKUP_TXID, vout: 0 }]);
    expect(() => spentOutpoints("020000000002" + "00".repeat(40), "bitcoin")).toThrow(
      /not a Bitcoin transaction/,
    );
  });

  it("accepts a confirmed output of exactly the agreed amount", async () => {
    lockupUtxos = [
      { txid: LOCKUP_TXID, vout: 0, value: 49_570, status: { confirmed: true, block_height: 9 } },
    ];
    await expect(verifyReverseLockup(btcReverse(), BTC_ESPLORA)).resolves.toEqual({
      state: "confirmed",
      outpoints: [{ txid: LOCKUP_TXID, vout: 0 }],
    });
    expect(fetchCalls[0]).toBe(`${BTC_ESPLORA}/address/tb1preverselockup/utxo`);
  });

  it("refuses a wrong amount, Liquid fields, and waits on the mempool", async () => {
    lockupUtxos = [
      { txid: LOCKUP_TXID, vout: 0, value: 49_000, status: { confirmed: true, block_height: 9 } },
    ];
    expect(await verifyReverseLockup(btcReverse(), BTC_ESPLORA)).toMatchObject({
      state: "mismatch",
    });
    lockupUtxos = [
      {
        txid: LOCKUP_TXID,
        vout: 0,
        value: 49_570,
        asset: "144c",
        status: { confirmed: true, block_height: 9 },
      },
    ];
    expect(await verifyReverseLockup(btcReverse(), BTC_ESPLORA)).toMatchObject({
      state: "mismatch",
    });
    lockupUtxos = [{ txid: LOCKUP_TXID, vout: 0, value: 49_570, status: { confirmed: false } }];
    expect(await verifyReverseLockup(btcReverse(), BTC_ESPLORA)).toMatchObject({
      state: "unconfirmed",
    });
  });
});

describe("settling on-chain BTC swaps", () => {
  it("refunds a failed BTC lockup to the Bitcoin account through Bitcoin Esplora", async () => {
    await seed(SPLIT, { "sub-btc": btcSubmarine() });
    sdk.constructRefund.mockResolvedValue(builtTx("ff".repeat(32), "refundhex"));
    await expect(refundMakerV2Swap("sub-btc", deps)).resolves.toEqual({
      state: "broadcast",
      txid: "ff".repeat(32),
    });
    expect(sdk.fromSubmarine.mock.calls[0][0]).toBe("bitcoin");
    expect(sdk.fromSubmarine.mock.calls[0][1]).toBe("signet");
    const params = sdk.constructRefund.mock.calls[0][0] as Record<string, unknown>;
    expect(params).toMatchObject({
      outputAddress: "tb1qwalletbtc",
      bitcoinEsploraUrl: BTC_ESPLORA,
      feeSatPerVb: 3.2,
      network: "signet",
    });
    expect(params).not.toHaveProperty("liquidEsploraUrl");
    expect(deps.getLiquidAddress).not.toHaveBeenCalled();
    expect(sdk.broadcast).toHaveBeenCalledWith("signet", BTC_ESPLORA, undefined);
  });

  it("pays the fee floor when the estimate is too low or unreadable", async () => {
    await seed(SPLIT, { "sub-btc": btcSubmarine() });
    feeEstimates = { "2": 1.009 };
    sdk.constructRefund.mockResolvedValue(builtTx("ee".repeat(32), "refundhex"));
    await refundMakerV2Swap("sub-btc", deps);
    expect(sdk.constructRefund.mock.calls[0][0]).toMatchObject({ feeSatPerVb: 1.5 });

    await seed(SPLIT, { "sub-btc": btcSubmarine() });
    feeEstimates = null;
    sdk.constructRefund.mockReset().mockResolvedValue(builtTx("dd".repeat(32), "refundhex"));
    await refundMakerV2Swap("sub-btc", deps);
    expect(sdk.constructRefund.mock.calls[0][0]).toMatchObject({ feeSatPerVb: 1.5 });
  });

  it.each([9, 10])(
    "does not reveal the preimage at tip %s (fewer than 3 confirmations)",
    async (tip) => {
      await seed(SPLIT, { "rev-btc": btcReverse() });
      sdk.status = "transaction.confirmed";
      tipHeight = tip;
      lockupUtxos = [
        { txid: LOCKUP_TXID, vout: 1, value: 49_570, status: { confirmed: true, block_height: 9 } },
      ];
      await expect(claimMakerV2ReverseSwap("rev-btc", deps)).resolves.toMatchObject({
        state: "not-claimable",
      });
      expect(sdk.constructClaim).not.toHaveBeenCalled();
      expect(sdk.broadcast).not.toHaveBeenCalled();
    },
  );

  it("fails closed when Bitcoin confirmation depth cannot be read", async () => {
    await seed(SPLIT, { "rev-btc": btcReverse() });
    sdk.status = "transaction.confirmed";
    tipHeight = Number.NaN;
    await expect(claimMakerV2ReverseSwap("rev-btc", deps)).rejects.toThrow(/confirmation depth/);
    expect(sdk.constructClaim).not.toHaveBeenCalled();
    expect(sdk.broadcast).not.toHaveBeenCalled();
  });

  it("claims a confirmed BTC lockup by the script path and checks the input", async () => {
    tipHeight = 11;
    await seed(SPLIT, { "rev-btc": btcReverse() });
    sdk.status = "transaction.confirmed";
    lockupUtxos = [
      { txid: LOCKUP_TXID, vout: 1, value: 49_570, status: { confirmed: true, block_height: 9 } },
    ];
    sdk.constructClaim.mockResolvedValue(builtTx("cc".repeat(32), bitcoinSpendHex(LOCKUP_TXID, 1)));
    await expect(claimMakerV2ReverseSwap("rev-btc", deps)).resolves.toEqual({
      state: "broadcast",
      txid: "cc".repeat(32),
    });
    expect(sdk.fromReverse.mock.calls[0][0]).toBe("bitcoin");
    expect(sdk.constructClaim.mock.calls[0][1]).toMatchObject({
      outputAddress: "tb1qclaimdest",
      bitcoinEsploraUrl: BTC_ESPLORA,
      cooperative: false,
    });
    expect(sdk.broadcast).toHaveBeenCalledWith("signet", BTC_ESPLORA, undefined);
    expect(await getMakerV2SwapRecord("rev-btc")).toMatchObject({
      claimTxid: "cc".repeat(32),
      lockupTxid: LOCKUP_TXID,
      lockupVout: 1,
    });
  });

  it("discards a claim built against an output it did not verify", async () => {
    await seed(SPLIT, { "rev-btc": btcReverse() });
    sdk.status = "transaction.confirmed";
    lockupUtxos = [
      { txid: LOCKUP_TXID, vout: 1, value: 49_570, status: { confirmed: true, block_height: 9 } },
    ];
    sdk.constructClaim.mockResolvedValue(
      builtTx("cc".repeat(32), bitcoinSpendHex("77".repeat(32), 0)),
    );
    await expect(claimMakerV2ReverseSwap("rev-btc", deps)).rejects.toThrow(/Not broadcasting/);
    expect(sdk.broadcast).not.toHaveBeenCalled();
    expect((await getMakerV2SwapRecord("rev-btc"))?.claimTxid).toBeUndefined();
  });
});

describe("listing on-chain BTC swaps", () => {
  it("judges a live BTC swap's timeout against the Bitcoin tip only", async () => {
    await seed(SPLIT, { "sub-btc": btcSubmarine({ status: "transaction.confirmed" }) });
    tipHeight = REFUND_TIMEOUT;
    const tips = await makerV2TipForListing();
    expect(tips).toEqual([{ chain: "bitcoin", network: "signet", height: REFUND_TIMEOUT }]);
    expect(fetchCalls).toContain(`${BTC_ESPLORA}/blocks/tip/height`);
    const [swap] = await listMakerV2Swaps(tips);
    expect(swap).toMatchObject({ chain: "bitcoin", refundable: true, timedOut: true });

    // A Liquid tip on the same network says nothing about a Bitcoin lockup.
    const [liquidJudged] = await listMakerV2Swaps({
      chain: "liquid",
      network: "signet",
      height: REFUND_TIMEOUT + 10,
    });
    expect(liquidJudged).toMatchObject({ refundable: false, timedOut: false });
  });
});
