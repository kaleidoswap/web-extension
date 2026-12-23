/**
 * PSBT signing helper.
 *
 * Parses an incoming PSBT, derives the set of private keys that correspond
 * to BIP32 derivation paths embedded in the PSBT's input entries, signs the
 * wallet's inputs (or only the ones the caller named) with the standard
 * sighash, and returns the result.
 *
 * Design invariants:
 *  - Never fabricates a signature: if no input can be signed (no BIP32 paths
 *    present, no matching key), returns { unchanged: true }.
 *  - Does NOT scan derivation paths — only signs inputs whose PSBT already
 *    carries explicit BIP32 derivation metadata. Scanning would be O(accounts
 *    × gap) and too slow for the background service worker.
 *  - Throws on malformed / non-PSBT input so the caller can surface an error
 *    to the dApp rather than silently returning garbage.
 */

import { Address, OutScript, SigHash, Transaction } from "@scure/btc-signer";
import { HDKey } from "@scure/bip32";
import { mnemonicToSeedSync } from "@scure/bip39";
import { hexToBytes, bytesToHex } from "@noble/hashes/utils.js";
import { resolveNetwork } from "./bip322";

// PSBT magic bytes: 0x70736274ff ("psbt" + separator 0xff)
const PSBT_MAGIC = new Uint8Array([0x70, 0x73, 0x62, 0x74, 0xff]);

function assertPsbtMagic(bytes: Uint8Array): void {
  for (let i = 0; i < PSBT_MAGIC.length; i++) {
    if (bytes[i] !== PSBT_MAGIC[i]) {
      throw new Error("Input is not a valid PSBT (magic bytes mismatch)");
    }
  }
}

const HARDENED_OFFSET = 0x80000000;
const ALLOWED_BTC_PURPOSES = new Set([44, 49, 84, 86]);
const ALLOWED_BTC_COIN_TYPES = new Set([0, 1]);
const MAX_BTC_ACCOUNT_INDEX = 100;
const MAX_BTC_ADDRESS_INDEX = 100_000;

/**
 * Only standard Bitcoin on-chain BIP-44/49/84/86 derivation paths may be
 * derived from the master seed during PSBT inspection/signing. Rejects
 * non-Bitcoin key domains on the same mnemonic (Nostr m/44'/1237', VSS
 * m/44'/1237'/1', LNURL-auth m/138', RGB colored keychains m/86'/827166', etc.).
 */
export function isAllowedBitcoinPsbtPath(pathArr: readonly number[]): boolean {
  if (pathArr.length !== 5) return false;
  const [purposeRaw, coinRaw, accountRaw, change, index] = pathArr;
  if (purposeRaw < HARDENED_OFFSET || coinRaw < HARDENED_OFFSET || accountRaw < HARDENED_OFFSET) {
    return false;
  }
  const purpose = purposeRaw - HARDENED_OFFSET;
  const coin = coinRaw - HARDENED_OFFSET;
  const account = accountRaw - HARDENED_OFFSET;
  if (!ALLOWED_BTC_PURPOSES.has(purpose)) return false;
  if (!ALLOWED_BTC_COIN_TYPES.has(coin)) return false;
  if (!Number.isInteger(account) || account < 0 || account >= MAX_BTC_ACCOUNT_INDEX) return false;
  if (change !== 0 && change !== 1) return false;
  if (!Number.isInteger(index) || index < 0 || index > MAX_BTC_ADDRESS_INDEX) return false;
  return true;
}

/**
 * Convert a raw BIP32 path array (as stored in PSBT key-value pairs) to the
 * canonical string form. Each element ≥ 0x80000000 is a hardened step.
 */
function pathToString(pathArr: readonly number[]): string {
  return (
    "m/" +
    pathArr.map((n) => (n >= HARDENED_OFFSET ? `${n - HARDENED_OFFSET}'` : String(n))).join("/")
  );
}

type PsbtInput = ReturnType<Transaction["getInput"]>;

function isTaprootInput(input: PsbtInput): boolean {
  return Boolean(input.tapInternalKey || input.tapBip32Derivation?.length);
}

/** The only sighashes the wallet signs with: ALL, or DEFAULT on taproot. */
function standardSighashes(input: PsbtInput): number[] {
  return isTaprootInput(input) ? [SigHash.DEFAULT, SigHash.ALL] : [SigHash.ALL];
}

const SIGHASH_NAMES: Record<number, string> = {
  [SigHash.DEFAULT]: "DEFAULT",
  [SigHash.ALL]: "ALL",
  [SigHash.NONE]: "NONE",
  [SigHash.SINGLE]: "SINGLE",
  [SigHash.ALL_ANYONECANPAY]: "ALL|ANYONECANPAY",
  [SigHash.NONE_ANYONECANPAY]: "NONE|ANYONECANPAY",
  [SigHash.SINGLE_ANYONECANPAY]: "SINGLE|ANYONECANPAY",
};

function isFinalized(input: PsbtInput): boolean {
  const hasFinalSig = (input.finalScriptSig?.length ?? 0) > 0;
  const hasFinalWitness =
    Array.isArray(input.finalScriptWitness) && input.finalScriptWitness.length > 0;
  return hasFinalSig || hasFinalWitness;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Whether a derivation entry on this input resolves to an allowed Bitcoin key of this wallet. */
function isOwnedInput(input: PsbtInput, root: HDKey): boolean {
  const matches = (path: readonly number[], pubkey: Uint8Array, xOnly: boolean) => {
    if (!isAllowedBitcoinPsbtPath(path)) return false;
    try {
      const child = root.derive(pathToString(path));
      if (!child.publicKey) return false;
      return bytesEqual(xOnly ? child.publicKey.slice(1) : child.publicKey, pubkey);
    } catch {
      return false;
    }
  };
  return (
    (input.bip32Derivation ?? []).some(([pubkey, { path }]) => matches(path, pubkey, false)) ||
    (input.tapBip32Derivation ?? []).some(([pubkey, { der }]) => matches(der.path, pubkey, true))
  );
}

export interface PsbtInputReview {
  index: number;
  /** Sighash the input asks for, e.g. "ALL", "DEFAULT", "NONE|ANYONECANPAY". */
  sighash: string;
  /** Spends an output this wallet's keys control. */
  owned: boolean;
  /** Asks for a sighash other than ALL (or DEFAULT on taproot). */
  nonStandardSighash: boolean;
  /** The wallet will add a signature to this input. */
  willSign: boolean;
}

/**
 * Per-input view of what signing this PSBT would do, for the confirmation
 * popup and for checking the signed result. `requested` limits signing to
 * those indexes.
 */
export function reviewPsbtInputs(
  psbtHex: string,
  mnemonic: string,
  requested?: readonly number[],
): PsbtInputReview[] {
  const tx = Transaction.fromPSBT(hexToBytes(psbtHex), {
    unknown: "ignore",
    proprietary: "ignore",
  });
  const root = HDKey.fromMasterSeed(mnemonicToSeedSync(mnemonic));
  const out: PsbtInputReview[] = [];
  for (let index = 0; index < tx.inputsLength; index++) {
    const input = tx.getInput(index);
    const requestedSighash = input.sighashType;
    const effective = requestedSighash ?? (isTaprootInput(input) ? SigHash.DEFAULT : SigHash.ALL);
    const nonStandardSighash = !standardSighashes(input).includes(effective);
    const owned = !isFinalized(input) && isOwnedInput(input, root);
    out.push({
      index,
      sighash: SIGHASH_NAMES[effective] ?? `0x${effective.toString(16)}`,
      owned,
      nonStandardSighash,
      willSign: owned && !nonStandardSighash && (!requested || requested.includes(index)),
    });
  }
  return out;
}

function signatureCount(input: PsbtInput): number {
  return (
    (input.partialSig?.length ?? 0) + (input.tapKeySig ? 1 : 0) + (input.tapScriptSig?.length ?? 0)
  );
}

/** Indexes of inputs that carry more signatures in `after` than in `before`. */
export function newlySignedPsbtInputs(beforeHex: string, afterHex: string): number[] {
  const opts = { unknown: "ignore", proprietary: "ignore" } as const;
  const before = Transaction.fromPSBT(hexToBytes(beforeHex), opts);
  const after = Transaction.fromPSBT(hexToBytes(afterHex), opts);
  if (before.inputsLength !== after.inputsLength || before.id !== after.id) {
    throw new Error("Signed PSBT transaction structure does not match the request");
  }
  const out: number[] = [];
  for (let i = 0; i < after.inputsLength; i++) {
    const prev = signatureCount(before.getInput(i));
    if (signatureCount(after.getInput(i)) > prev) out.push(i);
  }
  return out;
}

export interface PsbtSignResult {
  /** Signed PSBT hex (or the original hex if unchanged). */
  psbt: string;
  /** True when no input could be signed (no owned inputs). */
  unchanged: boolean;
  /** Number of inputs that were signed. */
  signedCount: number;
}

/**
 * Parse and attempt to sign a PSBT using keys derived from the provided
 * BIP39 mnemonic.
 *
 * @param psbtHex  Hex-encoded PSBT bytes (without 0x prefix).
 * @param mnemonic BIP39 mnemonic for key derivation.
 * @param inputs   When given, only these input indexes are signed.
 */
export function signPsbt(
  psbtHex: string,
  mnemonic: string,
  inputs?: readonly number[],
): PsbtSignResult {
  const bytes = hexToBytes(psbtHex);
  assertPsbtMagic(bytes);

  let tx: Transaction;
  try {
    // `ignore` keeps unknown / proprietary rows instead of stripping them:
    // btc-signer >= 2.4 drops them by default, which would silently delete
    // coordinator metadata (Arkade, RGB, hardware-wallet vendor rows) from a
    // dApp's PSBT on the way back out.
    tx = Transaction.fromPSBT(bytes, { unknown: "ignore", proprietary: "ignore" });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to parse PSBT: ${msg}`, { cause: err });
  }

  const seed = mnemonicToSeedSync(mnemonic);
  const root = HDKey.fromMasterSeed(seed);

  let signedCount = 0;

  for (let idx = 0; idx < tx.inputsLength; idx++) {
    if (inputs && !inputs.includes(idx)) continue;
    const input = tx.getInput(idx);

    // Skip finalized inputs. An empty Uint8Array is truthy, so check length.
    const hasFinalSig = Array.isArray(input.finalScriptSig)
      ? (input.finalScriptSig as unknown[]).length > 0
      : (input.finalScriptSig?.length ?? 0) > 0;
    const hasFinalWitness =
      Array.isArray(input.finalScriptWitness) && input.finalScriptWitness.length > 0;
    if (hasFinalSig || hasFinalWitness) continue;

    // Collect derivation paths from this input. An input may have multiple
    // BIP32_DERIVATION entries (one per required signer in multisig scripts).
    const derivations = input.bip32Derivation ?? [];
    const taprootDerivations = input.tapBip32Derivation ?? [];

    const allPaths: string[] = [
      ...derivations
        .filter(([, { path }]) => isAllowedBitcoinPsbtPath(path))
        .map(([, { path }]) => pathToString(path)),
      ...taprootDerivations
        .filter(([, { der }]) => isAllowedBitcoinPsbtPath(der.path))
        .map(
          ([
            ,
            {
              der: { path },
            },
          ]) => pathToString(path),
        ),
    ];

    if (allPaths.length === 0) continue;

    for (const path of allPaths) {
      let child: HDKey;
      try {
        child = root.derive(path);
      } catch {
        continue;
      }
      if (!child.privateKey) continue;

      try {
        tx.signIdx(child.privateKey, idx, standardSighashes(input));
        signedCount++;
        break; // one signature per input is enough
      } catch {
        // Key didn't match this input — try the next derivation path.
      }
    }
  }

  const unchanged = signedCount === 0;
  const resultBytes = tx.toPSBT();
  return {
    psbt: bytesToHex(resultBytes),
    unchanged,
    signedCount,
  };
}

/**
 * Finalize a fully-signed PSBT and extract the raw network transaction.
 *
 * Used by `webbtc.finalizePsbt`: a dApp hands back a PSBT that already carries
 * all required signatures and asks the wallet to assemble the final scriptSig /
 * witness and return the broadcastable transaction hex.
 *
 * Throws when the PSBT is malformed or not fully signed (btc-signer's
 * `finalize()` rejects an input that still lacks a signature) so the dApp gets
 * a clean error rather than a half-finalized transaction.
 */
export function finalizePsbt(psbtHex: string): { txHex: string; txid: string } {
  const bytes = hexToBytes(psbtHex);
  assertPsbtMagic(bytes);

  let tx: Transaction;
  try {
    tx = Transaction.fromPSBT(bytes);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to parse PSBT: ${msg}`, { cause: err });
  }

  try {
    tx.finalize();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`PSBT is not fully signed / could not be finalized: ${msg}`, { cause: err });
  }

  // `extract()` returns the raw network transaction bytes once every input is
  // finalized. `tx.id` is the (witness-excluded) txid in display byte order.
  const rawTx = tx.extract();
  return { txHex: bytesToHex(rawTx), txid: tx.id };
}

export interface PsbtOutputMeta {
  /** Destination address, or null when the script has no address form (e.g. OP_RETURN). */
  address: string | null;
  amountSats: number;
}

export interface PsbtMeta {
  inputCount: number;
  outputCount: number;
  isValid: boolean;
  /** Per-output destination + amount, for informed consent in the popup. */
  outputs: PsbtOutputMeta[];
  /** Sum of all output amounts in sats. */
  totalOutSats: number;
  /**
   * Network fee in sats — only when EVERY input carries a witness/non-witness
   * UTXO (otherwise input amounts are unknowable from the PSBT alone).
   */
  feeSats: number | null;
}

/**
 * Decode a PSBT and return metadata for display in the confirmation popup —
 * counts, per-output destination + amount, total, and fee when computable.
 * Without this the user is blind-signing: the popup showed only input/output
 * counts, delegating amount/destination review entirely to the dApp.
 *
 * @param network Wallet network name for address encoding (mainnet default).
 *
 * Never throws — returns safe defaults on malformed input.
 */
export function decodePsbtMeta(psbtHex: string, network?: string): PsbtMeta {
  try {
    const bytes = hexToBytes(psbtHex);
    assertPsbtMagic(bytes);
    const tx = Transaction.fromPSBT(bytes);
    const { net } = resolveNetwork(network);

    const outputs: PsbtOutputMeta[] = [];
    let totalOutSats = 0;
    for (let i = 0; i < tx.outputsLength; i++) {
      const out = tx.getOutput(i);
      const amountSats = out.amount != null ? Number(out.amount) : 0;
      let address: string | null = null;
      if (out.script) {
        try {
          // btc-signer's OutScript.decode union isn't assignable to
          // Address.encode's parameter type; runtime shapes are identical.
          type AddressPayload = Parameters<ReturnType<typeof Address>["encode"]>[0];
          address = Address(net).encode(OutScript.decode(out.script) as AddressPayload);
        } catch {
          address = null; // non-standard / unencodable script (e.g. OP_RETURN)
        }
      }
      outputs.push({ address, amountSats });
      totalOutSats += amountSats;
    }

    // Fee = inputs − outputs, but only when every input amount is known.
    let totalInSats = 0;
    let allInputsKnown = tx.inputsLength > 0;
    for (let i = 0; i < tx.inputsLength; i++) {
      const input = tx.getInput(i);
      if (input.witnessUtxo?.amount != null) {
        totalInSats += Number(input.witnessUtxo.amount);
        continue;
      }
      const prevOut =
        input.index != null ? input.nonWitnessUtxo?.outputs?.[input.index] : undefined;
      if (prevOut?.amount != null) {
        totalInSats += Number(prevOut.amount);
        continue;
      }
      allInputsKnown = false;
      break;
    }
    const feeSats = allInputsKnown ? Math.max(0, totalInSats - totalOutSats) : null;

    return {
      inputCount: tx.inputsLength,
      outputCount: tx.outputsLength,
      isValid: true,
      outputs,
      totalOutSats,
      feeSats,
    };
  } catch {
    return {
      inputCount: 0,
      outputCount: 0,
      isValid: false,
      outputs: [],
      totalOutSats: 0,
      feeSats: null,
    };
  }
}

/** `"txid:vout"` for every input in a hex-encoded PSBT, in order. */
export function psbtHexInputOutpoints(psbtHex: string): string[] {
  const bytes = hexToBytes(psbtHex);
  assertPsbtMagic(bytes);
  const tx = Transaction.fromPSBT(bytes, { unknown: "ignore", proprietary: "ignore" });
  const out: string[] = [];
  for (let i = 0; i < tx.inputsLength; i++) {
    const input = tx.getInput(i);
    out.push(input.txid ? `${bytesToHex(input.txid)}:${Number(input.index ?? 0)}` : "");
  }
  return out;
}

/**
 * Decode outputs from a raw hex-encoded Bitcoin transaction for display in
 * broadcast confirmation prompts. Never throws; returns null on malformed hex.
 */
export function decodeRawTxMeta(
  txHex: string,
  network?: string,
): { outputs: PsbtOutputMeta[]; totalOutSats: number } | null {
  try {
    const tx = Transaction.fromRaw(hexToBytes(txHex), {
      allowUnknownInputs: true,
      allowUnknownOutputs: true,
      allowLegacyWitnessUtxo: true,
    });
    const { net } = resolveNetwork(network);
    const outputs: PsbtOutputMeta[] = [];
    let totalOutSats = 0;
    for (let i = 0; i < tx.outputsLength; i++) {
      const out = tx.getOutput(i);
      const amountSats = out.amount != null ? Number(out.amount) : 0;
      let address: string | null = null;
      if (out.script) {
        try {
          type AddressPayload = Parameters<ReturnType<typeof Address>["encode"]>[0];
          address = Address(net).encode(OutScript.decode(out.script) as AddressPayload);
        } catch {
          address = null;
        }
      }
      outputs.push({ address, amountSats });
      totalOutSats += amountSats;
    }
    return { outputs, totalOutSats };
  } catch {
    return null;
  }
}
