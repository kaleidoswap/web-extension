import { beforeEach, describe, expect, it, vi } from "vitest";
import { p2wpkh, Transaction, NETWORK } from "@scure/btc-signer";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { createBackgroundMessageHandlers } from "@/background/messages";
import { approveWebAppOrigin } from "@/background/permission-store";
import { providerRequestErrorCode } from "@/background/provider-errors";
import {
  assessRgbPsbtInputs,
  newlySignedInputs,
  psbtInputOutpoints,
} from "@/lib/wallet/rgb-psbt-guard";
import {
  normalizeRgbUnspents,
  refreshChangedAny,
  type RgbL1DappExtensions,
  type RgbWalletUtxo,
} from "@/protocols/rgb-l1/dapp-extensions";
import { attachDappExtensions } from "@/protocols/rgb-l1/wasm-loader";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import {
  signWithWalletMessageKey,
  verifyLnMessage,
  verifyLnMessageFrom,
} from "@/lib/wallet/ln-message-sign";
import { clearStorage } from "./setup";

const ORIGIN = "https://rgb-wallet-ops.example";
const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const ASSET = "rgb:2dkSTbr-jFhznbPmo-TQafzswCN-av4gTsJjX-ttx6CNou5-M98k8Zd";
const TXID_A = "aa".repeat(32);
const TXID_B = "bb".repeat(32);
const PRIV = new Uint8Array(32).fill(7);
const SPEND = p2wpkh(secp256k1.getPublicKey(PRIV, true), NETWORK);

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

/** Two p2wpkh inputs (TXID_A:0, TXID_B:1) paying one output. */
function buildPsbt(): { unsigned: string; signAll: () => string; signOnly: (i: number) => string } {
  const make = () => {
    const tx = new Transaction();
    tx.addInput({ txid: TXID_A, index: 0, witnessUtxo: { script: SPEND.script, amount: 6000n } });
    tx.addInput({ txid: TXID_B, index: 1, witnessUtxo: { script: SPEND.script, amount: 4000n } });
    tx.addOutputAddress(SPEND.address!, 9000n, NETWORK);
    return tx;
  };
  return {
    unsigned: toBase64(make().toPSBT()),
    signAll: () => {
      const tx = make();
      tx.signIdx(PRIV, 0);
      tx.signIdx(PRIV, 1);
      return toBase64(tx.toPSBT());
    },
    signOnly: (i: number) => {
      const tx = make();
      tx.signIdx(PRIV, i);
      return toBase64(tx.toPSBT());
    },
  };
}

function utxo(outpoint: string, extra: Partial<RgbWalletUtxo> = {}): RgbWalletUtxo {
  return {
    outpoint,
    colorable: true,
    btcAmount: 1000,
    rgbAllocations: 0,
    pendingBlinded: 0,
    ...extra,
  };
}

function setup(wallet: { colored: RgbWalletUtxo[]; vanilla: string[] }, origin = ORIGIN) {
  const rgb = {
    isConnected: () => true,
    getConnectionInfo: vi.fn().mockResolvedValue({ network: "mainnet" }),
    getRgbDetailedBalance: vi.fn().mockResolvedValue({
      vanilla: { settled: 10_000, future: 12_000, spendable: 10_000 },
      colored: { settled: 3000, future: 3000, spendable: 3000 },
    }),
    refreshBalances: vi.fn().mockResolvedValue(undefined),
    listTransfers: vi.fn().mockResolvedValue([]),
    getAssetBalance: vi.fn(),
    failRgbTransfers: vi.fn().mockResolvedValue({ changed: true }),
    listRgbWalletUtxos: vi.fn().mockResolvedValue(wallet),
    refreshRgbTransfers: vi.fn().mockResolvedValue({ refreshed: true }),
    getRgbAssetMetadataRaw: vi.fn(),
    signRgbPsbt: vi.fn(),
    finalizeRgbPsbt: vi.fn().mockResolvedValue("ZmluYWxpemVk"),
  };
  const manager = {
    getActiveProtocol: () => "RGB_L1",
    getActiveAdapter: vi.fn(() => rgb),
    getSupportedProtocols: () => ["RGB_L1"],
    getAdapter: vi.fn((p: string) => {
      if (p === "RGB_L1") return rgb;
      throw new Error("Not registered");
    }),
  };
  const handlers = createBackgroundMessageHandlers({
    protocolManager: manager as unknown as ProtocolManager,
    saveActiveProtocol: vi.fn().mockResolvedValue(undefined),
    isWalletLocked: vi.fn().mockResolvedValue(false),
    getWalletMnemonic: () => MNEMONIC,
    ensureAdapterConnected: vi.fn().mockResolvedValue(undefined),
  });
  const request = (type: string, params: Record<string, unknown> = {}) => {
    const p = handlers.handleWebAppRequest({
      type,
      params,
      origin,
      domain: new URL(origin).host,
    });
    p.catch(() => {});
    return p;
  };
  return { rgb, handlers, request };
}

async function answerConfirmation(
  handlers: ReturnType<typeof createBackgroundMessageHandlers>,
  approved: boolean,
): Promise<Record<string, unknown>> {
  let pending: Record<string, unknown> | undefined;
  await vi.waitFor(async () => {
    for (const area of [chrome.storage.session, chrome.storage.local]) {
      const stored = await area.get("pendingConfirmations");
      const record = stored.pendingConfirmations as Record<string, Record<string, unknown>>;
      const entries = record ? Object.values(record) : [];
      if (entries.length) pending = entries[0];
    }
    expect(pending?.requestId).toEqual(expect.stringMatching(/^confirmation_/));
  });
  await handlers.handleConfirmationResponse({
    approved,
    requestId: pending!.requestId as string,
  });
  return pending!;
}

async function pendingConfirmationCount(): Promise<number> {
  let n = 0;
  for (const area of [chrome.storage.session, chrome.storage.local]) {
    const stored = await area.get("pendingConfirmations");
    n += Object.keys((stored.pendingConfirmations as object) ?? {}).length;
  }
  return n;
}

async function rejectionOf(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => undefined,
    (e: unknown) => e,
  );
}

beforeEach(async () => {
  Object.assign(chrome, {
    windows: {
      create: vi.fn().mockResolvedValue({ id: 1 }),
      remove: vi.fn().mockResolvedValue(undefined),
      onRemoved: { addListener: vi.fn() },
    },
    runtime: {
      ...chrome.runtime,
      getURL: vi.fn((path: string) => `chrome-extension://test-extension-id/${path}`),
    },
  });
  await clearStorage();
  await approveWebAppOrigin(ORIGIN);
});

describe("rgb PSBT guard", () => {
  const { unsigned, signAll, signOnly } = buildPsbt();

  it("reads input outpoints in display order", () => {
    expect(psbtInputOutpoints(unsigned)).toEqual([`${TXID_A}:0`, `${TXID_B}:1`]);
  });

  it.each([
    ["a settled allocation", { rgbAllocations: 1 }],
    ["a pending allocation", { rgbAllocations: 1, colorable: false }],
    ["a pending blinded receive", { pendingBlinded: 1 }],
  ])("refuses an owned input holding %s", (_label, extra) => {
    expect(
      assessRgbPsbtInputs([`${TXID_A}:0`, `${TXID_B}:1`], {
        colored: [utxo(`${TXID_B}:1`, extra)],
        vanilla: [`${TXID_A}:0`],
      }),
    ).toEqual({ kind: "unsafe", inputs: [1] });
  });

  it("accepts vanilla inputs, ignoring foreign ones", () => {
    expect(
      assessRgbPsbtInputs([`${TXID_A}:0`, "cc:2"], {
        colored: [utxo(`${TXID_B}:1`)],
        vanilla: [`${TXID_A}:0`],
      }),
    ).toEqual({ kind: "ok", owned: [0] });
  });

  it("refuses a colored input the wallet lists as empty", () => {
    expect(
      assessRgbPsbtInputs([`${TXID_A}:0`, `${TXID_B}:1`], {
        colored: [utxo(`${TXID_B}:1`)],
        vanilla: [`${TXID_A}:0`],
      }),
    ).toEqual({ kind: "unsafe", inputs: [1] });
  });

  it("reports a PSBT with no owned input", () => {
    expect(assessRgbPsbtInputs([`${TXID_A}:0`], { colored: [], vanilla: [] })).toEqual({
      kind: "no-owned-inputs",
    });
  });

  it("counts the inputs a signer added signatures to", () => {
    expect(newlySignedInputs(unsigned, signAll())).toEqual([0, 1]);
    expect(newlySignedInputs(unsigned, signOnly(1))).toEqual([1]);
    expect(newlySignedInputs(unsigned, unsigned)).toEqual([]);
  });
});

describe("rgb-lib unspent / refresh normalization", () => {
  it("counts pending allocations and blinded reservations", () => {
    expect(
      normalizeRgbUnspents([
        {
          utxo: { outpoint: "x:1", btc_amount: 1000n, colorable: true },
          rgb_allocations: [{ settled: false }],
          pending_blinded: 2,
        },
      ]),
    ).toEqual([
      { outpoint: "x:1", colorable: true, btcAmount: 1000, rgbAllocations: 1, pendingBlinded: 2 },
    ]);
  });

  it("detects a changed transfer in a RefreshResult", () => {
    expect(refreshChangedAny(new Map([[1, { updatedStatus: "Settled", failure: null }]]))).toBe(
      true,
    );
    expect(refreshChangedAny({ 1: { updated_status: null, failure: "x" } })).toBe(false);
    expect(refreshChangedAny(undefined)).toBe(false);
  });
});

describe("window.rgb getInfo", () => {
  it("lists the 0.4.0 methods an RGB-L1 wallet serves", async () => {
    const { request } = setup({ colored: [], vanilla: [] });
    const info = (await request("RGB_GET_INFO")) as { methods: string[] };
    expect(info.methods).toEqual(
      expect.arrayContaining([
        "witnessReceive",
        "getBtcBalance",
        "refresh",
        "getAssetMetadata",
        "cancelReceive",
        "signPsbt",
        "signMessage",
      ]),
    );
  });
});

describe("window.rgb signMessage", () => {
  function signedText(origin: string, message: string): string {
    return `KaleidoSwap RGB Signed Message v1\n${origin}\n${message}`;
  }

  it("signs for the requesting origin after approval and keeps its key stable", async () => {
    const { request, handlers } = setup({ colored: [], vanilla: [] });
    const pending = request("RGB_SIGN_MESSAGE", { message: "login:abc" });
    const prompt = await answerConfirmation(handlers, true);
    expect(prompt.type).toBe("RGB_SIGN_MESSAGE");
    expect(prompt.domain).toBe(ORIGIN);
    expect(prompt.params).toEqual({ message: "login:abc", origin: ORIGIN });
    const { signature, origin } = (await pending) as { signature: string; origin: string };
    expect(origin).toBe(ORIGIN);
    const pubkey = verifyLnMessage(signedText(ORIGIN, "login:abc"), signature);
    expect(() => verifyLnMessageFrom("login:abc", signature, pubkey)).toThrow();

    const again = request("RGB_SIGN_MESSAGE", { message: "other" });
    await answerConfirmation(handlers, true);
    const againSignature = ((await again) as { signature: string }).signature;
    expect(verifyLnMessage(signedText(ORIGIN, "other"), againSignature)).toBe(pubkey);
  });

  it("uses a different key for a different port and for generic wallet signing", async () => {
    const otherOrigin = `${ORIGIN}:8443`;
    await approveWebAppOrigin(otherOrigin);
    const challenge = "login:abc";

    const sign = async (origin: string) => {
      const { request, handlers } = setup({ colored: [], vanilla: [] }, origin);
      const pending = request("RGB_SIGN_MESSAGE", { message: challenge });
      await answerConfirmation(handlers, true);
      return (await pending) as { signature: string; origin: string };
    };
    const first = await sign(ORIGIN);
    const other = await sign(otherOrigin);
    expect(other.origin).toBe(otherOrigin);
    const firstText = signedText(ORIGIN, challenge);
    const firstKey = verifyLnMessage(firstText, first.signature);
    expect(verifyLnMessage(signedText(otherOrigin, challenge), other.signature)).not.toBe(firstKey);
    expect(() => verifyLnMessageFrom(firstText, other.signature, firstKey)).toThrow();

    const genericSignature = signWithWalletMessageKey(firstText, MNEMONIC);
    expect(() => verifyLnMessageFrom(firstText, genericSignature, firstKey)).toThrow();
  });

  it.each([{ message: "" }, { message: 42 }, {}, { message: "a\uD800b" }, { message: "\uDC00" }])(
    "rejects %o with INVALID_PARAMS before prompting",
    async (params) => {
      const { request } = setup({ colored: [], vanilla: [] });
      const err = await rejectionOf(request("RGB_SIGN_MESSAGE", params));
      expect(providerRequestErrorCode(err)).toBe("INVALID_PARAMS");
      expect(await pendingConfirmationCount()).toBe(0);
    },
  );

  it("accepts a valid surrogate pair", async () => {
    const { request, handlers } = setup({ colored: [], vanilla: [] });
    const pending = request("RGB_SIGN_MESSAGE", { message: "ok \uD83D\uDE00" });
    await answerConfirmation(handlers, true);
    await expect(pending).resolves.toHaveProperty("signature");
  });

  it("refuses the LNURL-auth phrase before prompting", async () => {
    const { request } = setup({ colored: [], vanilla: [] });
    const phrase =
      "DO NOT EVER SIGN THIS TEXT WITH YOUR PRIVATE KEYS! IT IS ONLY USED FOR DERIVATION OF LNURL-AUTH HASHING-KEY, DISCLOSING ITS SIGNATURE WILL COMPROMISE YOUR LNURL-AUTH IDENTITY AND MAY LEAD TO LOSS OF FUNDS!";
    const err = await rejectionOf(request("RGB_SIGN_MESSAGE", { message: phrase }));
    expect(providerRequestErrorCode(err)).toBe("INVALID_PARAMS");
    expect(await pendingConfirmationCount()).toBe(0);
  });

  it("signs nothing when the user declines", async () => {
    const { request, handlers } = setup({ colored: [], vanilla: [] });
    const pending = request("RGB_SIGN_MESSAGE", { message: "hi" });
    await answerConfirmation(handlers, false);
    await expect(pending).rejects.toThrow(/cancelled/);
  });

  it("needs the signMessage capability", async () => {
    await approveWebAppOrigin(ORIGIN, ["makeInvoice"]);
    const { request } = setup({ colored: [], vanilla: [] });
    await expect(request("RGB_SIGN_MESSAGE", { message: "hi" })).rejects.toThrow(/"signMessage"/);
  });
});

describe("window.rgb signPsbt", () => {
  const { unsigned, signAll, signOnly } = buildPsbt();

  it.each([
    ["colored settled", utxo(`${TXID_B}:1`, { rgbAllocations: 1 })],
    [
      "colored pending",
      normalizeRgbUnspents([
        {
          utxo: { outpoint: { txid: TXID_B, vout: 1 }, btcAmount: 1000n, colorable: true },
          rgbAllocations: [{ assetId: ASSET, assignment: { Fungible: 5n }, settled: false }],
          pendingBlinded: 0,
        },
      ])[0],
    ],
    ["reserved by a blinded receive", utxo(`${TXID_B}:1`, { pendingBlinded: 1 })],
  ])("rejects UNSAFE_PSBT before prompting when an input is %s", async (_label, colored) => {
    const { request, rgb } = setup({ colored: [colored], vanilla: [`${TXID_A}:0`] });
    const err = await rejectionOf(request("RGB_SIGN_PSBT", { psbt: unsigned }));
    expect(providerRequestErrorCode(err)).toBe("UNSAFE_PSBT");
    expect(await pendingConfirmationCount()).toBe(0);
    expect(rgb.signRgbPsbt).not.toHaveBeenCalled();
  });

  it("rejects INVALID_PARAMS before prompting when the wallet owns no input", async () => {
    const { request, rgb } = setup({ colored: [], vanilla: ["dd:0"] });
    const err = await rejectionOf(request("RGB_SIGN_PSBT", { psbt: unsigned }));
    expect(providerRequestErrorCode(err)).toBe("INVALID_PARAMS");
    expect(await pendingConfirmationCount()).toBe(0);
    expect(rgb.signRgbPsbt).not.toHaveBeenCalled();
  });

  it.each([{ psbt: "not base64!" }, { psbt: btoa("garbage") }, { psbt: unsigned, finalize: 1 }])(
    "rejects malformed input %o with INVALID_PARAMS",
    async (params) => {
      const { request, rgb } = setup({ colored: [], vanilla: [`${TXID_A}:0`] });
      const err = await rejectionOf(request("RGB_SIGN_PSBT", params));
      expect(providerRequestErrorCode(err)).toBe("INVALID_PARAMS");
      expect(rgb.signRgbPsbt).not.toHaveBeenCalled();
    },
  );

  it("signs vanilla inputs after the prompt, passing the original PSBT", async () => {
    const { request, rgb, handlers } = setup({
      colored: [],
      vanilla: [`${TXID_A}:0`, `${TXID_B}:1`],
    });
    const signed = signAll();
    rgb.signRgbPsbt.mockResolvedValueOnce(signed);
    const pending = request("RGB_SIGN_PSBT", { psbt: unsigned });
    const prompt = await answerConfirmation(handlers, true);
    expect(prompt.type).toBe("RGB_SIGN_PSBT");
    expect(prompt.params).toMatchObject({
      inputCount: 2,
      signInputs: 2,
      totalOutSats: 9000,
      feeSats: 1000,
      outputs: [{ address: SPEND.address, amountSats: 9000 }],
    });
    await expect(pending).resolves.toEqual({ psbt: signed, signedInputs: 2 });
    expect(rgb.signRgbPsbt).toHaveBeenCalledWith(unsigned);
    expect(rgb.finalizeRgbPsbt).not.toHaveBeenCalled();
  });

  it("marks the wallet's own outputs in the prompt when the wallet can inspect the PSBT", async () => {
    const { request, rgb, handlers } = setup({
      colored: [],
      vanilla: [`${TXID_A}:0`, `${TXID_B}:1`],
    });
    (rgb as Record<string, unknown>).inspectRgbPsbt = vi.fn(async () => ({
      outputs: [{ isMine: true }],
    }));
    rgb.signRgbPsbt.mockResolvedValueOnce(signAll());
    const pending = request("RGB_SIGN_PSBT", { psbt: unsigned });
    const prompt = await answerConfirmation(handlers, true);
    expect(prompt.params).toMatchObject({ outputs: [{ address: SPEND.address, isMine: true }] });
    await pending;
  });

  it("leaves outputs unmarked when the inspection fails or does not match", async () => {
    const { request, rgb, handlers } = setup({
      colored: [],
      vanilla: [`${TXID_A}:0`, `${TXID_B}:1`],
    });
    (rgb as Record<string, unknown>).inspectRgbPsbt = vi.fn(async () => {
      throw new Error("no wallet");
    });
    rgb.signRgbPsbt.mockResolvedValueOnce(signAll());
    const pending = request("RGB_SIGN_PSBT", { psbt: unsigned });
    const prompt = await answerConfirmation(handlers, true);
    const outputs = (prompt.params as { outputs: Array<Record<string, unknown>> }).outputs;
    expect(outputs[0]).not.toHaveProperty("isMine");
    await pending;
  });

  it("finalizes when asked", async () => {
    const { request, rgb, handlers } = setup({ colored: [], vanilla: [`${TXID_A}:0`] });
    rgb.signRgbPsbt.mockResolvedValueOnce(signOnly(0));
    const pending = request("RGB_SIGN_PSBT", { psbt: unsigned, finalize: true });
    await answerConfirmation(handlers, true);
    await expect(pending).resolves.toEqual({ psbt: "ZmluYWxpemVk", signedInputs: 1 });
  });

  it("discards a signature on an input that was not reviewed", async () => {
    const { request, rgb, handlers } = setup({ colored: [], vanilla: [`${TXID_A}:0`] });
    rgb.signRgbPsbt.mockResolvedValueOnce(signAll());
    const pending = request("RGB_SIGN_PSBT", { psbt: unsigned });
    await answerConfirmation(handlers, true);
    expect(providerRequestErrorCode(await rejectionOf(pending))).toBe("UNSAFE_PSBT");
  });

  it("signs nothing when the user declines", async () => {
    const { request, rgb, handlers } = setup({ colored: [], vanilla: [`${TXID_A}:0`] });
    const pending = request("RGB_SIGN_PSBT", { psbt: unsigned });
    await answerConfirmation(handlers, false);
    await expect(pending).rejects.toThrow(/cancelled/);
    expect(rgb.signRgbPsbt).not.toHaveBeenCalled();
  });

  it("needs the signPsbt capability", async () => {
    await approveWebAppOrigin(ORIGIN, ["makeInvoice"]);
    const { request, rgb } = setup({ colored: [], vanilla: [`${TXID_A}:0`] });
    await expect(request("RGB_SIGN_PSBT", { psbt: unsigned })).rejects.toThrow(/"signPsbt"/);
    expect(rgb.listRgbWalletUtxos).not.toHaveBeenCalled();
  });
});

describe("window.rgb signPsbt against rgb-lib's own unspents", () => {
  it("refuses a PSBT that spends an outpoint holding RGB assets", async () => {
    const adapter = {
      online: {},
      account: {
        listUnspents: async () => [
          {
            utxo: { outpoint: { txid: TXID_B, vout: 1 }, btcAmount: 1000n, colorable: true },
            rgbAllocations: [{ assetId: ASSET, assignment: { Fungible: 70n }, settled: true }],
            pendingBlinded: 0,
          },
        ],
        listUnspentsVanilla: async () => [
          { outpoint: { txid: TXID_A, vout: 0 }, btcAmount: 6000n },
        ],
      },
    };
    attachDappExtensions(adapter);
    const wallet = await (adapter as unknown as RgbL1DappExtensions).listRgbWalletUtxos();
    const { request, rgb } = setup(wallet);
    const err = await rejectionOf(request("RGB_SIGN_PSBT", { psbt: buildPsbt().unsigned }));
    expect(providerRequestErrorCode(err)).toBe("UNSAFE_PSBT");
    expect(await pendingConfirmationCount()).toBe(0);
    expect(rgb.signRgbPsbt).not.toHaveBeenCalled();
  });
});

describe("window.rgb listTransfers / getAssetBalance", () => {
  const receive = {
    idx: 3,
    kind: "ReceiveWitness",
    status: "WaitingConfirmations",
    assignments: [{ Fungible: 70n }],
    requestedAssignment: { Fungible: 70n },
  };

  it("returns rgb-lib transfers in a form runtime messaging can carry", async () => {
    const { request, rgb } = setup({ colored: [], vanilla: [] });
    rgb.listTransfers.mockResolvedValueOnce([receive]);
    const transfers = (await request("RGB_LIST_TRANSFERS", { assetId: ASSET })) as unknown[];
    expect(() => structuredClone(transfers)).not.toThrow();
    expect(transfers).toEqual([
      { ...receive, assignments: [{ Fungible: 70 }], requestedAssignment: { Fungible: 70 } },
    ]);
  });

  it("does not count a receive still confirming as spendable", async () => {
    const { request, rgb } = setup({ colored: [], vanilla: [] });
    rgb.getAssetBalance.mockResolvedValueOnce({
      settled: 1,
      future: 71,
      spendable: 71,
      available: 71,
    });
    rgb.listTransfers.mockResolvedValueOnce([receive]);
    await expect(request("RGB_GET_ASSET_BALANCE", { assetId: ASSET })).resolves.toMatchObject({
      asset_id: ASSET,
      balance: 1,
      pending: 70,
    });
  });

  it("still answers when the transfer list is unavailable", async () => {
    const { request, rgb } = setup({ colored: [], vanilla: [] });
    rgb.getAssetBalance.mockResolvedValueOnce({ settled: 5, future: 5, spendable: 5n });
    rgb.listTransfers.mockRejectedValueOnce(new Error("offline"));
    const result = await request("RGB_GET_ASSET_BALANCE", { assetId: ASSET });
    expect(result).toMatchObject({ balance: 5, pending: 0 });
    expect(() => structuredClone(result)).not.toThrow();
  });

  const EMPTY = { settled: 0, future: 0, spendable: 0, available: 0, total: 0 };

  it("rejects an unknown asset the adapter reports as an empty balance", async () => {
    const { request, rgb } = setup({ colored: [], vanilla: [] });
    rgb.getAssetBalance.mockResolvedValueOnce(EMPTY);
    // The wasm binding throws plain strings.
    rgb.getRgbAssetMetadataRaw.mockRejectedValueOnce(`Asset with id ${ASSET} not found`);
    const err = await rejectionOf(request("RGB_GET_ASSET_BALANCE", { assetId: ASSET }));
    expect(providerRequestErrorCode(err)).toBe("ASSET_NOT_FOUND");
  });

  it.each([
    `Asset with id ${ASSET} not found`,
    "Failed to get asset balance: Unknown RGB contract ID",
  ])("codes an adapter rejection as ASSET_NOT_FOUND: %s", async (message) => {
    const { request, rgb } = setup({ colored: [], vanilla: [] });
    rgb.getAssetBalance.mockRejectedValueOnce(new Error(message));
    const err = await rejectionOf(request("RGB_GET_ASSET_BALANCE", { assetId: ASSET }));
    expect(providerRequestErrorCode(err)).toBe("ASSET_NOT_FOUND");
  });

  it("does not code an unrelated failure as ASSET_NOT_FOUND", async () => {
    const { request, rgb } = setup({ colored: [], vanilla: [] });
    rgb.getAssetBalance.mockRejectedValueOnce(new Error("node offline"));
    const err = await rejectionOf(request("RGB_GET_ASSET_BALANCE", { assetId: ASSET }));
    expect(providerRequestErrorCode(err)).toBeUndefined();
  });

  it("answers 0 for a known asset with nothing held", async () => {
    const { request, rgb } = setup({ colored: [], vanilla: [] });
    rgb.getAssetBalance.mockResolvedValueOnce(EMPTY);
    rgb.getRgbAssetMetadataRaw.mockResolvedValueOnce({ name: "Known" });
    await expect(request("RGB_GET_ASSET_BALANCE", { assetId: ASSET })).resolves.toMatchObject({
      balance: 0,
      pending: 0,
    });
  });

  it("keeps the balance when the metadata lookup fails for another reason", async () => {
    const { request, rgb } = setup({ colored: [], vanilla: [] });
    rgb.getAssetBalance.mockResolvedValueOnce(EMPTY);
    rgb.getRgbAssetMetadataRaw.mockRejectedValueOnce(new Error("busy"));
    await expect(request("RGB_GET_ASSET_BALANCE", { assetId: ASSET })).resolves.toMatchObject({
      balance: 0,
    });
  });

  it("skips the metadata lookup for a held asset and for BTC", async () => {
    const { request, rgb } = setup({ colored: [], vanilla: [] });
    rgb.getAssetBalance.mockResolvedValueOnce({ ...EMPTY, settled: 5, spendable: 5 });
    await request("RGB_GET_ASSET_BALANCE", { assetId: ASSET });
    rgb.getAssetBalance.mockResolvedValueOnce(EMPTY);
    await request("RGB_GET_ASSET_BALANCE", { assetId: "BTC" });
    expect(rgb.getRgbAssetMetadataRaw).not.toHaveBeenCalled();
  });
});

describe("window.rgb getBtcBalance / refresh / getAssetMetadata", () => {
  it("reports balances and counts only free colorable UTXOs, without outpoints", async () => {
    const { request } = setup({
      colored: [
        utxo("a:0"),
        utxo("b:0", { rgbAllocations: 1 }),
        utxo("c:0", { pendingBlinded: 1 }),
        utxo("d:0", { colorable: false }),
        utxo("e:0"),
      ],
      vanilla: ["v:0"],
    });
    const result = await request("RGB_GET_BTC_BALANCE");
    expect(result).toEqual({
      vanilla: { settled: 10_000, future: 12_000, spendable: 10_000 },
      colored: { settled: 3000, future: 3000, spendable: 3000 },
      freeColorableUtxos: 2,
    });
    expect(await pendingConfirmationCount()).toBe(0);
  });

  it("refreshes without prompting", async () => {
    const { request, rgb } = setup({ colored: [], vanilla: [] });
    await expect(request("RGB_REFRESH", { assetId: ASSET })).resolves.toEqual({ refreshed: true });
    expect(rgb.refreshRgbTransfers).toHaveBeenCalledWith(ASSET);
    expect(await pendingConfirmationCount()).toBe(0);
  });

  it("maps rgb-lib metadata", async () => {
    const { request, rgb } = setup({ colored: [], vanilla: [] });
    rgb.getRgbAssetMetadataRaw.mockResolvedValueOnce({
      assetSchema: "Nia",
      ticker: "GAME1",
      name: "Game",
      details: null,
      precision: 0,
      issuedSupply: 1000,
      timestamp: 1_700_000_000,
      media: null,
    });
    await expect(request("RGB_GET_ASSET_METADATA", { assetId: ASSET })).resolves.toEqual({
      assetId: ASSET,
      schema: "nia",
      ticker: "GAME1",
      name: "Game",
      details: null,
      precision: 0,
      issuedSupply: "1000",
      timestamp: 1_700_000_000,
      media: null,
    });
  });

  it("keeps a supply above the safe integer range exact", async () => {
    const { request, rgb } = setup({ colored: [], vanilla: [] });
    rgb.getRgbAssetMetadataRaw.mockResolvedValueOnce({
      assetSchema: "Nia",
      name: "Max",
      precision: 0,
      issuedSupply: "18446744073709551615",
      timestamp: 1_700_000_000,
    });
    await expect(request("RGB_GET_ASSET_METADATA", { assetId: ASSET })).resolves.toMatchObject({
      issuedSupply: "18446744073709551615",
    });
  });

  it("rejects when the refresh reports a transfer failure", async () => {
    const { request, rgb } = setup({ colored: [], vanilla: [] });
    rgb.refreshRgbTransfers.mockResolvedValueOnce({
      refreshed: true,
      failures: ["transfer 4: invalid consignment"],
    });
    const err = await rejectionOf(request("RGB_REFRESH", { assetId: ASSET }));
    expect(String((err as Error).message)).toMatch(/invalid consignment/);
    expect(await pendingConfirmationCount()).toBe(0);
  });

  it("rejects unlisted wallet calls with METHOD_NOT_SUPPORTED", async () => {
    const { request, rgb } = setup({ colored: [], vanilla: [] });
    Object.assign(rgb, {
      getRgbAssetMetadataRaw: undefined,
      getRgbDetailedBalance: undefined,
      signRgbPsbt: undefined,
    });
    for (const [type, params] of [
      ["RGB_GET_ASSET_METADATA", { assetId: ASSET }],
      ["RGB_GET_BTC_BALANCE", {}],
    ] as const) {
      expect(providerRequestErrorCode(await rejectionOf(request(type, params)))).toBe(
        "METHOD_NOT_SUPPORTED",
      );
    }
  });

  it("rejects an unknown asset with ASSET_NOT_FOUND", async () => {
    const { request, rgb } = setup({ colored: [], vanilla: [] });
    rgb.getRgbAssetMetadataRaw.mockRejectedValueOnce(new Error(`Asset with id ${ASSET} not found`));
    const err = await rejectionOf(request("RGB_GET_ASSET_METADATA", { assetId: ASSET }));
    expect(providerRequestErrorCode(err)).toBe("ASSET_NOT_FOUND");
  });
});

describe("window.rgb cancelReceive", () => {
  const pendingReceive = {
    idx: 4,
    batch_transfer_idx: 9,
    status: "WaitingCounterparty",
    kind: "ReceiveBlind",
    recipient_id: "utxob:abc",
  };

  it("fails the batch transfer after the prompt", async () => {
    const { request, rgb, handlers } = setup({ colored: [], vanilla: [] });
    rgb.listTransfers.mockResolvedValueOnce([pendingReceive]);
    const pending = request("RGB_CANCEL_RECEIVE", { recipientId: "utxob:abc" });
    const prompt = await answerConfirmation(handlers, true);
    expect(prompt.type).toBe("RGB_CANCEL_RECEIVE");
    expect(prompt.params).toMatchObject({ recipientId: "utxob:abc", witness: false });
    await expect(pending).resolves.toEqual({ cancelled: true });
    expect(rgb.failRgbTransfers).toHaveBeenCalledWith({ batchTransferIdx: 9, noAssetOnly: false });
  });

  it.each([
    ["an unknown recipient id", []],
    ["a receive past WaitingCounterparty", [{ ...pendingReceive, status: "WaitingConfirmations" }]],
    ["a paid receive held for its history", [{ ...pendingReceive, status: "WaitingSafeHeight" }]],
    ["a send", [{ ...pendingReceive, kind: "Send" }]],
  ])("returns cancelled:false for %s without prompting", async (_label, transfers) => {
    const { request, rgb } = setup({ colored: [], vanilla: [] });
    rgb.listTransfers.mockResolvedValueOnce(transfers);
    await expect(request("RGB_CANCEL_RECEIVE", { recipientId: "utxob:abc" })).resolves.toEqual({
      cancelled: false,
    });
    expect(rgb.failRgbTransfers).not.toHaveBeenCalled();
    expect(await pendingConfirmationCount()).toBe(0);
  });

  it.each(["", "has space", 42])(
    "rejects recipient id %o with INVALID_PARAMS",
    async (recipientId) => {
      const { request } = setup({ colored: [], vanilla: [] });
      const err = await rejectionOf(request("RGB_CANCEL_RECEIVE", { recipientId }));
      expect(providerRequestErrorCode(err)).toBe("INVALID_PARAMS");
    },
  );
});

describe("window.rgb isEnabled", () => {
  it("answers for an approved origin without a prompt", async () => {
    const { request } = setup({ colored: [], vanilla: [] });
    await expect(request("RGB_IS_ENABLED")).resolves.toEqual({ enabled: true });
    expect(await pendingConfirmationCount()).toBe(0);
  });

  it("is false for an origin that never connected, without a prompt", async () => {
    const { request } = setup({ colored: [], vanilla: [] }, "https://stranger.example");
    await expect(request("RGB_IS_ENABLED")).resolves.toEqual({ enabled: false });
    expect(await pendingConfirmationCount()).toBe(0);
  });
});

describe("window.rgb getReceivedMint", () => {
  const INVOICE = "rgb:~/~/~/bc:wvout:mine?expiry=9999999999";
  const FINGERPRINT = "fp-test";
  const RECEIPT = {
    invoice: INVOICE,
    recipientId: "wvout:mine",
    assetId: ASSET,
    network: "mainnet",
    opid: "aa".repeat(32),
    lockId: "cd".repeat(32),
    amount: "100",
    beforeBlock: "1500",
    evmChainId: "31337",
    bridgeContract: "0x" + "b1".repeat(20),
  };

  async function seedRequest(origin?: string) {
    await chrome.storage.local.set({
      master_mnemonic_fingerprint: FINGERPRINT,
      [`rgb:receive-requests:v1:${FINGERPRINT}:mainnet`]: {
        lastSyncedAt: null,
        requests: [
          {
            recipientId: "wvout:mine",
            invoice: INVOICE,
            assetId: null,
            amount: null,
            witness: true,
            createdAt: 1,
            expiresAt: null,
            minConfirmations: 3,
            status: "waiting",
            archived: false,
            ...(origin ? { origin } : {}),
          },
        ],
      },
    });
  }

  function mintSetup(receipt: unknown = RECEIPT, origin = ORIGIN) {
    const ctx = setup({ colored: [], vanilla: [] }, origin);
    const getReceivedMintForInvoice = vi.fn().mockImplementation(async () => {
      if (receipt instanceof Error) throw receipt;
      return receipt;
    });
    Object.assign(ctx.rgb, { protocolName: "RGB_L1", getReceivedMintForInvoice });
    return { ...ctx, getReceivedMintForInvoice };
  }

  it("is advertised only when the engine can check a mint against its invoice", async () => {
    const plain = setup({ colored: [], vanilla: [] });
    expect(((await plain.request("RGB_GET_INFO")) as { methods: string[] }).methods).not.toContain(
      "getReceivedMint",
    );
    const { request } = mintSetup();
    const methods = ((await request("RGB_GET_INFO")) as { methods: string[] }).methods;
    expect(methods).toContain("getReceivedMint");
    expect(methods).toContain("isEnabled");
  });

  it("returns the receipt for an invoice issued to this site, without a prompt", async () => {
    await seedRequest(ORIGIN);
    const { request, getReceivedMintForInvoice } = mintSetup();
    await expect(request("RGB_GET_RECEIVED_MINT", { invoice: INVOICE })).resolves.toEqual(RECEIPT);
    expect(getReceivedMintForInvoice).toHaveBeenCalledWith(INVOICE);
    expect(await pendingConfirmationCount()).toBe(0);
  });

  it("is null while the mint is pending", async () => {
    await seedRequest(ORIGIN);
    const { request } = mintSetup(null);
    await expect(request("RGB_GET_RECEIVED_MINT", { invoice: INVOICE })).resolves.toBeNull();
  });

  it("rejects an invoice issued to another site or in the wallet itself", async () => {
    for (const owner of ["https://other.example", undefined]) {
      await seedRequest(owner);
      const { request, getReceivedMintForInvoice } = mintSetup();
      const err = await rejectionOf(request("RGB_GET_RECEIVED_MINT", { invoice: INVOICE }));
      expect(providerRequestErrorCode(err)).toBe("INVALID_PARAMS");
      expect(getReceivedMintForInvoice).not.toHaveBeenCalled();
    }
  });

  it("rejects extra arguments and non-invoices before any lookup", async () => {
    await seedRequest(ORIGIN);
    const { request, getReceivedMintForInvoice } = mintSetup();
    for (const params of [
      { invoice: INVOICE, recipientId: "wvout:mine" },
      { invoice: "wvout:mine" },
      {},
    ]) {
      await expect(request("RGB_GET_RECEIVED_MINT", params)).rejects.toThrow();
    }
    expect(getReceivedMintForInvoice).not.toHaveBeenCalled();
  });

  it("maps engine rejections and refuses a malformed receipt", async () => {
    await seedRequest(ORIGIN);
    const invalid = Object.assign(new Error("The invoice has expired"), {
      code: "INVALID_REQUEST",
    });
    const err = await rejectionOf(
      mintSetup(invalid).request("RGB_GET_RECEIVED_MINT", { invoice: INVOICE }),
    );
    expect(providerRequestErrorCode(err)).toBe("INVALID_PARAMS");
    const bad = mintSetup({ ...RECEIPT, lockId: "nothex" });
    await expect(bad.request("RGB_GET_RECEIVED_MINT", { invoice: INVOICE })).rejects.toThrow(
      /incomplete mint receipt/,
    );
  });

  it("is METHOD_NOT_SUPPORTED without the engine capability", async () => {
    await seedRequest(ORIGIN);
    const { request } = setup({ colored: [], vanilla: [] });
    const err = await rejectionOf(request("RGB_GET_RECEIVED_MINT", { invoice: INVOICE }));
    expect(providerRequestErrorCode(err)).toBe("METHOD_NOT_SUPPORTED");
  });
});

describe("window.rgb burnAsset / getConsignment", () => {
  const FINGERPRINT = "fp-burn";
  const BURN_TXID = "ef".repeat(32);
  const DEST = {
    version: 1,
    chainId: "eip155:137",
    address: "0x1111111111111111111111111111111111111111",
    dstEid: 30109,
  };
  // SPEC §4.1 example for this destination.
  const REASON = "7234950dd3dc71ccd10bc2b721230f7393ef7782176c1b296669cfda97850a6b";
  const PROOF = new Uint8Array([1, 2, 3, 4]);

  function burnSetup(origin = ORIGIN, network = "signet", schema = "Bfa") {
    const ctx = setup({ colored: [], vanilla: [] }, origin);
    const previewBurnRgbAsset = vi.fn().mockResolvedValue({ feeSat: 420 });
    const burnRgbAsset = vi.fn().mockResolvedValue({ txid: BURN_TXID, batchTransferIdx: 9 });
    const getRgbBurnConsignment = vi.fn().mockResolvedValue(PROOF);
    ctx.rgb.getConnectionInfo.mockResolvedValue({ network });
    ctx.rgb.getRgbAssetMetadataRaw.mockResolvedValue({
      assetSchema: schema,
      ticker: "USDT",
      precision: 6,
    });
    Object.assign(ctx.rgb, {
      protocolName: "RGB_L1",
      previewBurnRgbAsset,
      burnRgbAsset,
      getRgbBurnConsignment,
    });
    return { ...ctx, previewBurnRgbAsset, burnRgbAsset, getRgbBurnConsignment };
  }
  const burnArgs = (extra: Record<string, unknown> = {}) => ({
    network: "signet",
    assetId: ASSET,
    amount: "1500000",
    burnDestination: DEST,
    feeRate: 2.5,
    ...extra,
  });

  beforeEach(async () => {
    await chrome.storage.local.set({ master_mnemonic_fingerprint: FINGERPRINT });
  });

  it("lists both methods only where the bridge has routes", async () => {
    const info = (await burnSetup().request("RGB_GET_INFO")) as {
      methods: string[];
      burnRecipientNamespaces?: string[];
    };
    expect(info.methods).toEqual(expect.arrayContaining(["burnAsset", "getConsignment"]));
    expect(info.burnRecipientNamespaces).toEqual(["eip155", "tron"]);
    const mainnet = (await burnSetup(ORIGIN, "mainnet").request("RGB_GET_INFO")) as {
      methods: string[];
    };
    expect(mainnet.methods).not.toContain("burnAsset");
    const plain = (await setup({ colored: [], vanilla: [] }).request("RGB_GET_INFO")) as {
      methods: string[];
    };
    expect(plain.methods).not.toContain("getConsignment");
  });

  it("burns after the prompt, committing the destination as the burn reason", async () => {
    const { request, handlers, burnRgbAsset, previewBurnRgbAsset } = burnSetup();
    const pending = request("RGB_BURN_ASSET", burnArgs());
    const prompt = await answerConfirmation(handlers, true);
    expect(prompt.type).toBe("RGB_BURN_ASSET");
    expect(prompt.params).toMatchObject({
      amountDisplay: "1.5",
      ticker: "USDT",
      chainName: "Polygon PoS",
      address: DEST.address,
      dstEid: 30109,
      feeSats: 420,
      feeRate: 3,
      minConfirmations: 3,
    });
    await expect(pending).resolves.toEqual({
      transferId: 9,
      txid: BURN_TXID,
      assetId: ASSET,
      amount: "1500000",
      burnDestination: DEST,
      status: "WaitingConfirmations",
      minConfirmations: 3,
    });
    const expected = {
      assetId: ASSET,
      amount: "1500000",
      burnReason: REASON,
      feeRate: 3,
      minConfirmations: 3,
    };
    expect(previewBurnRgbAsset).toHaveBeenCalledWith(expected);
    expect(burnRgbAsset).toHaveBeenCalledWith(expected);
  });

  it("burns nothing when the user declines", async () => {
    const { request, handlers, burnRgbAsset } = burnSetup();
    const pending = request("RGB_BURN_ASSET", burnArgs());
    await answerConfirmation(handlers, false);
    await expect(pending).rejects.toThrow(/cancelled/);
    expect(burnRgbAsset).not.toHaveBeenCalled();
  });

  it.each([
    ["another network", burnArgs({ network: "mainnet" })],
    ["an unconfigured route", burnArgs({ burnDestination: { ...DEST, dstEid: 30110 } })],
    ["a legacy recipient field", burnArgs({ burnDestination: { ...DEST, recipient: "0x11" } })],
    ["an extra argument", burnArgs({ burnRecipient: DEST.address })],
    ["a numeric amount", burnArgs({ amount: 1500000 })],
    ["a zero amount", burnArgs({ amount: "0" })],
  ])("rejects %s with INVALID_PARAMS before prompting", async (_name, args) => {
    const { request, previewBurnRgbAsset } = burnSetup();
    const err = await rejectionOf(request("RGB_BURN_ASSET", args));
    expect(providerRequestErrorCode(err)).toBe("INVALID_PARAMS");
    expect(previewBurnRgbAsset).not.toHaveBeenCalled();
    expect(await pendingConfirmationCount()).toBe(0);
  });

  it("rejects a non-BFA asset and a wallet on a network without routes", async () => {
    for (const schema of ["Nia", ""]) {
      const nia = burnSetup(ORIGIN, "signet", schema);
      expect(
        providerRequestErrorCode(await rejectionOf(nia.request("RGB_BURN_ASSET", burnArgs()))),
      ).toBe("INVALID_PARAMS");
      expect(nia.previewBurnRgbAsset).not.toHaveBeenCalled();
    }
    const noMetadata = burnSetup();
    Object.assign(noMetadata.rgb, { getRgbAssetMetadataRaw: undefined });
    expect(
      providerRequestErrorCode(await rejectionOf(noMetadata.request("RGB_BURN_ASSET", burnArgs()))),
    ).toBe("METHOD_NOT_SUPPORTED");
    expect(noMetadata.burnRgbAsset).not.toHaveBeenCalled();
    const mainnet = burnSetup(ORIGIN, "mainnet");
    const err = await rejectionOf(
      mainnet.request("RGB_BURN_ASSET", burnArgs({ network: "mainnet" })),
    );
    expect(providerRequestErrorCode(err)).toBe("INVALID_PARAMS");
  });

  it("shares the proof with the site that burned, without a second prompt", async () => {
    const { request, handlers } = burnSetup();
    const pending = request("RGB_BURN_ASSET", burnArgs());
    await answerConfirmation(handlers, true);
    await pending;
    await expect(
      request("RGB_GET_CONSIGNMENT", { assetId: ASSET, txid: BURN_TXID }),
    ).resolves.toEqual({
      assetId: ASSET,
      txid: BURN_TXID,
      encoding: "base64",
      data: "AQIDBA==",
      byteLength: 4,
      digest: {
        algorithm: "keccak256",
        value: "0xa6885b3731702da62e8e4a8f584ac46a7f6822f4e2ba50fba902f67b1588d23b",
      },
    });
    expect(await pendingConfirmationCount()).toBe(0);
  });

  it("asks before sharing a proof with another site, then remembers", async () => {
    const other = "https://bridge.example";
    await approveWebAppOrigin(other);
    const { request, handlers } = burnSetup(other);
    const first = request("RGB_GET_CONSIGNMENT", { assetId: ASSET, txid: BURN_TXID });
    const prompt = await answerConfirmation(handlers, true);
    expect(prompt.type).toBe("RGB_SHARE_BURN_PROOF");
    await expect(first).resolves.toMatchObject({ byteLength: 4 });
    // No saved burn record here (made outside window.rgb), so consent is asked each time.
    const again = request("RGB_GET_CONSIGNMENT", { assetId: ASSET, txid: BURN_TXID });
    await answerConfirmation(handlers, false);
    await expect(again).rejects.toThrow(/cancelled/);
  });

  it("remembers consent for a saved burn's proof per site", async () => {
    const burner = burnSetup();
    const burned = burner.request("RGB_BURN_ASSET", burnArgs());
    await answerConfirmation(burner.handlers, true);
    await burned;
    const other = "https://bridge.example";
    await approveWebAppOrigin(other);
    const { request, handlers } = burnSetup(other);
    const first = request("RGB_GET_CONSIGNMENT", { assetId: ASSET, txid: BURN_TXID });
    const prompt = await answerConfirmation(handlers, true);
    expect(prompt.params).toMatchObject({ chainName: "Polygon PoS", address: DEST.address });
    await first;
    await expect(
      request("RGB_GET_CONSIGNMENT", { assetId: ASSET, txid: BURN_TXID }),
    ).resolves.toMatchObject({
      byteLength: 4,
    });
    expect(await pendingConfirmationCount()).toBe(0);
  });

  it("rejects a transaction with no burn of that asset", async () => {
    const { request, getRgbBurnConsignment } = burnSetup();
    getRgbBurnConsignment.mockResolvedValueOnce(null);
    const err = await rejectionOf(
      request("RGB_GET_CONSIGNMENT", { assetId: ASSET, txid: BURN_TXID }),
    );
    expect(providerRequestErrorCode(err)).toBe("INVALID_PARAMS");
  });

  it("rejects an asset the wallet does not know with the same code", async () => {
    const { request, getRgbBurnConsignment } = burnSetup();
    getRgbBurnConsignment.mockRejectedValueOnce(new Error(`Asset with id ${ASSET} not found`));
    const err = await rejectionOf(
      request("RGB_GET_CONSIGNMENT", { assetId: ASSET, txid: BURN_TXID }),
    );
    expect(providerRequestErrorCode(err)).toBe("INVALID_PARAMS");
  });

  it("does not hide other failures behind that code", async () => {
    const { request, getRgbBurnConsignment } = burnSetup();
    getRgbBurnConsignment.mockRejectedValueOnce(new Error("storage unavailable"));
    const err = await rejectionOf(
      request("RGB_GET_CONSIGNMENT", { assetId: ASSET, txid: BURN_TXID }),
    );
    expect(providerRequestErrorCode(err)).not.toBe("INVALID_PARAMS");
  });
});
