import { beforeEach, describe, expect, it, vi } from "vitest";
import { HDKey } from "@scure/bip32";
import { mnemonicToSeedSync } from "@scure/bip39";
import { OutScript, SigHash, Transaction, p2wpkh } from "@scure/btc-signer";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  decodeRawTxMeta,
  isAllowedBitcoinPsbtPath,
  reviewPsbtInputs,
  signPsbt,
} from "@/lib/wallet/psbt-signer";
import { findNonStandardRgbPsbtSighashes } from "@/lib/wallet/rgb-psbt-guard";
import { isExtensionInternalSender } from "@/background/sender-guards";
import {
  cancelAllPendingConfirmations,
  showUserConfirmationDetailed,
} from "@/background/confirmations";

const TEST_MNEMONIC = "test test test test test test test test test test test junk";
const H = 0x80000000;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function buildPsbtForPath(pathArr: number[], sighashType?: number): string {
  const root = HDKey.fromMasterSeed(mnemonicToSeedSync(TEST_MNEMONIC));
  const pathStr = "m/" + pathArr.map((n) => (n >= H ? `${n - H}'` : String(n))).join("/");
  const child = root.derive(pathStr);
  if (!child.publicKey) throw new Error("Failed to derive child pubkey");
  const spend = p2wpkh(child.publicKey);
  const tx = new Transaction();
  tx.addInput({
    txid: new Uint8Array(32).fill(7),
    index: 0,
    witnessUtxo: { script: spend.script, amount: 50_000n },
    bip32Derivation: [[child.publicKey, { fingerprint: 0, path: pathArr }]],
    ...(sighashType !== undefined ? { sighashType } : {}),
  });
  tx.addOutput({ script: spend.script, amount: 49_000n });
  return bytesToHex(tx.toPSBT());
}

describe("isAllowedBitcoinPsbtPath & PSBT key-domain isolation", () => {
  it("allows standard Bitcoin BIP-44/49/84/86 mainnet and testnet paths", () => {
    expect(isAllowedBitcoinPsbtPath([H + 84, H + 0, H + 0, 0, 0])).toBe(true);
    expect(isAllowedBitcoinPsbtPath([H + 86, H + 1, H + 0, 1, 42])).toBe(true);
    expect(isAllowedBitcoinPsbtPath([H + 49, H + 0, H + 2, 0, 5])).toBe(true);
    expect(isAllowedBitcoinPsbtPath([H + 44, H + 1, H + 0, 0, 0])).toBe(true);
  });

  it("rejects Nostr, VSS, LNURL-auth, RGB colored, and malformed paths", () => {
    expect(isAllowedBitcoinPsbtPath([H + 44, H + 1237, H + 0, 0, 0])).toBe(false); // Nostr NIP-06
    expect(isAllowedBitcoinPsbtPath([H + 44, H + 1237, H + 1, 0, 0])).toBe(false); // VSS backup
    expect(isAllowedBitcoinPsbtPath([H + 138, 0])).toBe(false); // LNURL-auth hashing
    expect(isAllowedBitcoinPsbtPath([H + 138, 1])).toBe(false); // WebLN message key
    expect(isAllowedBitcoinPsbtPath([H + 86, H + 827166, H + 0, 0, 0])).toBe(false); // RGB colored
    expect(isAllowedBitcoinPsbtPath([84, H + 0, H + 0, 0, 0])).toBe(false); // unhardened purpose
    expect(isAllowedBitcoinPsbtPath([H + 84, H + 0, H + 0, 2, 0])).toBe(false); // invalid change
  });

  it("refuses to recognize or sign a PSBT targeting the Nostr NIP-06 key", () => {
    const nostrPsbt = buildPsbtForPath([H + 44, H + 1237, H + 0, 0, 0]);
    const review = reviewPsbtInputs(nostrPsbt, TEST_MNEMONIC);
    expect(review[0]).toMatchObject({ owned: false, willSign: false });

    const signed = signPsbt(nostrPsbt, TEST_MNEMONIC);
    expect(signed.unchanged).toBe(true);
    expect(signed.signedCount).toBe(0);
  });

  it("refuses to recognize or sign a PSBT targeting an RGB colored keychain path", () => {
    const rgbColoredPsbt = buildPsbtForPath([H + 86, H + 827166, H + 0, 0, 0]);
    const review = reviewPsbtInputs(rgbColoredPsbt, TEST_MNEMONIC);
    expect(review[0]).toMatchObject({ owned: false, willSign: false });

    const signed = signPsbt(rgbColoredPsbt, TEST_MNEMONIC);
    expect(signed.unchanged).toBe(true);
    expect(signed.signedCount).toBe(0);
  });
});

describe("findNonStandardRgbPsbtSighashes", () => {
  it("accepts SIGHASH_ALL and flags SIGHASH_NONE / ANYONECANPAY", () => {
    const safePsbt = buildPsbtForPath([H + 84, H + 0, H + 0, 0, 0], SigHash.ALL);
    const safeB64 = bytesToBase64(Uint8Array.from(Buffer.from(safePsbt, "hex")));
    expect(findNonStandardRgbPsbtSighashes(safeB64, [0])).toEqual([]);

    const nonePsbt = buildPsbtForPath([H + 84, H + 0, H + 0, 0, 0], SigHash.NONE);
    const noneB64 = bytesToBase64(Uint8Array.from(Buffer.from(nonePsbt, "hex")));
    expect(findNonStandardRgbPsbtSighashes(noneB64, [0])).toEqual([{ index: 0, sighash: "NONE" }]);

    const acpPsbt = buildPsbtForPath([H + 84, H + 0, H + 0, 0, 0], SigHash.ALL_ANYONECANPAY);
    const acpB64 = bytesToBase64(Uint8Array.from(Buffer.from(acpPsbt, "hex")));
    expect(findNonStandardRgbPsbtSighashes(acpB64, [0])).toEqual([
      { index: 0, sighash: "ALL|ANYONECANPAY" },
    ]);
  });
});

describe("decodeRawTxMeta", () => {
  it("decodes outputs and total sats from a raw Bitcoin transaction", () => {
    const tx = new Transaction();
    tx.addInput({ txid: new Uint8Array(32).fill(2), index: 0 });
    const script = OutScript.encode({ type: "wpkh", hash: new Uint8Array(20).fill(3) });
    tx.addOutput({ script, amount: 12_345n });
    const rawHex = bytesToHex(tx.toBytes(true, false));

    const meta = decodeRawTxMeta(rawHex, "mainnet");
    expect(meta).not.toBeNull();
    expect(meta!.totalOutSats).toBe(12_345);
    expect(meta!.outputs).toHaveLength(1);
    expect(meta!.outputs[0].address).toMatch(/^bc1q/);
    expect(decodeRawTxMeta("not-hex")).toBeNull();
  });
});

describe("isExtensionInternalSender", () => {
  it("accepts Firefox moz-extension:// origins derived from chrome.runtime.getURL", () => {
    const prev = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        id: "rate-wallet@kaleidoswap.com",
        getURL: (path: string) => `moz-extension://1234-5678/${path}`,
      },
    };
    try {
      expect(
        isExtensionInternalSender({
          id: "rate-wallet@kaleidoswap.com",
          url: "moz-extension://1234-5678/index.html",
        }),
      ).toBe(true);
      expect(
        isExtensionInternalSender({
          id: "rate-wallet@kaleidoswap.com",
          url: "https://evil.example/page",
          origin: "https://evil.example",
        }),
      ).toBe(false);
    } finally {
      (globalThis as { chrome?: unknown }).chrome = prev;
    }
  });
});

describe("cancelAllPendingConfirmations", () => {
  beforeEach(() => {
    const store: Record<string, unknown> = {};
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        id: "test-ext-id",
        getURL: (path: string) => `chrome-extension://test-ext-id/${path}`,
      },
      storage: {
        session: {
          get: vi.fn(async (key: string) => ({ [key]: store[key] })),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            Object.assign(store, obj);
          }),
          remove: vi.fn(async (key: string) => {
            delete store[key];
          }),
        },
      },
      windows: {
        getLastFocused: vi.fn(async () => ({ left: 0, top: 0, width: 1200, height: 800 })),
        getAll: vi.fn(async () => []),
        create: vi.fn(async () => ({ id: 42 })),
        remove: vi.fn(async () => {}),
      },
    };
  });

  it("denies open action confirmations and closes their popup windows on lock", async () => {
    const promptPromise = showUserConfirmationDetailed({
      type: "WEBBTC_SIGN_PSBT",
      domain: "dapp.example",
      params: { inputCount: 1 },
    });
    // Allow async popup creation to register the pending confirmation.
    await new Promise((r) => setTimeout(r, 20));
    await cancelAllPendingConfirmations();

    const result = await promptPromise;
    expect(result.approved).toBe(false);
    expect(chrome.windows.remove).toHaveBeenCalledWith(42);
  });
});
