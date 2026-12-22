import { describe, expect, it } from "vitest";
import { SigHash, Transaction } from "@scure/btc-signer";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import {
  signPsbt,
  decodePsbtMeta,
  newlySignedPsbtInputs,
  reviewPsbtInputs,
} from "@/lib/wallet/psbt-signer";

// Test mnemonic — BIP39 test vector, safe for unit tests
const TEST_MNEMONIC = "test test test test test test test test test test test junk";

// PSBT with one P2WPKH input whose BIP32 derivation path is m/84'/0'/0'/0/0
// (derived from TEST_MNEMONIC). The input's witnessUtxo and bip32Derivation
// are both populated so the signer can identify and sign it.
const OWNED_INPUT_PSBT =
  "70736274ff010052020000000100000000000000000000000000000000000000000000000000000000000000000000000000ffffffff0168bf000000000000160014a81d55416d14810a14ccf8fe619e8ad6633e4dde000000000001011f50c3000000000000160014a81d55416d14810a14ccf8fe619e8ad6633e4dde220603fc2a760d930aa1459b35185f45784f4b42050311b232ed490f05db13f448e154180000000054000080000000800000008000000000000000000000";

// P2WPKH input owned by the "abandon×11 about" mnemonic at m/84'/0'/0'/0/0,
// not by TEST_MNEMONIC. The bip32Derivation path matches the key SHAPE but
// the actual key material differs.
const UNOWNED_INPUT_PSBT =
  "70736274ff010052020000000100000000000000000000000000000000000000000000000000000000000000000000000000ffffffff0168bf000000000000160014c0cebcd6c3d3ca8c75dc5ec62ebe55330ef910e2000000000001011f50c3000000000000160014c0cebcd6c3d3ca8c75dc5ec62ebe55330ef910e222060330d54fd0dd420a6e5f8d3624f5f3482cae350f79d5f0753bf5beef9c2d91af3c180000000054000080000000800000008000000000000000000000";

// P2WPKH input with no BIP32 derivation hints at all — the signer has no
// way to identify which key to use.
const NO_DERIVATION_PSBT =
  "70736274ff010052020000000100000000000000000000000000000000000000000000000000000000000000000000000000ffffffff0168bf000000000000160014c0cebcd6c3d3ca8c75dc5ec62ebe55330ef910e2000000000001011f50c3000000000000160014c0cebcd6c3d3ca8c75dc5ec62ebe55330ef910e20000";

describe("signPsbt", () => {
  it("signs an input whose BIP32 derivation path matches the wallet mnemonic", () => {
    const result = signPsbt(OWNED_INPUT_PSBT, TEST_MNEMONIC);
    expect(result.unchanged).toBe(false);
    expect(result.signedCount).toBe(1);
    // Result should be a valid hex PSBT that starts with the magic bytes
    expect(result.psbt).toMatch(/^70736274ff/);
    expect(result.psbt.length).toBeGreaterThan(OWNED_INPUT_PSBT.length);
  });

  it("returns unchanged=true when the input is owned by a different wallet", () => {
    const result = signPsbt(UNOWNED_INPUT_PSBT, TEST_MNEMONIC);
    expect(result.unchanged).toBe(true);
    expect(result.signedCount).toBe(0);
    expect(result.psbt).toMatch(/^70736274ff/);
  });

  it("returns unchanged=true for a PSBT with no BIP32 derivation data", () => {
    const result = signPsbt(NO_DERIVATION_PSBT, TEST_MNEMONIC);
    expect(result.unchanged).toBe(true);
    expect(result.signedCount).toBe(0);
  });

  // btc-signer >= 2.4 strips unknown / proprietary PSBT rows by default. A
  // dApp's coordinator metadata must survive the sign round-trip.
  it("preserves unknown and proprietary PSBT rows", () => {
    // Inject an unknown global row (type 0x0f) and a proprietary one (0xfc,
    // prefix "AB", subtype 0) at the head of the global map.
    const rows = "010f02dead" + "05fc0241420002" + "01ff";
    const withRows = NO_DERIVATION_PSBT.slice(0, 10) + rows + NO_DERIVATION_PSBT.slice(10);

    const result = signPsbt(withRows, TEST_MNEMONIC);

    expect(result.unchanged).toBe(true);
    expect(result.psbt).toContain("0f02dead");
    expect(result.psbt).toContain("fc024142");
  });

  it("throws on malformed PSBT (bad magic bytes)", () => {
    const garbage = "deadbeef01020304";
    expect(() => signPsbt(garbage, TEST_MNEMONIC)).toThrow(/not a valid PSBT/);
  });

  it("throws on non-hex input", () => {
    expect(() => signPsbt("not-hex-at-all!!", TEST_MNEMONIC)).toThrow();
  });
});

describe("decodePsbtMeta", () => {
  it("returns correct input/output counts for a valid PSBT", () => {
    const meta = decodePsbtMeta(OWNED_INPUT_PSBT);
    expect(meta.isValid).toBe(true);
    expect(meta.inputCount).toBe(1);
    expect(meta.outputCount).toBe(1);
  });

  it("returns isValid=false and safe defaults for garbage input", () => {
    const meta = decodePsbtMeta("deadbeef");
    expect(meta.isValid).toBe(false);
    expect(meta.inputCount).toBe(0);
    expect(meta.outputCount).toBe(0);
  });

  it("returns isValid=false for empty string", () => {
    const meta = decodePsbtMeta("");
    expect(meta.isValid).toBe(false);
  });
});

function withInputs(edit: (tx: Transaction) => void): string {
  const tx = Transaction.fromPSBT(hexToBytes(OWNED_INPUT_PSBT));
  edit(tx);
  return bytesToHex(tx.toPSBT());
}

// Input 0 and a second spend of the same owned output shape at index 1.
const TWO_OWNED_INPUTS_PSBT = withInputs((tx) => {
  const first = tx.getInput(0);
  tx.addInput({
    txid: new Uint8Array(32).fill(1),
    index: 0,
    witnessUtxo: first.witnessUtxo,
    bip32Derivation: first.bip32Derivation,
  });
});

describe("reviewPsbtInputs", () => {
  it("reports the sighash and which inputs the wallet signs", () => {
    expect(reviewPsbtInputs(OWNED_INPUT_PSBT, TEST_MNEMONIC)).toEqual([
      { index: 0, sighash: "ALL", owned: true, nonStandardSighash: false, willSign: true },
    ]);
    expect(reviewPsbtInputs(UNOWNED_INPUT_PSBT, TEST_MNEMONIC)[0]).toMatchObject({
      owned: false,
      willSign: false,
    });
  });

  it("flags SIGHASH_NONE and never marks it for signing", () => {
    const psbt = withInputs((tx) => tx.updateInput(0, { sighashType: SigHash.NONE }));
    expect(reviewPsbtInputs(psbt, TEST_MNEMONIC)[0]).toMatchObject({
      sighash: "NONE",
      owned: true,
      nonStandardSighash: true,
      willSign: false,
    });
    expect(signPsbt(psbt, TEST_MNEMONIC).signedCount).toBe(0);
  });

  it("limits signing to the requested inputs", () => {
    const review = reviewPsbtInputs(TWO_OWNED_INPUTS_PSBT, TEST_MNEMONIC, [1]);
    expect(review.map((i) => i.willSign)).toEqual([false, true]);

    const signed = signPsbt(TWO_OWNED_INPUTS_PSBT, TEST_MNEMONIC, [1]);
    expect(signed.signedCount).toBe(1);
    expect(newlySignedPsbtInputs(TWO_OWNED_INPUTS_PSBT, signed.psbt)).toEqual([1]);
  });

  it("finds every input a signer touched", () => {
    const signed = signPsbt(TWO_OWNED_INPUTS_PSBT, TEST_MNEMONIC);
    expect(newlySignedPsbtInputs(TWO_OWNED_INPUTS_PSBT, signed.psbt)).toEqual([0, 1]);
  });
});
