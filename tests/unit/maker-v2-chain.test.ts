/**
 * Chain swaps (BTC → L-USDT, L-USDT → BTC, BTC → L-BTC): the route, the
 * record, the claim of the maker's lockup, and the refund of this wallet's own.
 *
 * The SDK is mocked, so these pin this wallet's own rules: which side each
 * script is built for, what the claim and refund are checked against, and that
 * a built claim and a refund never both go out.
 */

import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({
  status: "transaction.server.confirmed" as string,
  preimage: "99".repeat(32),
  prepareLiquidClaim: vi.fn(),
  prepareLiquidRefund: vi.fn(),
  constructClaim: vi.fn(),
  finalizeClaim: vi.fn(),
  finalizeRefund: vi.fn(),
  constructRefund: vi.fn(),
  fromChain: vi.fn(),
  createChainSwap: vi.fn(),
  chainPairs: vi.fn(),
  nextIndex: 0,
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
      return { status: sdk.status };
    }
    chainPairs = sdk.chainPairs;
    createChainSwap = sdk.createChainSwap;
    async swapRestoreIndex() {
      return { index: -1 };
    }
    free() {}
  }
  return {
    init: vi.fn(async () => undefined),
    SwapClient,
    getRgbRefundPartialSig: vi.fn(),
    SwapMasterKey: {
      fromWalletMnemonic: () => ({
        deriveSwapKey: (i: bigint) => ({
          publicKey: `02${String(i).padStart(64, "0")}`,
          secretKey: "11".repeat(32),
        }),
        derivePreimage: () => ({
          preimage: sdk.preimage,
          sha256: bytesToHex(sha256(hexToBytes(sdk.preimage))),
          hash160: "",
        }),
        masterXpub: () => "tpubTEST",
      }),
    },
    SwapScript: {
      fromChain: (...args: unknown[]) => {
        sdk.fromChain(...args);
        return {
          prepareLiquidClaim: sdk.prepareLiquidClaim,
          prepareLiquidRefund: sdk.prepareLiquidRefund,
          constructClaim: sdk.constructClaim,
          constructRefund: sdk.constructRefund,
          free: () => undefined,
        };
      },
    },
  };
});

import {
  claimMakerV2ReverseSwap,
  handleMakerV2WatchAlarm,
  refundMakerV2Swap,
  type MakerV2SettleDeps,
} from "@/background/maker-v2-settle";
import {
  assertChainAssetLockBound,
  createMakerV2ChainSwap,
  getMakerV2SwapRecord,
  isChainActive,
  isSubmarineRefundable,
  listMakerV2Swaps,
  recordChain,
  recordClaimChain,
  type MakerV2SwapRecord,
} from "@/background/maker-v2";
import { refundLeafLocktime } from "@/background/maker-v2-settle";
import { L_USDT_ASSETS, lbtcAssetIdFor } from "@/background/maker-v2-assets";
import {
  assetRouteReady,
  buildMakerRoutes,
  estimateMakerRoute,
  isAssetRoute,
  readMakerTerms,
} from "@/components/swap/maker-routes";
import {
  chainSteps,
  swapPhase,
  swapRouteLabel,
  swapUsdtDecimals,
} from "@/components/swap/btc-lightning-model";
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
const LUSDT = L_USDT_ASSETS.signet!;
const LBTC = lbtcAssetIdFor("signet");
const LIQUID_LOCK = "tex1p73w2rp8evxr6y52g964cca2skufnaq4n5q6lufzcwecdtcxvkj4qyc7c2k";
const BTC_LOCK = "tb1pbtclockupaddress";
const BTC_SERVER_LOCK = "tb1pmakerlockupaddress";
const SERVER_TXID = "1a".repeat(32);
const FUND_TXID = "2b".repeat(32);
const CLAIM_TXID = "3c".repeat(32);
const REFUND_TXID = "4d".repeat(32);
const FEE_INPUT = "77".repeat(32);
const LOCK_SAT = 50_000;
const UNITS = 4_000_000_000;
const TIMEOUT = 2_000;

const net = {
  liquidTip: 1_001,
  btcTip: 1_500,
  utxo: { asset: LUSDT, value: UNITS, height: 1_000 } as {
    asset: string;
    value: number;
    height: number;
  },
  btcUtxo: { value: 49_000, height: 1_000 } as { value: number; height: number },
  posted: [] as string[],
};

vi.stubGlobal(
  "fetch",
  vi.fn(async (url: string, init?: RequestInit) => {
    const liquid = /liquid/i.test(url);
    const path = /\/api(\/.*)$/.exec(url)?.[1] ?? url.replace(/^https?:\/\/[^/]+/, "");
    if (path === "/blocks/tip/height")
      return new Response(String(liquid ? net.liquidTip : net.btcTip));
    if (path === `/tx/${SERVER_TXID}/outspend/0`) return Response.json({ spent: false });
    if (path === `/address/${LIQUID_LOCK}/utxo`) {
      return Response.json([
        {
          txid: SERVER_TXID,
          vout: 0,
          value: net.utxo.value,
          asset: net.utxo.asset,
          status: { confirmed: true, block_height: net.utxo.height },
        },
      ]);
    }
    if (path === `/address/${BTC_SERVER_LOCK}/utxo`) {
      return Response.json([
        {
          txid: SERVER_TXID,
          vout: 0,
          value: net.btcUtxo.value,
          status: { confirmed: true, block_height: net.btcUtxo.height },
        },
      ]);
    }
    if (path === `/tx/${FUND_TXID}`) {
      return Response.json({
        status: { confirmed: true },
        vout: [{ scriptpubkey_address: LIQUID_LOCK, value: UNITS }],
      });
    }
    if (path === `/tx/${FUND_TXID}/hex`) return new Response("02000000bb");
    if (path === `/tx/${SERVER_TXID}/hex`) return new Response("02000000aa");
    if (path === `/tx/${CLAIM_TXID}/status` || path === `/tx/${REFUND_TXID}/status`) {
      return new Response("not found", { status: 404 });
    }
    if (path === "/tx" && init?.method === "POST") {
      net.posted.push(String(init.body));
      return new Response(CLAIM_TXID);
    }
    return new Response("not found", { status: 404 });
  }),
);

function le32(n: number): string {
  return [n, n >>> 8, n >>> 16, n >>> 24]
    .map((b) => (b & 0xff).toString(16).padStart(2, "0"))
    .join("");
}
function liquidSpendHex(...spends: Array<[string, number]>): string {
  const inputs = spends
    .map(([t, v]) => (t.match(/../g) ?? []).reverse().join("") + le32(v) + "00ffffffff")
    .join("");
  return "0200000000" + spends.length.toString(16).padStart(2, "0") + inputs + "0000000000";
}

let claimHex = liquidSpendHex([SERVER_TXID, 0], [FEE_INPUT, 1]);
function tx(txid: string, hex: string) {
  return {
    txid: () => txid,
    hex: () => hex,
    broadcast: vi.fn(async () => {
      sdk.events.push("broadcast");
      return txid;
    }),
    free: () => undefined,
  };
}

const funder = {
  fundLiquidPset: vi.fn(async (args: { pset: string }) => ({
    pset: `${args.pset}+lbtc`,
    paymentOutputSecrets: {
      assetId: LUSDT,
      value: String(UNITS),
      assetBlindingFactor: "00".repeat(32),
      valueBlindingFactor: "00".repeat(32),
    },
  })),
};

function deps(): MakerV2SettleDeps {
  return {
    getMnemonic: async () => MNEMONIC,
    getLiquidAddress: async () => "tex1qclaim",
    getBitcoinAddress: async () => "tb1qrefund",
    getLiquidPsetFunder: async () => funder,
    getLiquidFeeBalanceSat: async () => 20_000,
  };
}

const CLAIM_DETAILS = {
  // 0xb80b = 3000, pushed before OP_CHECKLOCKTIMEVERIFY.
  swapTree: { claimLeaf: {}, refundLeaf: { output: "02b80bb1" } },
  lockupAddress: LIQUID_LOCK,
  serverPublicKey: "03aa",
  timeoutBlockHeight: 3_000,
  amount: UNITS,
  blindingKey: "bb".repeat(32),
  assetId: LUSDT,
  feeAssetId: LBTC,
};
const LOCKUP_DETAILS = {
  swapTree: { claimLeaf: {}, refundLeaf: {} },
  lockupAddress: BTC_LOCK,
  serverPublicKey: "03cc",
  timeoutBlockHeight: TIMEOUT,
  amount: LOCK_SAT,
};

function chainRecord(over: Partial<MakerV2SwapRecord> = {}): MakerV2SwapRecord {
  return {
    id: "c1",
    kind: "chain",
    pairId: "BTC/L-USDT",
    address: BTC_LOCK,
    expectedAmount: LOCK_SAT,
    receiveAmount: UNITS,
    assetId: LUSDT,
    feeAssetId: LBTC,
    refundKeyIndex: 4,
    claimKeyIndex: 5,
    claimAddress: "tex1qclaim",
    network: "signet",
    invoice: "",
    invoiceAmount: LOCK_SAT,
    createdAt: 1,
    fundedTxid: FUND_TXID,
    preimageHash: bytesToHex(sha256(hexToBytes(sdk.preimage))),
    createResponse: { id: "c1", claimDetails: CLAIM_DETAILS, lockupDetails: LOCKUP_DETAILS },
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
  sdk.events.length = 0;
  sdk.status = "transaction.server.confirmed";
  net.liquidTip = 1_001;
  net.btcTip = 1_500;
  net.utxo = { asset: LUSDT, value: UNITS, height: 1_000 };
  net.btcUtxo = { value: 49_000, height: 1_000 };
  net.posted.length = 0;
  sdk.constructClaim.mockReset().mockImplementation(async () => tx(CLAIM_TXID, claimHex));
  sdk.finalizeRefund.mockReset();
  sdk.prepareLiquidRefund.mockReset();
  claimHex = liquidSpendHex([SERVER_TXID, 0], [FEE_INPUT, 1]);
  sdk.fromChain.mockClear();
  sdk.finalizeClaim.mockReset().mockImplementation(() => tx(CLAIM_TXID, claimHex));
  sdk.constructRefund.mockReset().mockImplementation(async () => tx(REFUND_TXID, "0200"));
  sdk.prepareLiquidClaim.mockReset().mockImplementation(async () => ({
    template: () => ({
      pset: "pset",
      swapInputIndex: 0,
      paymentOutputIndex: 0,
      swapAssetId: LUSDT,
      policyAssetId: LBTC,
      amount: BigInt(UNITS),
      maxFee: 400n,
    }),
    finalizeClaim: sdk.finalizeClaim,
    free: () => undefined,
  }));
});

describe("chain swap records", () => {
  it("locks and refunds on Bitcoin, claims on Liquid", () => {
    const record = chainRecord();
    expect(recordChain(record)).toBe("bitcoin");
    expect(recordClaimChain(record)).toBe("liquid");
  });

  it("is active once funded, until the claim or the refund confirms", () => {
    expect(isChainActive(chainRecord({ fundedTxid: undefined }))).toBe(false);
    expect(isChainActive(chainRecord())).toBe(true);
    expect(isChainActive(chainRecord({ claimTxid: CLAIM_TXID }))).toBe(true);
    expect(isChainActive(chainRecord({ claimConfirmedAt: 1 }))).toBe(false);
    expect(isChainActive(chainRecord({ refundConfirmedAt: 1 }))).toBe(false);
  });

  it("is refundable on a failed status, or past the timeout while no claim is out", () => {
    expect(isSubmarineRefundable(chainRecord({ status: "transaction.lockupFailed" }))).toBe(true);
    expect(isSubmarineRefundable(chainRecord())).toBe(false);
    const tip = { chain: "bitcoin" as const, network: "signet" as const, height: TIMEOUT };
    expect(isSubmarineRefundable(chainRecord(), tip)).toBe(true);
    expect(isSubmarineRefundable(chainRecord({ claimTxid: CLAIM_TXID }), tip)).toBe(false);
    expect(isSubmarineRefundable(chainRecord(), { ...tip, chain: "liquid" as const })).toBe(false);
  });

  it("lists the receive amount and the chain kind", async () => {
    await seed(chainRecord());
    const [swap] = await listMakerV2Swaps();
    expect(swap).toMatchObject({ kind: "chain", receiveAmount: UNITS, chain: "bitcoin" });
  });
});

describe("chain swap creation", () => {
  const pair = {
    BTC: {
      "L-USDT": {
        pairId: "BTC@L1/L-USDT@LIQUID",
        hash: "ab",
        rate: 80_000,
        limits: { minimal: 50_000, maximal: 1_000_000 },
        fees: {
          percentage: 0.5,
          minerFees: { server: 100_000_000, user: { lockup: 200, claim: 100 } },
        },
        toAssetId: LUSDT,
        feeAssetId: LBTC,
      },
    },
  };
  const created = (over: { lock?: number; units?: number; asset?: string } = {}) => ({
    id: "new1",
    swapAuth: "auth",
    lockupDetails: { ...LOCKUP_DETAILS, amount: BigInt(over.lock ?? LOCK_SAT) },
    claimDetails: {
      ...CLAIM_DETAILS,
      amount: BigInt(over.units ?? 3_900_000_000),
      assetId: over.asset ?? LUSDT,
    },
  });

  beforeEach(async () => {
    await seed();
    sdk.chainPairs.mockReset().mockResolvedValue(pair);
    sdk.createChainSwap.mockReset().mockResolvedValue(created());
  });

  it("stores two keys, the claim address and the approved terms", async () => {
    const quote = await createMakerV2ChainSwap(MNEMONIC, {
      from: "BTC",
      to: "L-USDT",
      amount: LOCK_SAT,
      claimAddress: "tex1qclaim",
      minReceive: 3_800_000_000,
    });
    expect(quote).toEqual({
      id: "new1",
      lockAmount: LOCK_SAT,
      receiveAmount: 3_900_000_000,
      claimHash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    const request = sdk.createChainSwap.mock.calls[0][1];
    expect(request).toMatchObject({ from: "BTC", to: "L-USDT", pairHash: "ab" });
    expect(request.userLockAmount).toBe(BigInt(LOCK_SAT));
    expect(request.claimPublicKey).not.toBe(request.refundPublicKey);
    // Off mainnet the SDK has no canonical L-USDT and refuses without it.
    expect(sdk.createChainSwap.mock.calls[0][2]).toBe(LUSDT);
    const record = await getMakerV2SwapRecord("new1");
    expect(record).toMatchObject({
      kind: "chain",
      pairId: "BTC/L-USDT",
      address: BTC_LOCK,
      claimAddress: "tex1qclaim",
      network: "signet",
      assetId: LUSDT,
      approvedMinReceive: 3_800_000_000,
    });
    expect(record?.claimKeyIndex).toBe((record?.refundKeyIndex ?? 0) + 1);
    expect(quote.claimHash).toBe(record?.preimageHash);
    expect(record?.preimageNonce).toMatch(/^[0-9a-f]{64}$/);
    expect(record?.swapAuth).toBe("auth");
  });

  it("refuses a lock other than the requested amount, another asset, or a short receive", async () => {
    const ask = (minReceive = 3_800_000_000) =>
      createMakerV2ChainSwap(MNEMONIC, {
        from: "BTC",
        to: "L-USDT",
        amount: LOCK_SAT,
        claimAddress: "tex1qclaim",
        minReceive,
      });
    sdk.createChainSwap.mockResolvedValue(created({ lock: LOCK_SAT + 1 }));
    await expect(ask()).rejects.toThrow(/not the 50000 requested/);
    sdk.createChainSwap.mockResolvedValue(created({ asset: LBTC }));
    await expect(ask()).rejects.toThrow(/not L-USDT/);
    sdk.createChainSwap.mockResolvedValue(created({ units: 3_000_000_000 }));
    await expect(ask()).rejects.toThrow(/outside the/);
    sdk.createChainSwap.mockResolvedValue(created({ units: 3_850_000_000 }));
    await expect(ask(3_900_000_000)).rejects.toThrow(/less than the 3900000000 you approved/);
    expect(await getMakerV2SwapRecord("new1")).toBeNull();
  }, 30_000);

  it("refuses amounts outside the pair's limits before the maker is asked", async () => {
    await expect(
      createMakerV2ChainSwap(MNEMONIC, {
        from: "BTC",
        to: "L-USDT",
        amount: 10_000,
        claimAddress: "tex1qclaim",
      }),
    ).rejects.toThrow(/takes 50000–1000000/);
    expect(sdk.createChainSwap).not.toHaveBeenCalled();
  });
});

describe("chain swap claim", () => {
  it("claims the maker's Liquid lockup with the claim key, stored before broadcast", async () => {
    await seed(chainRecord());
    const outcome = await claimMakerV2ReverseSwap("c1", deps());
    expect(outcome).toEqual({ state: "broadcast", txid: CLAIM_TXID });
    const [chainKind, , side, details] = sdk.fromChain.mock.calls[0];
    expect([chainKind, side]).toEqual(["liquid", "claim"]);
    expect(details).toMatchObject({ lockupAddress: LIQUID_LOCK });
    expect(sdk.fromChain.mock.calls[0][4]).toBe(`02${"5".padStart(64, "0")}`);
    expect(sdk.finalizeClaim.mock.calls[0][2]).toBe(sdk.preimage);
    const record = await getMakerV2SwapRecord("c1");
    expect(record).toMatchObject({ claimTxid: CLAIM_TXID, lockupTxid: SERVER_TXID });
  });

  it("checks the lockup against the L-USDT units the maker promised, not the BTC sent", async () => {
    net.utxo = { asset: LUSDT, value: LOCK_SAT, height: 1_000 };
    await seed(chainRecord());
    await expect(claimMakerV2ReverseSwap("c1", deps())).rejects.toThrow(/not the 4000000000 units/);
    expect(sdk.prepareLiquidClaim).not.toHaveBeenCalled();
  });

  it("still refunds its own lockup when the maker's cannot be claimed", async () => {
    net.utxo = { asset: LUSDT, value: LOCK_SAT, height: 1_000 };
    net.btcTip = TIMEOUT + 1;
    await seed(chainRecord());
    await handleMakerV2WatchAlarm(deps());
    expect(sdk.finalizeClaim).not.toHaveBeenCalled();
    expect(await getMakerV2SwapRecord("c1")).toMatchObject({ refundTxid: REFUND_TXID });
  });

  it("waits for two Liquid confirmations before revealing the preimage", async () => {
    net.liquidTip = 1_000;
    await seed(chainRecord());
    expect((await claimMakerV2ReverseSwap("c1", deps())).state).toBe("not-claimable");
    expect(sdk.finalizeClaim).not.toHaveBeenCalled();
  });

  it("does not reveal the preimage near the maker's Liquid timeout", async () => {
    net.liquidTip = 3_000 - 59;
    await seed(chainRecord());
    const outcome = await claimMakerV2ReverseSwap("c1", deps());
    expect(outcome).toMatchObject({ state: "not-claimable", reason: /Liquid timeout/ });
    expect(sdk.finalizeClaim).not.toHaveBeenCalled();
  });

  it("takes the deadline from the refund leaf, not the maker's timeout field", async () => {
    net.liquidTip = 3_000 - 59;
    const record = chainRecord();
    const details = record.createResponse!.claimDetails as Record<string, unknown>;
    // The field claims plenty of time; the script that is enforced says otherwise.
    await seed({
      ...record,
      createResponse: {
        ...record.createResponse,
        claimDetails: { ...details, timeoutBlockHeight: 9_999_999 },
      },
    });
    expect((await claimMakerV2ReverseSwap("c1", deps())).state).toBe("not-claimable");
    expect(sdk.finalizeClaim).not.toHaveBeenCalled();
  });

  it("never claims once a refund is out", async () => {
    await seed(chainRecord({ refundTxid: REFUND_TXID }));
    expect((await claimMakerV2ReverseSwap("c1", deps())).state).toBe("not-claimable");
    expect(sdk.prepareLiquidClaim).not.toHaveBeenCalled();
  });

  it("does not claim a recovered record, whose terms were never checked", async () => {
    await seed(chainRecord({ restored: true }));
    expect((await claimMakerV2ReverseSwap("c1", deps())).state).toBe("not-claimable");
    expect(sdk.prepareLiquidClaim).not.toHaveBeenCalled();
  });

  it("gives up without a claim when the maker abandoned the swap", async () => {
    await seed(chainRecord({ status: "swap.expired" }));
    sdk.status = "swap.expired";
    expect((await claimMakerV2ReverseSwap("c1", deps())).state).toBe("not-claimable");
    expect(sdk.prepareLiquidClaim).not.toHaveBeenCalled();
  });

  it("is refused without the Liquid engine's PSET funding", async () => {
    await seed(chainRecord());
    const noFunder: MakerV2SettleDeps = { ...deps(), getLiquidPsetFunder: undefined };
    await expect(claimMakerV2ReverseSwap("c1", noFunder)).rejects.toThrow(/fundLiquidPset/);
    expect(sdk.finalizeClaim).not.toHaveBeenCalled();
  });
});

describe("chain swap refund", () => {
  it("refunds the Bitcoin lockup by script once the timeout passed, to a wallet address", async () => {
    sdk.status = "transaction.confirmed";
    await seed(chainRecord({ status: "transaction.confirmed" }));
    net.btcTip = TIMEOUT;
    const outcome = await refundMakerV2Swap("c1", deps());
    expect(outcome).toEqual({ state: "broadcast", txid: REFUND_TXID });
    const [chainKind, , side, details, pub] = sdk.fromChain.mock.calls[0];
    expect([chainKind, side]).toEqual(["bitcoin", "lockup"]);
    expect(details).toMatchObject({ lockupAddress: BTC_LOCK });
    expect(pub).toBe(`02${"4".padStart(64, "0")}`);
    expect(sdk.constructRefund.mock.calls[0][0]).toMatchObject({
      outputAddress: "tb1qrefund",
      cooperative: false,
    });
    expect(await getMakerV2SwapRecord("c1")).toMatchObject({
      refundTxid: REFUND_TXID,
      refundAddress: "tb1qrefund",
    });
  });

  it("waits for the timeout while the maker still calls the swap live", async () => {
    sdk.status = "transaction.confirmed";
    await seed(chainRecord({ status: "transaction.confirmed" }));
    net.btcTip = TIMEOUT - 1;
    expect((await refundMakerV2Swap("c1", deps())).state).toBe("not-refundable");
    expect(sdk.constructRefund).not.toHaveBeenCalled();
  });

  it("refunds cooperatively first when the maker failed the swap", async () => {
    sdk.status = "transaction.lockupFailed";
    await seed(chainRecord({ status: "transaction.lockupFailed", swapAuth: "auth" }));
    net.btcTip = 100;
    expect((await refundMakerV2Swap("c1", deps())).state).toBe("broadcast");
    expect(sdk.constructRefund.mock.calls[0][0].cooperative).toBeUndefined();
    expect(sdk.constructRefund.mock.calls[0][0].swapAuth).toBe("auth");
  });

  it("is never refunded once a claim is out", async () => {
    await seed(chainRecord({ claimTxid: CLAIM_TXID }));
    net.btcTip = TIMEOUT + 10;
    await expect(refundMakerV2Swap("c1", deps())).rejects.toThrow(/claim out/);
    expect(sdk.constructRefund).not.toHaveBeenCalled();
  });

  it("is not refunded while the maker's lock is claimed or being claimed", async () => {
    sdk.status = "transaction.claim.pending";
    await seed(chainRecord({ status: "transaction.claim.pending" }));
    net.btcTip = TIMEOUT + 10;
    expect((await refundMakerV2Swap("c1", deps())).state).toBe("not-refundable");
  });
});

describe("chain route and progress", () => {
  const pairs = {
    submarine: {},
    reverse: {},
    chain: {
      BTC: {
        "L-USDT": {
          pairId: "BTC@L1/L-USDT@LIQUID",
          rate: 80_345,
          limits: { minimal: 50_000, maximal: 31_358_970 },
          fees: {
            percentage: 0.5,
            minerFees: { server: 100_431_542, user: { lockup: 200, claim: 100 } },
          },
        },
      },
    },
  };
  const accounts = {
    bitcoin: true,
    spark: false,
    lightningNode: false,
    externalPay: false,
    externalInvoice: false,
    arkade: false,
    liquid: true,
  };

  it("is offered only with both accounts connected and the pair published", () => {
    const route = {
      from: { account: "RGB_L1", ticker: "BTC" },
      to: { account: "LIQUID", ticker: "USDT" },
      kind: "chain",
    };
    expect(buildMakerRoutes(pairs, accounts)).toEqual([route]);
    expect(buildMakerRoutes(pairs, { ...accounts, liquid: false })).toEqual([]);
    expect(buildMakerRoutes(pairs, { ...accounts, bitcoin: false })).toEqual([]);
    expect(buildMakerRoutes({ ...pairs, chain: {} }, accounts)).toEqual([]);
  });

  it("reads the published terms for the route", () => {
    const [route] = buildMakerRoutes(pairs, accounts);
    expect(readMakerTerms(pairs, route).usdt).toMatchObject({
      minSat: 50_000,
      maxSat: 31_358_970,
      unitsPerSat: 80_345,
      decimals: 8,
    });
  });

  it("shows the Bitcoin lockup, the maker's lock and the claim as steps", () => {
    const base = {
      id: "c1",
      pairId: "BTC/L-USDT",
      chain: "bitcoin",
      kind: "chain",
      claimed: false,
      claimConfirmed: false,
      lockupLost: false,
      refundable: false,
      timedOut: false,
      refunded: false,
      expectedAmount: LOCK_SAT,
      invoiceAmount: LOCK_SAT,
      funded: true,
      createdAt: 1,
      fundedTxid: FUND_TXID,
    } as unknown as Parameters<typeof chainSteps>[0];
    expect(chainSteps(base, "transaction.server.mempool").map((s) => s.status)).toEqual([
      "done",
      "active",
      "pending",
    ]);
    expect(chainSteps(base, "transaction.server.confirmed").map((s) => s.status)).toEqual([
      "done",
      "done",
      "active",
    ]);
    expect(swapPhase({ ...base, claimConfirmed: true })).toBe("done");
    expect(swapPhase(base, "swap.expired")).toBe("failed");
    expect(swapPhase({ ...base, claimed: true }, "swap.expired")).toBe("pending");
  });
});

function bitcoinSpendHex(txid: string, vout: number): string {
  return (
    "02000000" +
    "0001" +
    "01" +
    (txid.match(/../g) ?? []).reverse().join("") +
    le32(vout) +
    "00ffffffff" +
    "00000000"
  );
}

const LBTC_CLAIM_DETAILS = {
  ...CLAIM_DETAILS,
  amount: 49_000,
  assetId: undefined,
  feeAssetId: undefined,
};
const BTC_CLAIM_DETAILS = {
  swapTree: { claimLeaf: {}, refundLeaf: { output: "02b80bb1" } },
  lockupAddress: BTC_SERVER_LOCK,
  serverPublicKey: "03aa",
  timeoutBlockHeight: 3_000,
  amount: 49_000,
};
const LUSDT_LOCKUP_DETAILS = {
  swapTree: { claimLeaf: {}, refundLeaf: {} },
  lockupAddress: LIQUID_LOCK,
  serverPublicKey: "03cc",
  timeoutBlockHeight: TIMEOUT,
  amount: UNITS,
  assetId: LUSDT,
  feeAssetId: LBTC,
};

function lbtcRecord(over: Partial<MakerV2SwapRecord> = {}): MakerV2SwapRecord {
  return chainRecord({
    pairId: "BTC/L-BTC",
    receiveAmount: 49_000,
    assetId: LBTC,
    feeAssetId: undefined,
    createResponse: { id: "c1", claimDetails: LBTC_CLAIM_DETAILS, lockupDetails: LOCKUP_DETAILS },
    ...over,
  });
}

function usdtLockRecord(over: Partial<MakerV2SwapRecord> = {}): MakerV2SwapRecord {
  return chainRecord({
    pairId: "L-USDT/BTC",
    address: LIQUID_LOCK,
    expectedAmount: UNITS,
    receiveAmount: 49_000,
    assetId: LUSDT,
    claimAddress: "tb1qclaim",
    invoiceAmount: 49_000,
    createResponse: {
      id: "c1",
      claimDetails: BTC_CLAIM_DETAILS,
      lockupDetails: LUSDT_LOCKUP_DETAILS,
    },
    ...over,
  });
}

describe("chain swap directions: records", () => {
  it("reads each side's chain off the pair", () => {
    expect([recordChain(chainRecord()), recordClaimChain(chainRecord())]).toEqual([
      "bitcoin",
      "liquid",
    ]);
    expect([recordChain(lbtcRecord()), recordClaimChain(lbtcRecord())]).toEqual([
      "bitcoin",
      "liquid",
    ]);
    expect([recordChain(usdtLockRecord()), recordClaimChain(usdtLockRecord())]).toEqual([
      "liquid",
      "bitcoin",
    ]);
  });

  it("refunds an L-USDT lock on Liquid, by timeout, only while no claim is out", () => {
    const tip = { chain: "liquid" as const, network: "signet" as const, height: TIMEOUT };
    const live = usdtLockRecord({ status: "transaction.confirmed" });
    expect(isSubmarineRefundable(live, tip)).toBe(true);
    expect(isSubmarineRefundable(live, { ...tip, chain: "bitcoin" as const })).toBe(false);
    expect(isSubmarineRefundable({ ...live, claimTxid: CLAIM_TXID }, tip)).toBe(false);
    expect(isSubmarineRefundable(usdtLockRecord({ status: "swap.expired" }))).toBe(true);
  });

  it("bounds an L-USDT lock right before funding", () => {
    const ok = usdtLockRecord({ assetRate: 0.0000125 });
    expect(() => assertChainAssetLockBound(ok)).not.toThrow();
    expect(() => assertChainAssetLockBound({ ...ok, expectedAmount: UNITS + 1 })).toThrow(
      /no longer matches/,
    );
    expect(() => assertChainAssetLockBound({ ...ok, assetRate: undefined })).toThrow(
      /no usable rate/,
    );
    expect(() => assertChainAssetLockBound({ ...ok, assetRate: 1 })).toThrow(/capped/);
  });
});

describe("chain swap BTC → L-BTC", () => {
  const pair = {
    BTC: {
      "L-BTC": {
        pairId: "BTC@L1/L-BTC@LIQUID",
        hash: "cd",
        rate: 1,
        limits: { minimal: 25_000, maximal: 1_000_000 },
        fees: { percentage: 0.25, minerFees: { server: 300, user: { claim: 100 } } },
      },
    },
  };
  const created = (over: { units?: number; asset?: string } = {}) => ({
    id: "lb1",
    swapAuth: "auth",
    lockupDetails: { ...LOCKUP_DETAILS, amount: BigInt(LOCK_SAT) },
    claimDetails: {
      ...LBTC_CLAIM_DETAILS,
      amount: BigInt(over.units ?? 49_000),
      ...(over.asset ? { assetId: over.asset } : {}),
    },
  });

  beforeEach(async () => {
    await seed();
    sdk.chainPairs.mockReset().mockResolvedValue(pair);
    sdk.createChainSwap.mockReset().mockResolvedValue(created());
  });

  it("creates a BTC lock that claims L-BTC into the Liquid account", async () => {
    const quote = await createMakerV2ChainSwap(MNEMONIC, {
      from: "BTC",
      to: "L-BTC",
      amount: LOCK_SAT,
      claimAddress: "tex1qclaim",
      minReceive: 48_000,
    });
    expect(quote).toEqual({
      id: "lb1",
      lockAmount: LOCK_SAT,
      receiveAmount: 49_000,
      claimHash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(sdk.createChainSwap.mock.calls[0][1]).toMatchObject({
      from: "BTC",
      to: "L-BTC",
      pairHash: "cd",
    });
    expect(await getMakerV2SwapRecord("lb1")).toMatchObject({
      kind: "chain",
      pairId: "BTC/L-BTC",
      assetId: LBTC,
      receiveAmount: 49_000,
      claimAddress: "tex1qclaim",
    });
  });

  it("refuses a short receive, another asset, and a below-floor amount", async () => {
    const ask = (minReceive?: number) =>
      createMakerV2ChainSwap(MNEMONIC, {
        from: "BTC",
        to: "L-BTC",
        amount: LOCK_SAT,
        claimAddress: "tex1qclaim",
        minReceive,
      });
    sdk.createChainSwap.mockResolvedValue(created({ units: 30_000 }));
    await expect(ask()).rejects.toThrow(/outside the/);
    sdk.createChainSwap.mockResolvedValue(created({ asset: LUSDT }));
    await expect(ask()).rejects.toThrow(/not for L-BTC/);
    sdk.createChainSwap.mockResolvedValue(created());
    await expect(ask(49_500)).rejects.toThrow(/less than the 49500 you approved/);
    expect(await getMakerV2SwapRecord("lb1")).toBeNull();
  }, 30_000);

  it("claims the L-BTC lockup with a plain claim, no PSET funder needed", async () => {
    net.utxo = { asset: LBTC, value: 49_000, height: 1_000 };
    claimHex = liquidSpendHex([SERVER_TXID, 0]);
    await seed(lbtcRecord());
    const noFunder: MakerV2SettleDeps = { ...deps(), getLiquidPsetFunder: undefined };
    expect(await claimMakerV2ReverseSwap("c1", noFunder)).toEqual({
      state: "broadcast",
      txid: CLAIM_TXID,
    });
    expect(sdk.prepareLiquidClaim).not.toHaveBeenCalled();
    expect(sdk.constructClaim.mock.calls[0][0]).toBe(sdk.preimage);
    expect(sdk.constructClaim.mock.calls[0][1]).toMatchObject({ outputAddress: "tex1qclaim" });
    expect(sdk.fromChain.mock.calls[0].slice(0, 3)).toEqual(["liquid", "signet", "claim"]);
  });

  it("refuses a lockup carrying the wrong asset or amount", async () => {
    net.utxo = { asset: LUSDT, value: 49_000, height: 1_000 };
    await seed(lbtcRecord());
    await expect(claimMakerV2ReverseSwap("c1", deps())).rejects.toThrow(/not L-BTC/);
    expect(sdk.constructClaim).not.toHaveBeenCalled();
  });

  it("refunds the Bitcoin lockup like the L-USDT direction", async () => {
    sdk.status = "transaction.confirmed";
    await seed(lbtcRecord({ status: "transaction.confirmed" }));
    net.btcTip = TIMEOUT;
    expect((await refundMakerV2Swap("c1", deps())).state).toBe("broadcast");
    expect(sdk.fromChain.mock.calls[0].slice(0, 3)).toEqual(["bitcoin", "signet", "lockup"]);
  });
});

describe("chain swap L-USDT → BTC", () => {
  const pair = {
    "L-USDT": {
      BTC: {
        pairId: "L-USDT@LIQUID/BTC@L1",
        hash: "ef",
        rate: 0.0000125,
        limits: { minimal: 1_000_000_000, maximal: 100_000_000_000 },
        fees: { percentage: 0.5, minerFees: { server: 300, user: { claim: 100 } } },
      },
    },
  };
  const created = (over: { lock?: number; sats?: number; asset?: string } = {}) => ({
    id: "ub1",
    swapAuth: "auth",
    lockupDetails: {
      ...LUSDT_LOCKUP_DETAILS,
      amount: BigInt(over.lock ?? UNITS),
      assetId: over.asset ?? LUSDT,
    },
    claimDetails: { ...BTC_CLAIM_DETAILS, amount: BigInt(over.sats ?? 49_000) },
  });
  const ask = (minReceive?: number) =>
    createMakerV2ChainSwap(MNEMONIC, {
      from: "L-USDT",
      to: "BTC",
      amount: UNITS,
      claimAddress: "tb1qclaim",
      minReceive,
    });

  beforeEach(async () => {
    await seed();
    sdk.chainPairs.mockReset().mockResolvedValue(pair);
    sdk.createChainSwap.mockReset().mockResolvedValue(created());
  });

  it("creates an L-USDT lock that claims BTC to a Bitcoin address", async () => {
    const quote = await ask(48_000);
    expect(quote).toEqual({
      id: "ub1",
      lockAmount: UNITS,
      receiveAmount: 49_000,
      claimHash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    const request = sdk.createChainSwap.mock.calls[0][1];
    expect(request).toMatchObject({ from: "L-USDT", to: "BTC", pairHash: "ef" });
    expect(request.userLockAmount).toBe(BigInt(UNITS));
    const record = await getMakerV2SwapRecord("ub1");
    expect(record).toMatchObject({
      kind: "chain",
      pairId: "L-USDT/BTC",
      address: LIQUID_LOCK,
      assetId: LUSDT,
      expectedAmount: UNITS,
      receiveAmount: 49_000,
      claimAddress: "tb1qclaim",
      assetRate: 0.0000125,
    });
  });

  it("refuses another lock amount, another asset, a short receive and out-of-range sizes", async () => {
    sdk.createChainSwap.mockResolvedValue(created({ lock: UNITS + 1 }));
    await expect(ask()).rejects.toThrow(/not the 4000000000 requested/);
    sdk.createChainSwap.mockResolvedValue(created({ asset: LBTC }));
    await expect(ask()).rejects.toThrow(/not L-USDT/);
    sdk.createChainSwap.mockResolvedValue(created({ sats: 30_000 }));
    await expect(ask()).rejects.toThrow(/outside the/);
    sdk.createChainSwap.mockResolvedValue(created());
    await expect(ask(49_500)).rejects.toThrow(/less than the 49500 you approved/);
    await expect(
      createMakerV2ChainSwap(MNEMONIC, {
        from: "L-USDT",
        to: "BTC",
        amount: 10,
        claimAddress: "tb1qclaim",
      }),
    ).rejects.toThrow(/takes 1000000000–100000000000/);
    expect(await getMakerV2SwapRecord("ub1")).toBeNull();
  }, 30_000);

  it("claims the maker's Bitcoin lockup with a plain claim after three confirmations", async () => {
    claimHex = bitcoinSpendHex(SERVER_TXID, 0);
    await seed(usdtLockRecord());
    const noFunder: MakerV2SettleDeps = { ...deps(), getLiquidPsetFunder: undefined };
    expect(await claimMakerV2ReverseSwap("c1", noFunder)).toEqual({
      state: "broadcast",
      txid: CLAIM_TXID,
    });
    expect(sdk.prepareLiquidClaim).not.toHaveBeenCalled();
    expect(sdk.constructClaim.mock.calls[0][1]).toMatchObject({
      outputAddress: "tb1qclaim",
      claimLockup: { chain: "bitcoin", txid: SERVER_TXID },
    });
    expect(sdk.fromChain.mock.calls[0].slice(0, 3)).toEqual(["bitcoin", "signet", "claim"]);
    expect(sdk.fromChain.mock.calls[0][4]).toBe(`02${"5".padStart(64, "0")}`);
    expect(await getMakerV2SwapRecord("c1")).toMatchObject({
      claimTxid: CLAIM_TXID,
      lockupTxid: SERVER_TXID,
    });
  });

  it("waits for confirmations and refuses a lockup of the wrong amount", async () => {
    await seed(usdtLockRecord());
    net.btcUtxo = { value: 49_000, height: 1_499 };
    expect((await claimMakerV2ReverseSwap("c1", deps())).state).toBe("not-claimable");
    net.btcUtxo = { value: 48_999, height: 1_000 };
    await expect(claimMakerV2ReverseSwap("c1", deps())).rejects.toThrow(/not the 49000 sat agreed/);
    expect(sdk.constructClaim).not.toHaveBeenCalled();
  });

  it("does not reveal the preimage near the maker's Bitcoin timeout", async () => {
    await seed(usdtLockRecord());
    net.btcTip = 3_000 - 5;
    expect(await claimMakerV2ReverseSwap("c1", deps())).toMatchObject({
      state: "not-claimable",
      reason: /Bitcoin timeout/,
    });
    expect(sdk.constructClaim).not.toHaveBeenCalled();
  });

  it("refunds the L-USDT lock through a funded PSET once the timeout passed", async () => {
    sdk.status = "transaction.lockupFailed";
    net.liquidTip = TIMEOUT;
    sdk.prepareLiquidRefund.mockImplementation(async () => ({
      template: () => ({
        pset: "pset",
        swapInputIndex: 0,
        paymentOutputIndex: 0,
        swapAssetId: LUSDT,
        policyAssetId: LBTC,
        amount: BigInt(UNITS),
        maxFee: 400n,
      }),
      finalizeRefund: sdk.finalizeRefund,
      free: () => undefined,
    }));
    sdk.finalizeRefund.mockImplementation(() =>
      tx(REFUND_TXID, liquidSpendHex([FUND_TXID, 0], [FEE_INPUT, 1])),
    );
    await seed(usdtLockRecord({ status: "transaction.lockupFailed" }));
    expect(await refundMakerV2Swap("c1", deps())).toEqual({
      state: "broadcast",
      txid: REFUND_TXID,
    });
    expect(sdk.fromChain.mock.calls[0].slice(0, 3)).toEqual(["liquid", "signet", "lockup"]);
    expect(sdk.fromChain.mock.calls[0][4]).toBe(`02${"4".padStart(64, "0")}`);
    expect(sdk.prepareLiquidRefund.mock.calls[0][0]).toMatchObject({ outputAddress: "tex1qclaim" });
    expect(await getMakerV2SwapRecord("c1")).toMatchObject({
      refundTxid: REFUND_TXID,
      refundAddress: "tex1qclaim",
    });
  });

  it("waits for the timeout, and is never refunded once a claim is out", async () => {
    sdk.status = "transaction.lockupFailed";
    net.liquidTip = TIMEOUT - 1;
    await seed(usdtLockRecord({ status: "transaction.lockupFailed" }));
    expect((await refundMakerV2Swap("c1", deps())).state).toBe("waiting");
    expect(sdk.prepareLiquidRefund).not.toHaveBeenCalled();
    await seed(usdtLockRecord({ claimTxid: CLAIM_TXID }));
    await expect(refundMakerV2Swap("c1", deps())).rejects.toThrow(/claim out/);
  });

  it("never claims once a refund is out", async () => {
    await seed(usdtLockRecord({ refundTxid: REFUND_TXID }));
    expect((await claimMakerV2ReverseSwap("c1", deps())).state).toBe("not-claimable");
    expect(sdk.constructClaim).not.toHaveBeenCalled();
  });
});

describe("chain swap directions: routes and progress", () => {
  const accounts = {
    bitcoin: true,
    spark: false,
    lightningNode: false,
    externalPay: false,
    externalInvoice: false,
    arkade: false,
    liquid: true,
  };
  const pairs = {
    submarine: {},
    reverse: {},
    chain: {
      "L-USDT": {
        BTC: {
          pairId: "L-USDT@LIQUID/BTC@L1",
          rate: 0.0000125,
          limits: { minimal: 1_000_000_000, maximal: 100_000_000_000 },
          fees: { percentage: 0.5, minerFees: 300 },
        },
      },
      BTC: {
        "L-BTC": {
          pairId: "BTC@L1/L-BTC@LIQUID",
          rate: 1,
          limits: { minimal: 25_000, maximal: 1_000_000 },
          fees: { percentage: 0.25, minerFees: 300 },
        },
      },
    },
  };

  it("offers L-USDT → BTC and BTC → L-BTC when the maker publishes them", () => {
    const routes = buildMakerRoutes(pairs, accounts);
    expect(routes).toEqual([
      {
        from: { account: "LIQUID", ticker: "USDT" },
        to: { account: "RGB_L1", ticker: "BTC" },
        kind: "chain",
      },
      {
        from: { account: "RGB_L1", ticker: "BTC" },
        to: { account: "LIQUID", ticker: "BTC" },
        kind: "chain",
      },
    ]);
    expect(buildMakerRoutes(pairs, { ...accounts, liquid: false })).toEqual([]);
    expect(buildMakerRoutes({ ...pairs, chain: { BTC: pairs.chain.BTC } }, accounts)).toHaveLength(
      1,
    );
  });

  it("does not offer BTC → L-BTC at a rate other than one to one", () => {
    const skewed = {
      ...pairs,
      chain: { BTC: { "L-BTC": { ...pairs.chain.BTC["L-BTC"], rate: 0.9 } } },
    };
    expect(buildMakerRoutes(skewed, accounts)).toEqual([]);
  });

  it("gates only the L-USDT route on the Liquid PSET funding", () => {
    const [usdtRoute, lbtcRoute] = buildMakerRoutes(pairs, accounts);
    const caps = { liquidUsdt: { ready: false }, usdtRgbToLightning: { ready: false } };
    expect(assetRouteReady(usdtRoute, caps)).toBe(false);
    expect(assetRouteReady(lbtcRoute, caps)).toBe(true);
    expect(isAssetRoute(lbtcRoute)).toBe(false);
  });

  it("estimates each direction in the receive asset's unit", () => {
    const [usdtRoute, lbtcRoute] = buildMakerRoutes(pairs, accounts);
    const fromUsdt = estimateMakerRoute(usdtRoute, readMakerTerms(pairs, usdtRoute), UNITS);
    expect(fromUsdt?.receive).toBeGreaterThan(40_000);
    expect(fromUsdt?.receive).toBeLessThan(50_000);
    expect(fromUsdt?.lbtcFees).toBe(true);
    const toLbtc = estimateMakerRoute(lbtcRoute, readMakerTerms(pairs, lbtcRoute), LOCK_SAT);
    expect(toLbtc?.receive).toBe(LOCK_SAT - Math.ceil(LOCK_SAT * 0.0025) - 300);
    expect(toLbtc?.lbtcFees).toBeUndefined();
  });

  it("labels and steps follow the direction", () => {
    const base = {
      id: "c1",
      chain: "liquid",
      kind: "chain",
      claimed: false,
      claimConfirmed: false,
      lockupLost: false,
      refundable: false,
      timedOut: false,
      refunded: false,
      funded: true,
      createdAt: 1,
      fundedTxid: FUND_TXID,
      expectedAmount: UNITS,
      invoiceAmount: 49_000,
    };
    const usdtToBtc = { ...base, pairId: "L-USDT/BTC" } as unknown as Parameters<
      typeof chainSteps
    >[0];
    expect(swapRouteLabel(usdtToBtc)).toBe("L-USDT → Bitcoin");
    expect(chainSteps(usdtToBtc, "transaction.server.confirmed").map((s) => s.label)).toEqual([
      "L-USDT sent",
      "Maker locks Bitcoin on chain",
      "Claimed to your Bitcoin account",
    ]);
    const toLbtc = { ...base, chain: "bitcoin", pairId: "BTC/L-BTC" } as unknown as Parameters<
      typeof chainSteps
    >[0];
    expect(swapRouteLabel(toLbtc)).toBe("Bitcoin → L-BTC");
    expect(chainSteps(toLbtc).map((s) => s.label)).toEqual([
      "Bitcoin sent",
      "Maker locks L-BTC on Liquid",
      "Claimed to your Liquid account",
    ]);
    expect(swapUsdtDecimals(usdtToBtc)).toBe(8);
  });
});

describe("refundLeafLocktime", () => {
  it("reads the CLTV push", () => {
    expect(refundLeafLocktime("02b80bb1")).toBe(3_000);
    expect(refundLeafLocktime("52b1")).toBe(2);
    expect(refundLeafLocktime("03a08601b175")).toBe(100_000);
  });
  it("ignores a 0xb1 byte inside pushed data and requires exactly one CLTV", () => {
    // push of a 2-byte blob containing 0xb1, then the real push and CLTV.
    expect(refundLeafLocktime("02b1b102b80bb1")).toBe(3_000);
    expect(refundLeafLocktime("02b80bb1" + "02b80bb1")).toBeNull();
  });
  it("rejects timestamps and non-minimal numbers", () => {
    expect(refundLeafLocktime("0400ca9a3bb1")).toBeNull();
    expect(refundLeafLocktime("03b80b00b1")).toBeNull();
  });
  it("is null without a readable locktime", () => {
    expect(refundLeafLocktime("75")).toBeNull();
    expect(refundLeafLocktime("zz")).toBeNull();
    expect(refundLeafLocktime(undefined)).toBeNull();
  });
});
