/**
 * Safety checks for window.rgb.signPsbt.
 *
 * rgb-lib's signer signs every input whose key it holds. An input carrying an
 * RGB allocation, spent outside an RGB state transition, destroys the assets
 * bound to it. The wallet cannot always tell: after a wallet reset, or before a
 * consignment is accepted, a colored output can carry assets it does not list.
 * So before any prompt we refuse the PSBT if any owned input is on the colored
 * keychain at all; after signing we re-check that rgb-lib signed nothing
 * outside the vetted set.
 *
 * The PSBT is only parsed here, for inspection. rgb-lib signs the caller's
 * original base64 — never a btc-signer re-encoding, which can drop rows.
 */

import { SigHash, Transaction } from "@scure/btc-signer";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { RgbWalletUtxo } from "@/protocols/rgb-l1/dapp-extensions";

const SIGHASH_NAMES: Record<number, string> = {
  [SigHash.DEFAULT]: "DEFAULT",
  [SigHash.ALL]: "ALL",
  [SigHash.NONE]: "NONE",
  [SigHash.SINGLE]: "SINGLE",
  [SigHash.ALL_ANYONECANPAY]: "ALL|ANYONECANPAY",
  [SigHash.NONE_ANYONECANPAY]: "NONE|ANYONECANPAY",
  [SigHash.SINGLE_ANYONECANPAY]: "SINGLE|ANYONECANPAY",
};

export function psbtBase64ToBytes(psbtBase64: string): Uint8Array {
  const binary = atob(psbtBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function parse(psbtBase64: string): Transaction {
  return Transaction.fromPSBT(psbtBase64ToBytes(psbtBase64), {
    unknown: "ignore",
    proprietary: "ignore",
  });
}

/** `"txid:vout"` for every input, in order. Throws on a malformed PSBT. */
export function psbtInputOutpoints(psbtBase64: string): string[] {
  const tx = parse(psbtBase64);
  const out: string[] = [];
  for (let i = 0; i < tx.inputsLength; i++) {
    const input = tx.getInput(i);
    out.push(input.txid ? `${bytesToHex(input.txid)}:${Number(input.index ?? 0)}` : "");
  }
  return out;
}

export type RgbPsbtAssessment =
  | { kind: "ok"; owned: number[] }
  | { kind: "unsafe"; inputs: number[] }
  | { kind: "no-owned-inputs" };

/**
 * Which inputs the RGB wallet would sign, and whether any of them is colored.
 * Any input on a colored-keychain UTXO is unsafe; one on a vanilla UTXO is owned.
 */
export function assessRgbPsbtInputs(
  inputOutpoints: readonly string[],
  wallet: { colored: readonly RgbWalletUtxo[]; vanilla: readonly string[] },
): RgbPsbtAssessment {
  const colored = new Map(wallet.colored.map((u) => [u.outpoint, u]));
  const vanilla = new Set(wallet.vanilla);
  const owned: number[] = [];
  const unsafe: number[] = [];
  inputOutpoints.forEach((outpoint, i) => {
    if (colored.has(outpoint)) {
      unsafe.push(i);
    } else if (vanilla.has(outpoint)) {
      owned.push(i);
    }
  });
  if (unsafe.length) return { kind: "unsafe", inputs: unsafe };
  if (!owned.length) return { kind: "no-owned-inputs" };
  return { kind: "ok", owned };
}

function optHex(bytes: Uint8Array | undefined): string {
  return bytes ? bytesToHex(bytes) : "";
}

function signatureFingerprint(tx: Transaction, i: number): string {
  const input = tx.getInput(i);
  const partial = (input.partialSig ?? [])
    .map(([pk, sig]) => `${optHex(pk)}:${optHex(sig)}`)
    .sort()
    .join(",");
  const tapScript = (input.tapScriptSig ?? [])
    .map(([{ pubKey, leafHash }, sig]) => `${optHex(pubKey)}:${optHex(leafHash)}:${optHex(sig)}`)
    .sort()
    .join(",");
  const witness = (input.finalScriptWitness ?? []).map(optHex).join(",");
  return [partial, optHex(input.tapKeySig), tapScript, witness, optHex(input.finalScriptSig)].join(
    "|",
  );
}

/** Inputs whose signature set changed between `before` and `after`. */
export function newlySignedInputs(beforeBase64: string, afterBase64: string): number[] {
  const before = parse(beforeBase64);
  const after = parse(afterBase64);
  if (before.inputsLength !== after.inputsLength || before.id !== after.id) {
    throw new Error("Signed PSBT does not match the request");
  }
  const signed: number[] = [];
  for (let i = 0; i < after.inputsLength; i++) {
    if (signatureFingerprint(after, i) !== signatureFingerprint(before, i)) signed.push(i);
  }
  return signed;
}

/**
 * Inspect `inputIndexes` for any sighash other than ALL (or DEFAULT on taproot).
 * Non-standard sighashes (NONE, SINGLE, ANYONECANPAY) let a caller alter outputs
 * after the user approves the prompt.
 */
export function findNonStandardRgbPsbtSighashes(
  psbtBase64: string,
  inputIndexes: readonly number[],
): Array<{ index: number; sighash: string }> {
  const tx = parse(psbtBase64);
  const unsafe: Array<{ index: number; sighash: string }> = [];
  for (const index of inputIndexes) {
    if (index < 0 || index >= tx.inputsLength) continue;
    const input = tx.getInput(index);
    const isTaproot = Boolean(
      input.tapInternalKey ||
      input.tapBip32Derivation?.length ||
      (input.witnessUtxo?.script?.length === 34 &&
        input.witnessUtxo.script[0] === 0x51 &&
        input.witnessUtxo.script[1] === 0x20),
    );
    const allowed: number[] = isTaproot ? [SigHash.DEFAULT, SigHash.ALL] : [SigHash.ALL];
    const effective = input.sighashType ?? (isTaproot ? SigHash.DEFAULT : SigHash.ALL);
    if (!allowed.includes(effective)) {
      unsafe.push({
        index,
        sighash: SIGHASH_NAMES[effective] ?? `0x${effective.toString(16)}`,
      });
    }
  }
  return unsafe;
}
