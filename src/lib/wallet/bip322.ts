/**
 * BIP-322 "simple" message signing for on-chain Bitcoin addresses.
 *
 * On-chain-aware dApps (Ordinals explorers, Leather/Unisat-compatible sites)
 * verify a BIP-322 signature tied to a Bitcoin *address* — a different key and
 * wire format than the LND-style `signmessage` used by `webln.signMessage`
 * (see ln-message-sign.ts).
 *
 * We derive a single-sig key from the wallet mnemonic — BIP-84 (P2WPKH) by
 * default, BIP-86 (P2TR) when the dApp asks to sign for the taproot address —
 * and produce the BIP-322 *simple* signature: the witness stack of the virtual
 * `to_sign` transaction, base64-encoded.
 *
 * Spec: https://github.com/bitcoin/bips/blob/master/bip-0322.mediawiki
 *
 * Construction notes (must match the verifier the dApp uses, e.g. bip322-js):
 *  - `to_spend`: nVersion 0, nLockTime 0, single input spending the null
 *    outpoint (txid 0…0, vout 0xFFFFFFFF) with sequence 0 and
 *    scriptSig = OP_0 PUSH32<message_hash>; single 0-value output whose
 *    scriptPubKey is the address challenge.
 *  - `to_sign`: nVersion 2, nLockTime 0, single input spending `to_spend`:0
 *    with sequence 0; single 0-value OP_RETURN output. Signed with the
 *    standard BIP-143 / BIP-341 sighash, so we let @scure/btc-signer compute
 *    it from the (script, amount=0) witness UTXO.
 */

import {
  Transaction,
  p2wpkh,
  p2tr,
  p2pkh,
  NETWORK,
  TEST_NETWORK,
  RawWitness,
} from "@scure/btc-signer";
import { HDKey } from "@scure/bip32";
import { mnemonicToSeedSync } from "@scure/bip39";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, bytesToHex } from "@noble/hashes/utils.js";
import { base64 } from "@scure/base";
import { assertSafeToSign } from "./ln-message-sign";
import { signBitcoinEcdsaMessage } from "./btc-message-sign";

export type Bip322AddressType = "p2wpkh" | "p2tr";

export interface Bip322SignResult {
  message: string;
  /** Base64-encoded BIP-322 simple signature (the `to_sign` witness stack). */
  signature: string;
  /** Bitcoin address the signature is bound to. */
  address: string;
}

export type BtcNetwork = typeof NETWORK;

/** Map a wallet network name to a btc-signer network + BIP coin type. */
export function resolveNetwork(network: string | undefined): { net: BtcNetwork; coin: number } {
  const name = (network || "mainnet").toLowerCase();
  if (name === "mainnet" || name === "bitcoin") {
    return { net: NETWORK, coin: 0 };
  }
  if (name === "regtest") {
    // TEST_NETWORK carries the `tb` bech32 prefix; regtest addresses use `bcrt`.
    return { net: { ...TEST_NETWORK, bech32: "bcrt" }, coin: 1 };
  }
  // testnet / signet
  return { net: TEST_NETWORK, coin: 1 };
}

interface DerivedKey {
  type: Bip322AddressType;
  privateKey: Uint8Array;
  /** 33-byte compressed pubkey. */
  pubkey: Uint8Array;
  address: string;
  /** Address challenge scriptPubKey. */
  script: Uint8Array;
  /** x-only pubkey (taproot only). */
  tapInternalKey?: Uint8Array;
}

function deriveKey(
  root: HDKey,
  type: Bip322AddressType,
  net: BtcNetwork,
  coin: number,
): DerivedKey {
  const purpose = type === "p2tr" ? 86 : 84;
  const path = `m/${purpose}'/${coin}'/0'/0/0`;
  const child = root.derive(path);
  if (!child.privateKey || !child.publicKey) {
    throw new Error(`Failed to derive ${type} key at ${path}`);
  }
  if (type === "p2tr") {
    const tapInternalKey = child.publicKey.subarray(1, 33); // x-only
    const pay = p2tr(tapInternalKey, undefined, net);
    return {
      type,
      privateKey: child.privateKey,
      pubkey: child.publicKey,
      address: pay.address!,
      script: pay.script,
      tapInternalKey,
    };
  }
  const pay = p2wpkh(child.publicKey, net);
  return {
    type,
    privateKey: child.privateKey,
    pubkey: child.publicKey,
    address: pay.address!,
    script: pay.script,
  };
}

export interface OnchainAccount {
  address: string;
  /** 33-byte compressed pubkey, hex. */
  publicKey: string;
}

/**
 * Derive the wallet's primary on-chain accounts (BIP-84 P2WPKH and BIP-86
 * P2TR receive keys) for the given network. Exposed to the `window.bitcoin`
 * provider's getAccounts / getPublicKey — the same keys the BIP-322 signer
 * and PSBT signer use, so a signature always verifies against the address
 * returned here.
 */
export function deriveOnchainAccounts(
  mnemonic: string,
  network?: string,
): { p2wpkh: OnchainAccount; p2tr: OnchainAccount } {
  const { net, coin } = resolveNetwork(network);
  const root = HDKey.fromMasterSeed(mnemonicToSeedSync(mnemonic));
  const w = deriveKey(root, "p2wpkh", net, coin);
  const t = deriveKey(root, "p2tr", net, coin);
  return {
    p2wpkh: { address: w.address, publicKey: bytesToHex(w.pubkey) },
    p2tr: { address: t.address, publicKey: bytesToHex(t.pubkey) },
  };
}

/** BIP-340 tagged hash: SHA256(SHA256(tag) || SHA256(tag) || msg). */
function taggedHash(tag: string, msg: Uint8Array): Uint8Array {
  const tagHash = sha256(new TextEncoder().encode(tag));
  return sha256(concatBytes(tagHash, tagHash, msg));
}

/** CompactSize-prefixed varbytes — used to build the to_spend serialization. */
function varInt(n: number): Uint8Array {
  if (n < 0xfd) return new Uint8Array([n]);
  if (n <= 0xffff) return new Uint8Array([0xfd, n & 0xff, (n >> 8) & 0xff]);
  // BIP-322 scripts are tiny; larger sizes never occur here.
  return new Uint8Array([0xfe, n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >> 24) & 0xff]);
}

/**
 * Compute the txid (display order, big-endian hex) of the BIP-322 `to_spend`
 * transaction for the given challenge script and message hash. Built by hand
 * because its null-outpoint input (txid 0…0 / vout 0xFFFFFFFF) is not something
 * the high-level signer will assemble.
 */
function toSpendTxid(challengeScript: Uint8Array, messageHash: Uint8Array): string {
  const scriptSig = concatBytes(new Uint8Array([0x00, 0x20]), messageHash); // OP_0 PUSH32<hash>
  const parts: Uint8Array[] = [
    new Uint8Array([0x00, 0x00, 0x00, 0x00]), // nVersion = 0
    new Uint8Array([0x01]), // vin count
    new Uint8Array(32), // prevout hash = 0…0
    new Uint8Array([0xff, 0xff, 0xff, 0xff]), // prevout index
    varInt(scriptSig.length),
    scriptSig,
    new Uint8Array([0x00, 0x00, 0x00, 0x00]), // nSequence = 0
    new Uint8Array([0x01]), // vout count
    new Uint8Array(8), // value = 0
    varInt(challengeScript.length),
    challengeScript,
    new Uint8Array([0x00, 0x00, 0x00, 0x00]), // nLockTime = 0
  ];
  const serialized = concatBytes(...parts);
  const hash = sha256(sha256(serialized));
  // Display txid is the double-SHA256 reversed to big-endian.
  return Array.from(hash.reverse())
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Produce a BIP-322 simple signature for `message` using a key derived from
 * `mnemonic`. When `requestedAddress` is given, the matching wallet address
 * (BIP-84 or BIP-86 receive key) is used; otherwise the P2WPKH address.
 */
export function signBip322Simple(params: {
  message: string;
  mnemonic: string;
  network?: string;
  requestedAddress?: string;
}): Bip322SignResult {
  const { message, mnemonic, network, requestedAddress } = params;
  // Reuse the LNURL-auth anti-phishing guard — a BIP-322 signature over that
  // phrase would be just as damaging.
  assertSafeToSign(message);

  const { net, coin } = resolveNetwork(network);
  const root = HDKey.fromMasterSeed(mnemonicToSeedSync(mnemonic));

  const candidates = [deriveKey(root, "p2wpkh", net, coin), deriveKey(root, "p2tr", net, coin)];

  let key: DerivedKey;
  if (requestedAddress) {
    const match = candidates.find((c) => c.address === requestedAddress);
    if (!match) {
      throw new Error("Requested address is not owned by this wallet");
    }
    key = match;
  } else {
    key = candidates[0]; // default P2WPKH
  }

  const messageHash = taggedHash("BIP0322-signed-message", new TextEncoder().encode(message));
  const txid = toSpendTxid(key.script, messageHash);

  const toSign = new Transaction({
    version: 2,
    lockTime: 0,
    allowUnknownOutputs: true,
    disableScriptCheck: true,
  });
  toSign.addInput({
    txid,
    index: 0,
    sequence: 0,
    witnessUtxo: { script: key.script, amount: 0n },
    ...(key.tapInternalKey ? { tapInternalKey: key.tapInternalKey } : {}),
  });
  // Single 0-value OP_RETURN output.
  toSign.addOutput({ script: new Uint8Array([0x6a]), amount: 0n });

  toSign.signIdx(key.privateKey, 0);
  toSign.finalize();

  const witness = toSign.getInput(0).finalScriptWitness;
  if (!witness || witness.length === 0) {
    throw new Error("BIP-322 signing produced no witness");
  }

  return {
    message,
    signature: base64.encode(RawWitness.encode(witness)),
    address: key.address,
  };
}

export type OnchainMessageType = "ecdsa" | "bip322-simple";

/**
 * Sign an on-chain message in the format the Bitcoin Wallet Standard /
 * `window.bitcoin.signMessage(message, type)` expects.
 *
 *  - "ecdsa" (default): Bitcoin Core base64 recoverable signature over the
 *    P2WPKH key (matches Unisat's default).
 *  - "bip322-simple": the address-bound BIP-322 witness signature.
 */
export function signOnchainMessage(params: {
  message: string;
  mnemonic: string;
  network?: string;
  type?: OnchainMessageType;
  requestedAddress?: string;
}): { signature: string; address: string; type: OnchainMessageType } {
  const type = params.type ?? "ecdsa";
  if (type === "bip322-simple") {
    const r = signBip322Simple({
      message: params.message,
      mnemonic: params.mnemonic,
      network: params.network,
      requestedAddress: params.requestedAddress,
    });
    return { signature: r.signature, address: r.address, type };
  }

  // ECDSA path: sign with the P2WPKH (BIP-84) key.
  const { net, coin } = resolveNetwork(params.network);
  const root = HDKey.fromMasterSeed(mnemonicToSeedSync(params.mnemonic));
  const key = deriveKey(root, "p2wpkh", net, coin);
  if (params.requestedAddress && params.requestedAddress !== key.address) {
    throw new Error("ECDSA message signing is only available for the P2WPKH address");
  }
  const signature = signBitcoinEcdsaMessage(params.message, key.privateKey, true);
  return { signature, address: key.address, type };
}

/**
 * Verify a BIP-322 simple **P2WPKH** signature: recompute the BIP-143 sighash
 * over the reconstructed `to_sign` transaction and check the witness ECDSA
 * signature. Returns false for taproot (key-path schnorr) signatures — the
 * extension only needs to *produce* those; dApps verify them.
 *
 * Used by the unit test to prove spec-correctness of what we sign.
 */
export function verifyBip322Simple(params: {
  message: string;
  signature: string;
  address: string;
  network?: string;
}): boolean {
  const { message, signature, address, network } = params;
  const { net } = resolveNetwork(network);

  let witness: Uint8Array[];
  try {
    witness = RawWitness.decode(base64.decode(signature)) as Uint8Array[];
  } catch {
    return false;
  }
  // P2WPKH witness is [signature, pubkey]; taproot is a single schnorr sig.
  if (witness.length !== 2) return false;

  const sig = witness[0];
  const pubkey = witness[1];
  if (sig.length < 9) return false;

  const pay = p2wpkh(pubkey, net);
  if (pay.address !== address) return false;

  const messageHash = taggedHash("BIP0322-signed-message", new TextEncoder().encode(message));
  const txid = toSpendTxid(pay.script, messageHash);

  const toSign = new Transaction({
    version: 2,
    lockTime: 0,
    allowUnknownOutputs: true,
    disableScriptCheck: true,
  });
  toSign.addInput({
    txid,
    index: 0,
    sequence: 0,
    witnessUtxo: { script: pay.script, amount: 0n },
  });
  toSign.addOutput({ script: new Uint8Array([0x6a]), amount: 0n });

  // BIP-143 script code for P2WPKH is the classic P2PKH script of the pubkey.
  const sighashType = sig[sig.length - 1];
  const preimage = toSign.preimageWitnessV0(0, p2pkh(pubkey, net).script, sighashType, 0n);
  try {
    const der = sig.subarray(0, sig.length - 1);
    const compact = secp256k1.Signature.fromBytes(der, "der").toBytes("compact");
    return secp256k1.verify(compact, preimage, pubkey, { prehash: false });
  } catch {
    return false;
  }
}
