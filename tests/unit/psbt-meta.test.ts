/**
 * decodePsbtMeta — destination/amount/fee extraction for the confirmation
 * popup. The popup used to show only input/output counts, making signPsbt
 * approval effectively blind-signing; these tests pin the informed-consent
 * fields: per-output address + amount, total, and fee (inputs − outputs when
 * every input amount is known).
 */
import { describe, expect, it } from "vitest";
import { Transaction, p2wpkh, NETWORK, TEST_NETWORK } from "@scure/btc-signer";
import { HDKey } from "@scure/bip32";
import { mnemonicToSeedSync } from "@scure/bip39";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { Script } from "@scure/btc-signer";
import { decodePsbtMeta } from "@/lib/wallet/psbt-signer";

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const DEST = "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu";

function testKey() {
  const root = HDKey.fromMasterSeed(mnemonicToSeedSync(MNEMONIC));
  return root.derive("m/84'/0'/0'/0/0");
}

/** 1-in (100k sats witnessUtxo) / 2-out (90k dest + 9k change) PSBT. */
function buildPsbt(): string {
  const child = testKey();
  const pay = p2wpkh(child.publicKey!, NETWORK);
  const tx = new Transaction({ version: 2, lockTime: 0 });
  tx.addInput({
    txid: "a".repeat(64),
    index: 0,
    witnessUtxo: { script: pay.script, amount: 100_000n },
  });
  tx.addOutputAddress(DEST, 90_000n, NETWORK);
  tx.addOutput({ script: pay.script, amount: 9_000n });
  return bytesToHex(tx.toPSBT());
}

describe("decodePsbtMeta", () => {
  it("returns per-output addresses, amounts, total, and fee", () => {
    const meta = decodePsbtMeta(buildPsbt());
    expect(meta.isValid).toBe(true);
    expect(meta.inputCount).toBe(1);
    expect(meta.outputCount).toBe(2);
    expect(meta.outputs[0]).toEqual({ address: DEST, amountSats: 90_000 });
    expect(meta.outputs[1].amountSats).toBe(9_000);
    expect(meta.outputs[1].address).toMatch(/^bc1/);
    expect(meta.totalOutSats).toBe(99_000);
    expect(meta.feeSats).toBe(1_000); // 100k in − 99k out
  });

  it("encodes addresses for the requested network", () => {
    const child = testKey();
    const pay = p2wpkh(child.publicKey!, TEST_NETWORK);
    const tx = new Transaction({ version: 2, lockTime: 0 });
    tx.addInput({
      txid: "b".repeat(64),
      index: 0,
      witnessUtxo: { script: pay.script, amount: 50_000n },
    });
    tx.addOutput({ script: pay.script, amount: 40_000n });
    const psbt = bytesToHex(tx.toPSBT());

    expect(decodePsbtMeta(psbt, "signet").outputs[0].address).toMatch(/^tb1/);
    expect(decodePsbtMeta(psbt, "regtest").outputs[0].address).toMatch(/^bcrt1/);
  });

  it("reports null fee when an input amount is unknown", () => {
    const child = testKey();
    const pay = p2wpkh(child.publicKey!, NETWORK);
    const tx = new Transaction({ version: 2, lockTime: 0, allowUnknownInputs: true });
    // No witnessUtxo / nonWitnessUtxo — input amount unknowable from the PSBT.
    tx.addInput({ txid: "c".repeat(64), index: 0 });
    tx.addOutput({ script: pay.script, amount: 40_000n });
    const meta = decodePsbtMeta(bytesToHex(tx.toPSBT()));
    expect(meta.isValid).toBe(true);
    expect(meta.totalOutSats).toBe(40_000);
    expect(meta.feeSats).toBeNull();
  });

  it("returns a null address for a non-standard output script", () => {
    const child = testKey();
    const pay = p2wpkh(child.publicKey!, NETWORK);
    const tx = new Transaction({ version: 2, lockTime: 0, allowUnknownOutputs: true });
    tx.addInput({
      txid: "d".repeat(64),
      index: 0,
      witnessUtxo: { script: pay.script, amount: 10_000n },
    });
    // OP_RETURN data output — has no address form.
    tx.addOutput({
      script: Script.encode(["RETURN", utf8ToBytes("hello")]),
      amount: 0n,
    });
    const meta = decodePsbtMeta(bytesToHex(tx.toPSBT()));
    expect(meta.isValid).toBe(true);
    expect(meta.outputs[0].address).toBeNull();
    expect(meta.outputs[0].amountSats).toBe(0);
  });

  it("returns safe defaults on malformed input", () => {
    expect(decodePsbtMeta("deadbeef")).toEqual({
      inputCount: 0,
      outputCount: 0,
      isValid: false,
      outputs: [],
      totalOutSats: 0,
      feeSats: null,
    });
  });
});
