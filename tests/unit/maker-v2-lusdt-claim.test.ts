/**
 * Lightning → L-USDT: the claim. The lockup is checked on this wallet's own
 * Liquid Esplora (Tether's asset, the stored amount, two confirmations); the
 * SDK's caller-funded claim PSET gets its L-BTC fee from the Liquid account;
 * the preimage leaves only in a broadcast whose swap input is that lockup,
 * stored first.
 */

import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { bech32 } from "@scure/base";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({
  status: "transaction.confirmed" as string,
  preimage: "99".repeat(32),
  prepareLiquidClaim: vi.fn(),
  finalizeClaim: vi.fn(),
  constructClaim: vi.fn(),
  constructLiquidFeeOutputClaim: vi.fn(),
  supportsFeeOutputClaim: true,
  events: [] as string[],
}));

vi.mock("kaleidoswap", () => {
  class SwapClient {
    apiKeyId = undefined;
    apiKeyEnvironment = undefined;
    constructor(public url: string) {}
    async swap() {
      return { status: sdk.status };
    }
    free() {}
  }
  return {
    init: vi.fn(async () => undefined),
    SwapClient,
    getRgbRefundPartialSig: vi.fn(),
    SwapMasterKey: {
      fromWalletMnemonic: () => ({
        deriveSwapKey: () => ({ publicKey: "02".padEnd(66, "a"), secretKey: "11".repeat(32) }),
        derivePreimage: () => ({
          preimage: sdk.preimage,
          sha256: bytesToHex(sha256(hexToBytes(sdk.preimage))),
          hash160: "",
        }),
        masterXpub: () => "tpubTEST",
      }),
    },
    SwapScript: {
      get prototype() {
        return sdk.supportsFeeOutputClaim
          ? { constructLiquidFeeOutputClaim: sdk.constructLiquidFeeOutputClaim }
          : {};
      },
      fromReverse: () => ({
        prepareLiquidClaim: sdk.prepareLiquidClaim,
        constructClaim: sdk.constructClaim,
        constructLiquidFeeOutputClaim: sdk.constructLiquidFeeOutputClaim,
        free: () => undefined,
      }),
    },
  };
});

import { claimMakerV2ReverseSwap, type MakerV2SettleDeps } from "@/background/maker-v2-settle";
import { getMakerV2SwapRecord, type MakerV2SwapRecord } from "@/background/maker-v2";
import {
  L_USDT_ASSETS,
  LIQUID_PSET_UNSUPPORTED,
  lbtcAssetIdFor,
} from "@/background/maker-v2-assets";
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
const LOCK_ADDRESS = "tex1p73w2rp8evxr6y52g964cca2skufnaq4n5q6lufzcwecdtcxvkj4qyc7c2k";
const LOCK_TXID = "1a".repeat(32);
const CLAIM_TXID = "3c".repeat(32);
const FEE_INPUT = "77".repeat(32);
const AMOUNT = 8_232_000_000;

const chain = {
  lockupHex: "02000000aa",
  tip: 1_001,
  utxo: { asset: LUSDT, value: AMOUNT, height: 1_000 } as {
    asset: string;
    value: number;
    height: number;
  } | null,
  claim: null as null | "mempool",
};

vi.stubGlobal(
  "fetch",
  vi.fn(async (url: string, init?: RequestInit) => {
    const path = /\/api(\/.*)$/.exec(url)?.[1] ?? url;
    if (path === "/blocks/tip/height") return new Response(String(chain.tip));
    if (path === `/address/${LOCK_ADDRESS}/utxo`) {
      return Response.json(
        chain.utxo
          ? [
              {
                txid: LOCK_TXID,
                vout: 0,
                value: chain.utxo.value,
                asset: chain.utxo.asset,
                status: { confirmed: true, block_height: chain.utxo.height },
              },
            ]
          : [],
      );
    }
    if (path === `/tx/${LOCK_TXID}/outspend/0`) return Response.json({ spent: false });
    if (path === `/tx/${LOCK_TXID}/hex`) return new Response(chain.lockupHex);
    if (path === `/tx/${CLAIM_TXID}/status` || path === `/tx/${CLAIM_TXID}`) {
      return chain.claim
        ? Response.json({ confirmed: false, status: { confirmed: false } })
        : new Response("not found", { status: 404 });
    }
    if (path === "/tx" && init?.method === "POST") {
      chain.claim = "mempool";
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

interface TestOutput {
  asset?: string;
  value?: number;
  script: string;
}
/** An Elements transaction spending `spends` and paying `outputs` (explicit when given). */
function elementsTxHex(spends: Array<[string, number]>, outputs: TestOutput[]): string {
  const inputs = spends
    .map(([t, v]) => (t.match(/../g) ?? []).reverse().join("") + le32(v) + "00ffffffff")
    .join("");
  const outs = outputs
    .map((o) => {
      const asset = o.asset
        ? "01" + (o.asset.match(/../g) ?? []).reverse().join("")
        : "0a" + "11".repeat(32);
      const value =
        o.value !== undefined
          ? "01" + o.value.toString(16).padStart(16, "0")
          : "08" + "22".repeat(32);
      const nonce = o.asset ? "00" : "02" + "33".repeat(32);
      return asset + value + nonce + (o.script.length / 2).toString(16).padStart(2, "0") + o.script;
    })
    .join("");
  return (
    "0200000000" +
    spends.length.toString(16).padStart(2, "0") +
    inputs +
    outputs.length.toString(16).padStart(2, "0") +
    outs +
    "00000000"
  );
}
const HTLC_SCRIPT = "5120" + "ab".repeat(32);
const CLAIM_PROGRAM = new Uint8Array(20).fill(0x42);
/** A real testnet Liquid address, so the claim's payout script can be checked. */
const CLAIM_ADDRESS = bech32.encode("tex", [0, ...bech32.toWords(CLAIM_PROGRAM)]);
const CLAIM_SCRIPT = "0014" + bytesToHex(CLAIM_PROGRAM);
const FEE_SAT = 250;
const feeOutputLockup = (fee: TestOutput = { asset: LBTC, value: FEE_SAT, script: HTLC_SCRIPT }) =>
  elementsTxHex(
    [["55".repeat(32), 0]],
    [{ asset: LUSDT, value: AMOUNT, script: HTLC_SCRIPT }, fee],
  );
const feeOutputClaimHex = (
  outputs: TestOutput[] = [{ script: CLAIM_SCRIPT }, { asset: LBTC, value: FEE_SAT, script: "" }],
  spends: Array<[string, number]> = [
    [LOCK_TXID, 0],
    [LOCK_TXID, 1],
  ],
) => elementsTxHex(spends, outputs);

let claimHex = liquidSpendHex([LOCK_TXID, 0], [FEE_INPUT, 1]);
function claimTx() {
  return {
    txid: () => CLAIM_TXID,
    hex: () => claimHex,
    broadcast: vi.fn(async () => {
      const record = await getMakerV2SwapRecord("v1");
      sdk.events.push(
        record?.claimTxid === CLAIM_TXID ? "broadcast(stored)" : "broadcast(unstored)",
      );
      return CLAIM_TXID;
    }),
    free: () => undefined,
  };
}

const funder = {
  fundLiquidPset: vi.fn(async (args: { pset: string }) => {
    sdk.events.push("fund");
    return {
      pset: `${args.pset}+lbtc`,
      paymentOutputSecrets: {
        assetId: LUSDT,
        value: String(AMOUNT),
        assetBlindingFactor: "00".repeat(32),
        valueBlindingFactor: "00".repeat(32),
      },
    };
  }),
};

let withFunder = true;
function deps(): MakerV2SettleDeps {
  return {
    getMnemonic: async () => MNEMONIC,
    getLiquidAddress: async () => "tex1qclaim",
    getBitcoinAddress: async () => "tb1qclaim",
    ...(withFunder ? { getLiquidPsetFunder: async () => funder } : {}),
    getLiquidFeeBalanceSat: async () => 20_000,
  };
}

function reverse(over: Partial<MakerV2SwapRecord> = {}): MakerV2SwapRecord {
  return {
    id: "v1",
    kind: "reverse",
    pairId: "BTC/L-USDT",
    address: LOCK_ADDRESS,
    expectedAmount: AMOUNT,
    approvedMinReceive: AMOUNT - 10,
    assetId: LUSDT,
    feeAssetId: LBTC,
    refundKeyIndex: 4,
    network: "signet",
    invoice: "lntbs1",
    invoiceAmount: 100_000,
    createdAt: 1,
    preimageHash: bytesToHex(sha256(hexToBytes(sdk.preimage))),
    createResponse: {
      id: "v1",
      swapTree: { refundLeaf: { output: "02b80bb1" } },
      timeoutBlockHeight: 3_000,
    },
    status: "transaction.confirmed",
    ...over,
  } as MakerV2SwapRecord;
}

async function seed(record: MakerV2SwapRecord) {
  await chrome.storage.local.set({
    [STORAGE_KEYS.MAKER_V2_URL]: "https://maker.signet.kaleidoswap.com/v2",
    [STORAGE_KEYS.PROTOCOLS]: { liquid: { network: "testnet" } },
    [STORAGE_KEYS.MAKER_V2_SWAPS]: { [record.id]: record },
  });
}

beforeEach(() => {
  clearStorage();
  withFunder = true;
  chain.lockupHex = "02000000aa";
  claimHex = liquidSpendHex([LOCK_TXID, 0], [FEE_INPUT, 1]);
  sdk.events.length = 0;
  chain.tip = 1_001;
  chain.utxo = { asset: LUSDT, value: AMOUNT, height: 1_000 };
  chain.claim = null;
  funder.fundLiquidPset.mockClear();
  sdk.constructClaim.mockReset();
  sdk.supportsFeeOutputClaim = true;
  sdk.constructLiquidFeeOutputClaim.mockReset().mockImplementation(async () => {
    sdk.events.push("fee-output-claim");
    return claimTx();
  });
  sdk.finalizeClaim.mockReset().mockImplementation(async () => claimTx());
  sdk.prepareLiquidClaim.mockReset().mockImplementation(async () => ({
    template: () => ({
      pset: "pset",
      swapInputIndex: 0,
      paymentOutputIndex: 0,
      swapAssetId: LUSDT,
      policyAssetId: LBTC,
      amount: BigInt(AMOUNT),
      maxFee: 400n,
    }),
    finalizeClaim: sdk.finalizeClaim,
    free: () => undefined,
  }));
});

describe("Lightning → L-USDT claim from the lockup's L-BTC claim-fee output", () => {
  const withFeeOutput = (claimFeeOutput: unknown) =>
    reverse({
      createResponse: {
        id: "v1",
        swapTree: { refundLeaf: { output: "02b80bb1" } },
        timeoutBlockHeight: 3_000,
        feeAssetId: LBTC,
        claimFeeOutput,
      },
    });

  const feeOutputDeps = (): MakerV2SettleDeps => ({
    ...deps(),
    getLiquidAddress: async () => CLAIM_ADDRESS,
    getLiquidFeeBalanceSat: async () => 0,
  });
  beforeEach(() => {
    chain.lockupHex = feeOutputLockup();
    claimHex = feeOutputClaimHex();
  });

  it("claims with no L-BTC of the wallet's, spending the lockup's fee output", async () => {
    withFunder = false;
    await seed(withFeeOutput({ assetId: LBTC, amount: 250 }));
    const outcome = await claimMakerV2ReverseSwap("v1", feeOutputDeps());
    expect(outcome).toEqual({ state: "broadcast", txid: CLAIM_TXID });
    const [preimage, feeOutputSat, params] = sdk.constructLiquidFeeOutputClaim.mock.calls[0];
    expect(preimage).toBe(sdk.preimage);
    expect(feeOutputSat).toBe(250n);
    expect(params).toMatchObject({
      outputAddress: CLAIM_ADDRESS,
      cooperative: false,
      claimLockup: { chain: "liquid", hex: chain.lockupHex, txid: LOCK_TXID },
    });
    expect(sdk.prepareLiquidClaim).not.toHaveBeenCalled();
    expect(funder.fundLiquidPset).not.toHaveBeenCalled();
    expect(sdk.events).toEqual(["fee-output-claim", "broadcast(stored)"]);
  });

  it("does not broadcast a fee-output claim that spends anything but the lockup's two outputs", async () => {
    withFunder = false;
    for (const spends of [
      [[LOCK_TXID, 0]],
      [
        [LOCK_TXID, 0],
        [FEE_INPUT, 1],
      ],
      [
        [LOCK_TXID, 0],
        [LOCK_TXID, 1],
        [FEE_INPUT, 2],
      ],
    ] as Array<Array<[string, number]>>) {
      clearStorage();
      claimHex = feeOutputClaimHex(undefined, spends);
      await seed(withFeeOutput({ assetId: LBTC, amount: 250 }));
      await expect(claimMakerV2ReverseSwap("v1", feeOutputDeps())).rejects.toThrow(
        LIQUID_PSET_UNSUPPORTED,
      );
    }
    expect(sdk.constructLiquidFeeOutputClaim).toHaveBeenCalledTimes(3);
    expect(sdk.events).not.toContain("broadcast(stored)");
  });

  it("does not broadcast a fee-output claim the wallet cannot verify; the preimage stays", async () => {
    withFunder = false;
    const cases: Array<{ name: string; lockup?: string; claim?: string }> = [
      {
        name: "fee input of another asset",
        lockup: feeOutputLockup({ asset: LUSDT, value: FEE_SAT, script: HTLC_SCRIPT }),
      },
      {
        name: "fee input larger than advertised",
        lockup: feeOutputLockup({ asset: LBTC, value: 50_000, script: HTLC_SCRIPT }),
      },
      {
        name: "fee input on another script",
        lockup: feeOutputLockup({ asset: LBTC, value: FEE_SAT, script: "0014" + "cd".repeat(20) }),
      },
      {
        name: "payout to another address",
        claim: feeOutputClaimHex([
          { script: "0014" + "cd".repeat(20) },
          { asset: LBTC, value: FEE_SAT, script: "" },
        ]),
      },
      {
        name: "short explicit payout",
        claim: feeOutputClaimHex([
          { asset: LUSDT, value: AMOUNT - 1, script: CLAIM_SCRIPT },
          { asset: LBTC, value: FEE_SAT, script: "" },
        ]),
      },
      {
        name: "fee smaller than the fee input (L-BTC change elsewhere)",
        claim: feeOutputClaimHex([
          { script: CLAIM_SCRIPT },
          { asset: LBTC, value: FEE_SAT - 100, script: "" },
        ]),
      },
      {
        name: "an extra output",
        claim: feeOutputClaimHex([
          { script: CLAIM_SCRIPT },
          { asset: LBTC, value: 100, script: "0014" + "cd".repeat(20) },
          { asset: LBTC, value: FEE_SAT - 100, script: "" },
        ]),
      },
    ];
    for (const c of cases) {
      clearStorage();
      chain.lockupHex = c.lockup ?? feeOutputLockup();
      claimHex = c.claim ?? feeOutputClaimHex();
      await seed(withFeeOutput({ assetId: LBTC, amount: 250 }));
      await expect(claimMakerV2ReverseSwap("v1", feeOutputDeps()), c.name).rejects.toThrow(
        LIQUID_PSET_UNSUPPORTED,
      );
      expect((await getMakerV2SwapRecord("v1"))?.claimTxid, c.name).toBeUndefined();
    }
    expect(sdk.events).not.toContain("broadcast(stored)");
  });

  it("does not take the fee asset from the create response when the swap's own is L-BTC", async () => {
    await seed(
      reverse({
        feeAssetId: LBTC,
        createResponse: {
          id: "v1",
          swapTree: { refundLeaf: { output: "02b80bb1" } },
          timeoutBlockHeight: 3_000,
          feeAssetId: LUSDT,
          claimFeeOutput: { assetId: LUSDT, amount: 250 },
        },
      }),
    );
    await claimMakerV2ReverseSwap("v1", deps());
    expect(sdk.constructLiquidFeeOutputClaim).not.toHaveBeenCalled();
  });

  it("falls back to the wallet-funded PSET for an output not in the fee asset, or too large", async () => {
    for (const output of [
      { assetId: LUSDT, amount: 250 },
      { assetId: LBTC, amount: 5_001 },
      { assetId: LBTC, amount: 0 },
    ]) {
      clearStorage();
      chain.claim = null;
      sdk.prepareLiquidClaim.mockClear();
      await seed(withFeeOutput(output));
      await claimMakerV2ReverseSwap("v1", deps());
      expect(sdk.constructLiquidFeeOutputClaim).not.toHaveBeenCalled();
      expect(sdk.prepareLiquidClaim).toHaveBeenCalledTimes(1);
    }
  });

  it("falls back to the wallet-funded PSET when the lockup lacks the promised fee output", async () => {
    sdk.constructLiquidFeeOutputClaim
      .mockReset()
      .mockRejectedValue(new Error("The lockup has no explicit 250 sat L-BTC claim-fee output"));
    await seed(withFeeOutput({ assetId: LBTC, amount: 250 }));
    const outcome = await claimMakerV2ReverseSwap("v1", deps());
    expect(outcome).toEqual({ state: "broadcast", txid: CLAIM_TXID });
    expect(sdk.prepareLiquidClaim).toHaveBeenCalledTimes(1);
    expect(funder.fundLiquidPset).toHaveBeenCalledTimes(1);
  });

  it("falls back to the wallet-funded PSET when the SDK cannot claim from it", async () => {
    sdk.supportsFeeOutputClaim = false;
    await seed(withFeeOutput({ assetId: LBTC, amount: 250 }));
    await claimMakerV2ReverseSwap("v1", deps());
    expect(sdk.constructLiquidFeeOutputClaim).not.toHaveBeenCalled();
    expect(sdk.prepareLiquidClaim).toHaveBeenCalledTimes(1);
  });
});

describe("Lightning → L-USDT claim", () => {
  it("claims a confirmed L-USDT lockup through a wallet-funded PSET, stored before broadcast", async () => {
    await seed(reverse());
    const outcome = await claimMakerV2ReverseSwap("v1", deps());
    expect(outcome).toEqual({ state: "broadcast", txid: CLAIM_TXID });
    expect(sdk.constructClaim).not.toHaveBeenCalled();
    expect(sdk.prepareLiquidClaim.mock.calls[0][0]).toMatchObject({
      outputAddress: "tex1qclaim",
      lockupTxHex: "02000000aa",
    });
    const [funded, , preimage] = sdk.finalizeClaim.mock.calls[0];
    expect(funded.paymentOutputSecrets.value).toBe(BigInt(AMOUNT));
    expect(preimage).toBe(sdk.preimage);
    expect(sdk.events).toEqual(["fund", "broadcast(stored)"]);
    const record = await getMakerV2SwapRecord("v1");
    expect(record).toMatchObject({ claimTxid: CLAIM_TXID, lockupTxid: LOCK_TXID, lockupVout: 0 });
  });

  it("waits for the second confirmation before revealing the preimage", async () => {
    chain.tip = 1_000;
    await seed(reverse());
    expect((await claimMakerV2ReverseSwap("v1", deps())).state).toBe("not-claimable");
    expect(sdk.prepareLiquidClaim).not.toHaveBeenCalled();
  });

  it("refuses a lockup of another asset or another amount", async () => {
    chain.utxo = { asset: LBTC, value: AMOUNT, height: 1_000 };
    await seed(reverse());
    await expect(claimMakerV2ReverseSwap("v1", deps())).rejects.toThrow(
      /carries asset .*, not L-USDT/,
    );
    chain.utxo = { asset: LUSDT, value: AMOUNT - 1, height: 1_000 };
    await expect(claimMakerV2ReverseSwap("v1", deps())).rejects.toThrow(
      /not the 8232000000 units agreed/,
    );
    expect(sdk.prepareLiquidClaim).not.toHaveBeenCalled();
  });

  it("is refused without the Liquid engine's PSET funding; the preimage stays", async () => {
    withFunder = false;
    await seed(reverse());
    await expect(claimMakerV2ReverseSwap("v1", deps())).rejects.toThrow(LIQUID_PSET_UNSUPPORTED);
    expect(sdk.finalizeClaim).not.toHaveBeenCalled();
  });

  it("does not broadcast a claim that does not spend the verified lockup", async () => {
    claimHex = liquidSpendHex([FEE_INPUT, 1], [FEE_INPUT, 2]);
    await seed(reverse());
    await expect(claimMakerV2ReverseSwap("v1", deps())).rejects.toThrow(/Not broadcasting it/);
    expect(sdk.events).not.toContain("broadcast(stored)");
    expect((await getMakerV2SwapRecord("v1"))?.claimTxid).toBeUndefined();
  });

  it("finds the swap input by outpoint when the funded PSET reorders its inputs", async () => {
    claimHex = liquidSpendHex([FEE_INPUT, 1], [LOCK_TXID, 0]);
    await seed(reverse());
    expect((await claimMakerV2ReverseSwap("v1", deps())).state).toBe("broadcast");
  });

  it("hands the funder the payout address, asset, amount and lockup transaction", async () => {
    await seed(reverse());
    await claimMakerV2ReverseSwap("v1", deps());
    expect(funder.fundLiquidPset.mock.calls[0][0]).toMatchObject({
      outputAddress: expect.any(String),
      swapAssetId: LUSDT,
      swapAmount: expect.anything(),
      lockupTxHex: expect.any(String),
    });
  });
});
