import { describe, it, expect } from "vitest";
import { Transaction, p2wpkh, NETWORK } from "@scure/btc-signer";
import { HDKey } from "@scure/bip32";
import { mnemonicToSeedSync } from "@scure/bip39";
import { bytesToHex } from "@noble/hashes/utils.js";
import { finalizePsbt } from "@/lib/wallet/psbt-signer";

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

/** Build a 1-in/1-out PSBT signed (but not finalized) by the test key. */
function buildSignedPsbt(): string {
  const root = HDKey.fromMasterSeed(mnemonicToSeedSync(MNEMONIC));
  const child = root.derive("m/84'/0'/0'/0/0");
  const pay = p2wpkh(child.publicKey!, NETWORK);

  const tx = new Transaction({ version: 2, lockTime: 0 });
  tx.addInput({
    // arbitrary 32-byte prevout
    txid: "a".repeat(64),
    index: 0,
    witnessUtxo: { script: pay.script, amount: 100_000n },
  });
  tx.addOutputAddress("bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu", 90_000n, NETWORK);
  tx.signIdx(child.privateKey!, 0);
  return bytesToHex(tx.toPSBT());
}

describe("finalizePsbt", () => {
  it("finalizes a fully-signed PSBT and extracts the raw tx", () => {
    const psbt = buildSignedPsbt();
    const { txHex, txid } = finalizePsbt(psbt);
    expect(txHex.length).toBeGreaterThan(0);
    expect(/^[0-9a-f]+$/.test(txHex)).toBe(true);
    expect(txid.length).toBe(64);
  });

  it("throws on an unsigned PSBT", () => {
    const root = HDKey.fromMasterSeed(mnemonicToSeedSync(MNEMONIC));
    const child = root.derive("m/84'/0'/0'/0/0");
    const pay = p2wpkh(child.publicKey!, NETWORK);
    const tx = new Transaction({ version: 2, lockTime: 0 });
    tx.addInput({ txid: "a".repeat(64), index: 0, witnessUtxo: { script: pay.script, amount: 100_000n } });
    tx.addOutputAddress("bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu", 90_000n, NETWORK);
    expect(() => finalizePsbt(bytesToHex(tx.toPSBT()))).toThrow();
  });

  it("throws on non-PSBT input", () => {
    expect(() => finalizePsbt("deadbeef")).toThrow();
  });
});
