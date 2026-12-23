/**
 * USDT-RGB → Lightning and L-USDT → Lightning after funding, and the
 * Lightning → L-USDT pay step, against a mocked swap SDK, mocked wallet
 * engines and a stateful Esplora.
 *
 * - "Settled" is the chain's word: a maker that reports the swap claimed while
 *   the lockup sits unspent leaves the swap open, and refundable from the
 *   timeout; a confirmed spend ends it.
 * - L-USDT refunds are script-path PSETs whose L-BTC fee the Liquid account
 *   funds. They are refused without that capability or the L-BTC reserve, and
 *   when the template or the funded output does not return the whole lock.
 * - USDT-RGB refunds are colored spends: cooperative when the maker failed the
 *   swap (falling back to the timeout if it will not co-sign), else the
 *   script path from the timeout. The RGB wallet hears of the broadcast first
 *   and takes the USDT back after.
 * - A reverse L-USDT invoice is not paid when the stored lock is below what
 *   the user approved.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({
  status: "transaction.claimed" as string,
  events: [] as string[],
  prepareLiquidRefund: vi.fn(),
  prepareRgbRefund: vi.fn(),
  prepareRgbCooperativeRefund: vi.fn(),
  partialSig: vi.fn(),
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
    free() {}
  }
  return {
    init: vi.fn(async () => undefined),
    SwapClient,
    getRgbRefundPartialSig: sdk.partialSig,
    SwapMasterKey: {
      fromWalletMnemonic: () => ({
        deriveSwapKey: () => ({ publicKey: "02".padEnd(66, "a"), secretKey: "11".repeat(32) }),
        derivePreimage: () => ({ preimage: "99".repeat(32), sha256: "", hash160: "" }),
        masterXpub: () => "tpubTEST",
      }),
    },
    SwapScript: {
      fromChain: () => ({
        prepareLiquidRefund: sdk.prepareLiquidRefund,
        free: () => undefined,
      }),
      fromSubmarine: () => ({
        prepareLiquidRefund: sdk.prepareLiquidRefund,
        prepareRgbRefund: sdk.prepareRgbRefund,
        prepareRgbCooperativeRefund: sdk.prepareRgbCooperativeRefund,
        free: () => undefined,
      }),
    },
  };
});

import {
  assertLiquidFeeReserve,
  makerV2AssetCapabilities,
  payMakerV2ReverseSwap,
  refundMakerV2Swap,
  type MakerV2SettleDeps,
  type RgbHtlcOperation,
  type RgbHtlcWallet,
} from "@/background/maker-v2-settle";
import {
  getMakerV2SwapRecord,
  isSubmarineActive,
  listMakerV2Swaps,
  USDT_RGB_CONTRACTS,
  type MakerV2RgbLock,
  type MakerV2SwapRecord,
} from "@/background/maker-v2";
import {
  L_USDT_ASSETS,
  LIQUID_FEE_RESERVE_SAT,
  LIQUID_PSET_UNSUPPORTED,
  lbtcAssetIdFor,
  RGB_FUNDING_UNSUPPORTED,
} from "@/background/maker-v2-assets";
import type { LiquidPsetFunder } from "@/protocols/liquid/pset-types";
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
const BTC_ESPLORA = "https://esplora.example/signet/api";
const LUSDT = L_USDT_ASSETS.signet!;
const LBTC = lbtcAssetIdFor("signet");
const CONTRACT = USDT_RGB_CONTRACTS.signet!;
// The signet maker's L-USDT lockup address shape: unconfidential taproot.
const LIQUID_LOCK_ADDRESS = "tex1p73w2rp8evxr6y52g964cca2skufnaq4n5q6lufzcwecdtcxvkj4qyc7c2k";
const LIQUID_LOCK_SCRIPT = "5120f45ca184f96187a251482eab8c7550b7133e82b3a035fe24587670d5e0ccb4aa";
const BTC_LOCK_ADDRESS = "tb1plockaddress";
const FUND_TXID = "1a".repeat(32);
const REFUND_TXID = "3c".repeat(32);
const SPENDER_TXID = "5e".repeat(32);
const TIMEOUT = 3_000;
const LUSDT_AMOUNT = 2_000_000_000;
const RGB_AMOUNT = 20_000_000;
const HTLC_SAT = 600;

// ── Esplora (both chains, keyed by path) ───────────────────────────────────

const chain = {
  tip: 2_000,
  /** The lockup output's spender, if any. */
  spent: null as null | { txid: string; confirmed: boolean },
  lockValue: HTLC_SAT as number | undefined,
  refund: null as null | "mempool" | "confirmed",
  posted: [] as string[],
};

function pathOf(url: string): string {
  const match = /\/api(\/.*)$/.exec(url);
  return match ? match[1] : url;
}

vi.stubGlobal(
  "fetch",
  vi.fn(async (url: string, init?: RequestInit) => {
    const path = pathOf(url);
    if (path === "/blocks/tip/height") return new Response(String(chain.tip));
    if (path === "/fee-estimates") return Response.json({ "2": 3 });
    if (path === `/tx/${FUND_TXID}`) {
      return Response.json({
        status: { confirmed: true, block_height: 1_990 },
        vout: [
          { scriptpubkey_address: "change", scriptpubkey: "0014" + "00".repeat(20), value: 10_000 },
          url.startsWith(BTC_ESPLORA)
            ? { scriptpubkey_address: BTC_LOCK_ADDRESS, value: chain.lockValue }
            : // Liquid Esplora names outputs unconfidentially; matched by script.
              {
                scriptpubkey: LIQUID_LOCK_SCRIPT,
                valuecommitment: "08aa",
                assetcommitment: "0abb",
              },
        ],
      });
    }
    if (path === `/tx/${FUND_TXID}/hex`) return new Response("02000000fund".replace("fund", "aa"));
    if (path === `/tx/${FUND_TXID}/outspend/1`) {
      return Response.json(
        chain.spent
          ? { spent: true, txid: chain.spent.txid, status: { confirmed: chain.spent.confirmed } }
          : { spent: false },
      );
    }
    if (path === `/tx/${REFUND_TXID}/status` || path === `/tx/${REFUND_TXID}`) {
      return chain.refund
        ? Response.json({
            confirmed: chain.refund === "confirmed",
            status: { confirmed: chain.refund === "confirmed" },
          })
        : new Response("not found", { status: 404 });
    }
    if (path === "/tx" && init?.method === "POST") {
      chain.posted.push(String(init.body));
      chain.refund = "mempool";
      return new Response(REFUND_TXID);
    }
    return new Response("not found", { status: 404 });
  }),
);

// ── Transactions ───────────────────────────────────────────────────────────

function le32(n: number): string {
  return [n, n >>> 8, n >>> 16, n >>> 24]
    .map((b) => (b & 0xff).toString(16).padStart(2, "0"))
    .join("");
}
function input(txid: string, vout: number): string {
  return (txid.match(/../g) ?? []).reverse().join("") + le32(vout) + "00" + "ffffffff";
}
/** A minimal Elements transaction spending the given outpoints (inputs only). */
function liquidSpendHex(...spends: Array<[string, number]>): string {
  return (
    "02000000" +
    "00" +
    spends.length.toString(16).padStart(2, "0") +
    spends.map(([t, v]) => input(t, v)).join("") +
    "00" +
    "00000000"
  );
}
/** A minimal Bitcoin transaction spending one outpoint. */
function btcSpendHex(txid: string, vout: number): string {
  return "02000000" + "01" + input(txid, vout) + "00" + "00000000";
}

function refundTx(hex: string) {
  return {
    txid: () => REFUND_TXID,
    hex: () => hex,
    broadcast: vi.fn(async () => {
      const record = await getMakerV2SwapRecord(currentId);
      sdk.events.push(
        record?.refundTxid === REFUND_TXID ? "broadcast(stored)" : "broadcast(unstored)",
      );
      chain.refund = "mempool";
      return REFUND_TXID;
    }),
    free: () => undefined,
  };
}

// ── Liquid account ─────────────────────────────────────────────────────────

let lbtcBalance = 50_000;
let fundedSecretsValue: bigint | null = null;
const funder: LiquidPsetFunder & { fundLiquidPset: ReturnType<typeof vi.fn> } = {
  fundLiquidPset: vi.fn(async (args: { pset: string }) => {
    sdk.events.push("fund");
    return {
      pset: `${args.pset}+lbtc`,
      paymentOutputSecrets: {
        assetId: LUSDT,
        value: fundedSecretsValue ?? BigInt(LUSDT_AMOUNT),
        assetBlindingFactor: "00".repeat(32),
        valueBlindingFactor: "00".repeat(32),
      },
    };
  }),
};

function liquidTemplate(over: Record<string, unknown> = {}) {
  return {
    pset: "pset",
    swapInputIndex: 0,
    paymentOutputIndex: 0,
    swapAssetId: LUSDT,
    policyAssetId: LBTC,
    amount: BigInt(LUSDT_AMOUNT),
    maxFee: 500n,
    ...over,
  };
}

let liquidRefundHex = liquidSpendHex([FUND_TXID, 1], ["77".repeat(32), 0]);
const finalizeLiquidRefund = vi.fn(() => refundTx(liquidRefundHex));

// ── RGB-L1 wallet ──────────────────────────────────────────────────────────

function operation(over: Partial<RgbHtlcOperation> = {}): RgbHtlcOperation {
  return {
    operationId: "op1",
    coloredPsbt: "colored",
    txid: REFUND_TXID,
    status: "prepared",
    broadcast: "not_attempted",
    allocations: [{ assetId: CONTRACT, vout: 1, amount: RGB_AMOUNT }],
    ...over,
  };
}

function makeWallet() {
  return {
    rgbHtlcLockConsignment: undefined as RgbHtlcWallet["rgbHtlcLockConsignment"],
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

function rgbTemplate(over: Record<string, unknown> = {}) {
  return {
    psbt: "psbt",
    swapOutpoint: `${FUND_TXID}:1`,
    swapInputIndex: 0,
    commitmentOutputIndex: 0,
    paymentOutputIndex: 1,
    assetId: CONTRACT,
    amount: BigInt(RGB_AMOUNT),
    paymentValue: 300n,
    maxFee: BigInt(HTLC_SAT),
    requiresFunding: false,
    ...over,
  };
}
const rgbFinalizeRefund = vi.fn(() => ({ transaction: refundTx(btcSpendHex(FUND_TXID, 1)) }));
const coopComplete = vi.fn(() => ({ transaction: refundTx(btcSpendHex(FUND_TXID, 1)) }));
const beginCooperativeRefund = vi.fn(() => ({
  request: () => ({ nonce: "n" }),
  complete: coopComplete,
  free: () => undefined,
}));

// ── Deps and records ───────────────────────────────────────────────────────

let withFunder = true;
function deps(): MakerV2SettleDeps {
  return {
    getMnemonic: async () => MNEMONIC,
    getLiquidAddress: async () => "tex1qrefund",
    getBitcoinAddress: async () => "tb1qrefund",
    getRgbHtlcWallet: async () => wallet,
    ...(withFunder ? { getLiquidPsetFunder: async () => funder } : {}),
    getLiquidFeeBalanceSat: async () => lbtcBalance,
  };
}

let currentId = "l1";

function lusdtSubmarine(over: Partial<MakerV2SwapRecord> = {}): MakerV2SwapRecord {
  return {
    id: "l1",
    kind: "submarine",
    pairId: "L-USDT/BTC",
    address: LIQUID_LOCK_ADDRESS,
    expectedAmount: LUSDT_AMOUNT,
    assetId: LUSDT,
    feeAssetId: LBTC,
    refundKeyIndex: 3,
    network: "signet",
    invoice: "lntbs1",
    invoiceAmount: 23_000,
    createdAt: 1,
    fundedTxid: FUND_TXID,
    createResponse: { id: "l1", timeoutBlockHeight: TIMEOUT },
    status: "transaction.claimed",
    ...over,
  } as MakerV2SwapRecord;
}

const RGB_LOCK: MakerV2RgbLock = {
  assetId: CONTRACT,
  amount: RGB_AMOUNT,
  recipientId: "tb:wvout:maker",
  blinding: "18446744073709551615",
  htlcSat: HTLC_SAT,
  transportEndpoints: ["rpcs://proxy.example/0.2/json-rpc"],
  minConfirmations: 1,
  cooperativeRefund: "rgb-coop-refund-v1",
} as MakerV2RgbLock;

function rgbSubmarine(over: Partial<MakerV2SwapRecord> = {}): MakerV2SwapRecord {
  return {
    id: "r1",
    kind: "submarine",
    pairId: "USDT-RGB/BTC",
    address: BTC_LOCK_ADDRESS,
    expectedAmount: RGB_AMOUNT,
    assetId: CONTRACT,
    rgbLock: RGB_LOCK,
    swapAuth: "swap-auth-token",
    refundKeyIndex: 5,
    network: "signet",
    invoice: "lntbs1",
    invoiceAmount: 23_000,
    createdAt: 1,
    fundedTxid: FUND_TXID,
    createResponse: { id: "r1", timeoutBlockHeight: TIMEOUT },
    status: "swap.expired",
    ...over,
  } as MakerV2SwapRecord;
}

async function seed(record: MakerV2SwapRecord) {
  currentId = record.id;
  await chrome.storage.local.set({
    [STORAGE_KEYS.MAKER_V2_URL]: "https://maker.signet.kaleidoswap.com/v2",
    [STORAGE_KEYS.PROTOCOLS]: {
      rgbL1: { network: "mutinynet", indexerUrl: BTC_ESPLORA },
      liquid: { network: "testnet" },
    },
    [STORAGE_KEYS.MAKER_V2_SWAPS]: { [record.id]: record },
  });
}

async function stored(id: string): Promise<MakerV2SwapRecord> {
  const record = await getMakerV2SwapRecord(id);
  if (!record) throw new Error(`no record ${id}`);
  return record;
}

beforeEach(() => {
  clearStorage();
  wallet = makeWallet();
  withFunder = true;
  lbtcBalance = 50_000;
  fundedSecretsValue = null;
  liquidRefundHex = liquidSpendHex([FUND_TXID, 1], ["77".repeat(32), 0]);
  sdk.status = "transaction.claimed";
  sdk.events.length = 0;
  chain.tip = 2_000;
  chain.spent = null;
  chain.lockValue = HTLC_SAT;
  chain.refund = null;
  chain.posted.length = 0;
  funder.fundLiquidPset.mockClear();
  finalizeLiquidRefund.mockClear();
  sdk.prepareLiquidRefund.mockReset().mockImplementation(async () => ({
    template: () => liquidTemplate(),
    finalizeRefund: finalizeLiquidRefund,
    finalizeClaim: vi.fn(),
    free: () => undefined,
  }));
  rgbFinalizeRefund.mockClear();
  coopComplete.mockClear();
  beginCooperativeRefund.mockClear();
  const rgbSpend = () => ({
    template: () => rgbTemplate(),
    finalizeRefund: rgbFinalizeRefund,
    beginCooperativeRefund,
    free: () => undefined,
  });
  sdk.prepareRgbRefund.mockReset().mockImplementation(async () => rgbSpend());
  sdk.prepareRgbCooperativeRefund.mockReset().mockImplementation(async () => rgbSpend());
  sdk.partialSig.mockReset().mockImplementation(async () => ({ partialSig: "ps" }));
});

// ── "Settled" is the chain's word ──────────────────────────────────────────

describe("an asset submarine the maker reports claimed", () => {
  it("ends once the lockup is spent in a block", async () => {
    chain.spent = { txid: SPENDER_TXID, confirmed: true };
    await seed(lusdtSubmarine());
    const outcome = await refundMakerV2Swap("l1", deps());
    expect(outcome.state).toBe("not-refundable");
    const record = await stored("l1");
    expect(record.lockupClaimedAt).toBeTypeOf("number");
    expect(isSubmarineActive(record)).toBe(false);
    const [summary] = await listMakerV2Swaps();
    expect(summary.lockupClaimed).toBe(true);
  });

  it("stays open while the spend is only in the mempool", async () => {
    chain.spent = { txid: SPENDER_TXID, confirmed: false };
    await seed(lusdtSubmarine());
    expect((await refundMakerV2Swap("l1", deps())).state).toBe("not-refundable");
    const record = await stored("l1");
    expect(record.lockupClaimedAt).toBeUndefined();
    expect(isSubmarineActive(record)).toBe(true);
  });

  it("stays open, not refundable, while unspent before the timeout", async () => {
    await seed(lusdtSubmarine());
    expect((await refundMakerV2Swap("l1", deps())).state).toBe("not-refundable");
    const record = await stored("l1");
    expect(record.lockupUnspentSeenAt).toBeTypeOf("number");
    expect(isSubmarineActive(record)).toBe(true);
    expect(sdk.prepareLiquidRefund).not.toHaveBeenCalled();
  });

  it("is refunded when still unspent past the timeout", async () => {
    chain.tip = TIMEOUT;
    await seed(lusdtSubmarine());
    const outcome = await refundMakerV2Swap("l1", deps());
    expect(outcome).toEqual({ state: "broadcast", txid: REFUND_TXID });
    expect(sdk.events).toEqual(["fund", "broadcast(stored)"]);
  });
});

// ── L-USDT refunds ─────────────────────────────────────────────────────────

describe("L-USDT refund", () => {
  it("takes back a chain swap's lock the maker abandoned, once the user confirmed", async () => {
    sdk.status = "transaction.refunded.confirmed";
    await seed(
      lusdtSubmarine({
        kind: "chain",
        status: "transaction.refunded.confirmed",
        createResponse: {
          id: "l1",
          claimDetails: {},
          lockupDetails: { timeoutBlockHeight: TIMEOUT },
        },
      }),
    );
    expect((await refundMakerV2Swap("l1", deps())).state).toBe("awaiting-confirmation");
    const waiting = await refundMakerV2Swap("l1", deps(), undefined, { userConfirmed: true });
    expect(waiting).toMatchObject({ state: "waiting", refundableAtHeight: TIMEOUT });
    chain.tip = TIMEOUT;
    expect(await refundMakerV2Swap("l1", deps())).toEqual({
      state: "broadcast",
      txid: REFUND_TXID,
    });
  });

  it("waits for the timeout when the maker failed the swap: no cooperative path", async () => {
    sdk.status = "swap.expired";
    await seed(lusdtSubmarine({ status: "swap.expired" }));
    const outcome = await refundMakerV2Swap("l1", deps());
    expect(outcome).toMatchObject({ state: "waiting", refundableAtHeight: TIMEOUT });
    expect((await stored("l1")).refundableAtHeight).toBe(TIMEOUT);
    expect(sdk.prepareLiquidRefund).not.toHaveBeenCalled();
  });

  it("funds the PSET's L-BTC fee, finalizes and stores before broadcasting", async () => {
    sdk.status = "swap.expired";
    chain.tip = TIMEOUT + 1;
    await seed(lusdtSubmarine({ status: "swap.expired" }));
    const outcome = await refundMakerV2Swap("l1", deps());
    expect(outcome).toEqual({ state: "broadcast", txid: REFUND_TXID });
    const params = sdk.prepareLiquidRefund.mock.calls[0][0];
    expect(params).toMatchObject({
      outputAddress: "tex1qrefund",
      swapId: "l1",
      lockupTxHex: "02000000aa",
    });
    expect(funder.fundLiquidPset).toHaveBeenCalledWith(
      expect.objectContaining({ pset: "pset", policyAssetId: LBTC, swapInputIndex: 0 }),
    );
    const [funded] = finalizeLiquidRefund.mock.calls[0] as unknown as [
      { pset: string; paymentOutputSecrets: { value: bigint } },
    ];
    expect(funded.pset).toBe("pset+lbtc");
    expect(funded.paymentOutputSecrets.value).toBe(BigInt(LUSDT_AMOUNT));
    const record = await stored("l1");
    expect(record.refundTxid).toBe(REFUND_TXID);
    expect(record.refundAddress).toBe("tex1qrefund");
  });

  it("is refused without the Liquid engine's PSET funding", async () => {
    withFunder = false;
    chain.tip = TIMEOUT;
    await seed(lusdtSubmarine({ status: "swap.expired" }));
    sdk.status = "swap.expired";
    await expect(refundMakerV2Swap("l1", deps())).rejects.toThrow(LIQUID_PSET_UNSUPPORTED);
    expect(sdk.events).not.toContain("broadcast(stored)");
  });

  it("is refused when the Liquid account lacks the L-BTC reserve", async () => {
    lbtcBalance = LIQUID_FEE_RESERVE_SAT - 1;
    chain.tip = TIMEOUT;
    sdk.status = "swap.expired";
    await seed(lusdtSubmarine({ status: "swap.expired" }));
    await expect(refundMakerV2Swap("l1", deps())).rejects.toThrow(/L-BTC/);
    expect(funder.fundLiquidPset).not.toHaveBeenCalled();
  });

  it.each([
    ["another asset", { swapAssetId: "ff".repeat(32) }],
    ["less than the lock", { amount: BigInt(LUSDT_AMOUNT - 1) }],
    ["a fee asset that is not L-BTC", { policyAssetId: LUSDT }],
    ["a fee above the cap", { maxFee: 5_000n }],
  ])("refuses a template that moves %s", async (_name, over) => {
    sdk.prepareLiquidRefund.mockImplementation(async () => ({
      template: () => liquidTemplate(over),
      finalizeRefund: finalizeLiquidRefund,
      free: () => undefined,
    }));
    chain.tip = TIMEOUT;
    sdk.status = "swap.expired";
    await seed(lusdtSubmarine({ status: "swap.expired" }));
    await expect(refundMakerV2Swap("l1", deps())).rejects.toThrow(/Not signing it/);
    expect(funder.fundLiquidPset).not.toHaveBeenCalled();
  });

  it("refuses a funded PSET that does not pay the whole lock back", async () => {
    fundedSecretsValue = BigInt(LUSDT_AMOUNT - 1);
    chain.tip = TIMEOUT;
    sdk.status = "swap.expired";
    await seed(lusdtSubmarine({ status: "swap.expired" }));
    await expect(refundMakerV2Swap("l1", deps())).rejects.toThrow(/whole L-USDT lockup/);
    expect(finalizeLiquidRefund).not.toHaveBeenCalled();
  });

  it("refuses bytes that do not spend this wallet's lockup at the swap input", async () => {
    liquidRefundHex = liquidSpendHex(["77".repeat(32), 0], ["88".repeat(32), 1]);
    chain.tip = TIMEOUT;
    sdk.status = "swap.expired";
    await seed(lusdtSubmarine({ status: "swap.expired" }));
    await expect(refundMakerV2Swap("l1", deps())).rejects.toThrow(
      /does not spend this wallet's lockup/,
    );
    expect((await stored("l1")).refundTxid).toBeUndefined();
    expect(sdk.events).not.toContain("broadcast(stored)");
  });
});

// ── USDT-RGB refunds ───────────────────────────────────────────────────────

describe("USDT-RGB refund", () => {
  it("is cooperative when the maker failed the swap: co-signed, marked, then handed back", async () => {
    sdk.status = "swap.expired";
    await seed(rgbSubmarine());
    const outcome = await refundMakerV2Swap("r1", deps());
    expect(outcome).toEqual({ state: "broadcast", txid: REFUND_TXID });
    expect(sdk.prepareRgbCooperativeRefund).toHaveBeenCalled();
    expect(sdk.prepareRgbRefund).not.toHaveBeenCalled();
    expect(sdk.partialSig).toHaveBeenCalledWith(
      expect.anything(),
      "r1",
      { nonce: "n" },
      "swap-auth-token",
    );
    expect(sdk.events).toEqual([
      "accept",
      "prepare",
      "mark",
      "broadcast(stored)",
      "apply",
      "provide",
    ]);
    const record = await stored("r1");
    expect(record.rgbRefundOperationId).toBe("op1");
    expect(record.rgbProvidedAt).toBeTypeOf("number");
  });

  it("aborts and waits for the timeout when the maker will not co-sign", async () => {
    sdk.status = "swap.expired";
    sdk.partialSig.mockRejectedValue(new Error("refused"));
    await seed(rgbSubmarine());
    const outcome = await refundMakerV2Swap("r1", deps());
    expect(outcome).toMatchObject({ state: "waiting", refundableAtHeight: TIMEOUT });
    expect(sdk.events).toContain("abort");
    expect(sdk.events).not.toContain("broadcast(stored)");
    const record = await stored("r1");
    expect(record.rgbRefundOperationId).toBeUndefined();
    expect(record.refundableAtHeight).toBe(TIMEOUT);
  });

  it("waits without a swap credential, then takes the script path from the timeout", async () => {
    sdk.status = "swap.expired";
    await seed(rgbSubmarine({ swapAuth: undefined }));
    expect((await refundMakerV2Swap("r1", deps())).state).toBe("waiting");
    expect(sdk.prepareRgbRefund).not.toHaveBeenCalled();

    chain.tip = TIMEOUT;
    const outcome = await refundMakerV2Swap("r1", deps());
    expect(outcome).toEqual({ state: "broadcast", txid: REFUND_TXID });
    expect(sdk.prepareRgbRefund).toHaveBeenCalled();
    expect(sdk.prepareRgbCooperativeRefund).not.toHaveBeenCalled();
    expect(rgbFinalizeRefund).toHaveBeenCalled();
  });

  it("accepts a proxy-free lock with the consignment this wallet kept", async () => {
    sdk.status = "swap.expired";
    await seed(
      rgbSubmarine({
        rgbLock: { ...RGB_LOCK, transportEndpoints: undefined },
        rgbLockConsignment: "a2VwdA==",
        rgbLockVout: 0,
      }),
    );
    expect((await refundMakerV2Swap("r1", deps())).state).toBe("broadcast");
    expect(wallet.acceptRgbHtlcLock).toHaveBeenCalledWith(
      expect.objectContaining({ consignment: "a2VwdA==" }),
    );
  });

  it("reads a lost lock consignment back from the RGB wallet", async () => {
    sdk.status = "swap.expired";
    const recover = vi.fn(async () => ({ consignment: "cmVhZA==", vout: 0 }));
    wallet = { ...makeWallet(), rgbHtlcLockConsignment: recover };
    await seed(rgbSubmarine({ rgbLock: { ...RGB_LOCK, transportEndpoints: undefined } }));
    expect((await refundMakerV2Swap("r1", deps())).state).toBe("broadcast");
    expect(recover).toHaveBeenCalledWith({ assetId: CONTRACT, lockTxid: FUND_TXID });
    expect(wallet.acceptRgbHtlcLock).toHaveBeenCalledWith(
      expect.objectContaining({ consignment: "cmVhZA==" }),
    );
    expect((await stored("r1")).rgbLockConsignment).toBe("cmVhZA==");
  });

  it("leaves the lock untouched when no consignment can be found", async () => {
    sdk.status = "swap.expired";
    wallet = { ...makeWallet(), rgbHtlcLockConsignment: vi.fn(async () => null) };
    await seed(rgbSubmarine({ rgbLock: { ...RGB_LOCK, transportEndpoints: undefined } }));
    await expect(refundMakerV2Swap("r1", deps())).rejects.toThrow(/stays in the HTLC/);
    expect(wallet.acceptRgbHtlcLock).not.toHaveBeenCalled();
    expect(wallet.prepareRgbHtlcSpend).not.toHaveBeenCalled();
  });

  it("refunds a claimed-but-unspent lock from the timeout", async () => {
    sdk.status = "transaction.claimed";
    chain.tip = TIMEOUT;
    await seed(rgbSubmarine({ status: "transaction.claimed" }));
    expect((await refundMakerV2Swap("r1", deps())).state).toBe("broadcast");
    expect(sdk.prepareRgbRefund).toHaveBeenCalled();
  });

  it("refuses when the lockup does not carry the HTLC value it was funded with", async () => {
    chain.lockValue = HTLC_SAT + 1;
    sdk.status = "swap.expired";
    await seed(rgbSubmarine());
    await expect(refundMakerV2Swap("r1", deps())).rejects.toThrow(/not the 600/);
    expect(wallet.prepareRgbHtlcSpend).not.toHaveBeenCalled();
  });

  it("aborts a colored spend that does not return the whole lock", async () => {
    wallet.prepareRgbHtlcSpend.mockImplementation(async () =>
      operation({ allocations: [{ assetId: CONTRACT, vout: 1, amount: RGB_AMOUNT - 1 }] }),
    );
    sdk.status = "swap.expired";
    await seed(rgbSubmarine());
    await expect(refundMakerV2Swap("r1", deps())).rejects.toThrow(/whole lock/);
    expect(wallet.abortRgbHtlcOperation).toHaveBeenCalledWith("op1");
    expect(sdk.events).not.toContain("broadcast(stored)");
  });

  it("finishes the hand-over before calling a saved refund confirmed", async () => {
    chain.refund = "confirmed";
    await seed(
      rgbSubmarine({ refundTxid: REFUND_TXID, refundTxHex: "00", rgbRefundOperationId: "op1" }),
    );
    expect(await refundMakerV2Swap("r1", deps())).toEqual({
      state: "confirmed",
      txid: REFUND_TXID,
    });
    expect(wallet.provideRgbHtlcReceive).toHaveBeenCalled();
    expect((await stored("r1")).refundConfirmedAt).toBeTypeOf("number");
  });
});

// ── Lightning → L-USDT: the approved amount before paying ─────────────────

describe("Lightning → L-USDT pay", () => {
  it("does not pay when the stored lock is below what the user approved", async () => {
    const reverse = {
      id: "v1",
      kind: "reverse",
      pairId: "BTC/L-USDT",
      address: LIQUID_LOCK_ADDRESS,
      expectedAmount: 8_000_000,
      approvedMinReceive: 8_000_001,
      assetId: LUSDT,
      refundKeyIndex: 1,
      network: "signet",
      invoice: "lntbs1",
      invoiceAmount: 10_000,
      createdAt: 1,
      createResponse: { id: "v1", timeoutBlockHeight: TIMEOUT },
    } as unknown as MakerV2SwapRecord;
    await seed(reverse);
    await expect(
      payMakerV2ReverseSwap("v1", "SPARK", {} as Parameters<typeof payMakerV2ReverseSwap>[2]),
    ).rejects.toThrow(/less than the 8000001 you approved/);
    expect((await stored("v1")).paymentStartedAt).toBeUndefined();
  });
});

// ── What gates the routes ──────────────────────────────────────────────────

describe("asset route capabilities", () => {
  it("reports each route blocked, with the reason, while the engine lacks it", async () => {
    const caps = await makerV2AssetCapabilities({
      ...deps(),
      getRgbHtlcFunder: async () => {
        throw new Error(RGB_FUNDING_UNSUPPORTED);
      },
      getLiquidPsetFunder: undefined,
    });
    expect(caps.usdtRgbToLightning).toEqual({ ready: false, reason: RGB_FUNDING_UNSUPPORTED });
    expect(caps.liquidUsdt).toMatchObject({ ready: false, reason: LIQUID_PSET_UNSUPPORTED });
  });

  it("reports a route ready once the engine has it", async () => {
    const caps = await makerV2AssetCapabilities({
      ...deps(),
      getRgbHtlcFunder: async () => ({
        fundRgbHtlcLock: vi.fn(),
        rgbHtlcLockConsignment: async () => null,
      }),
    });
    expect(caps.liquidUsdt.ready).toBe(true);
    expect(caps.usdtRgbToLightning.ready).toBe(true);
  });

  it("requires the L-BTC reserve for any L-USDT step", async () => {
    lbtcBalance = LIQUID_FEE_RESERVE_SAT;
    await expect(assertLiquidFeeReserve(deps())).resolves.toBeUndefined();
    lbtcBalance = LIQUID_FEE_RESERVE_SAT - 1;
    await expect(assertLiquidFeeReserve(deps())).rejects.toThrow(/in L-BTC/);
  });
});
