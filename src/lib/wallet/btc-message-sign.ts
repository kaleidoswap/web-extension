/**
 * Bitcoin Core-style ECDSA "signed message" (the legacy `signmessage` format).
 *
 * Distinct from:
 *  - ln-message-sign.ts — LND's "Lightning Signed Message:" + zbase32 form
 *  - bip322.ts — the address-bound BIP-322 witness form
 *
 * The Bitcoin Wallet Standard / Unisat `signMessage(msg, "ecdsa")` default
 * returns this base64-encoded 65-byte recoverable signature:
 *
 *   prefix = varstr("Bitcoin Signed Message:\n")
 *   hash   = sha256(sha256(prefix || varstr(message)))
 *   header = 27 + recid (+4 for a compressed pubkey)
 *   sig    = base64(header || r || s)
 */

import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { base64 } from "@scure/base";
import { assertSafeToSign } from "./ln-message-sign";

const MAGIC = new TextEncoder().encode("Bitcoin Signed Message:\n");

/** CompactSize-length-prefixed bytes (messages here are always < 0xfd…0xffff). */
function varStr(bytes: Uint8Array): Uint8Array {
  const n = bytes.length;
  let prefix: Uint8Array;
  if (n < 0xfd) prefix = new Uint8Array([n]);
  else if (n <= 0xffff) prefix = new Uint8Array([0xfd, n & 0xff, (n >> 8) & 0xff]);
  else
    prefix = new Uint8Array([0xfe, n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >> 24) & 0xff]);
  return concatBytes(prefix, bytes);
}

function magicHash(message: string): Uint8Array {
  const msg = varStr(new TextEncoder().encode(message));
  return sha256(sha256(concatBytes(varStr(MAGIC), msg)));
}

/**
 * Sign a message with the Bitcoin Core ECDSA algorithm. `compressed` (default
 * true, since we derive compressed keys) adds 4 to the header byte so verifiers
 * recover the compressed pubkey.
 */
export function signBitcoinEcdsaMessage(
  message: string,
  privateKey: Uint8Array,
  compressed = true,
): string {
  assertSafeToSign(message);
  const hash = magicHash(message);
  const recovered = secp256k1.sign(hash, privateKey, {
    format: "recovered",
    prehash: false,
    lowS: true,
  });
  if (recovered.length !== 65) {
    throw new Error("Unexpected recoverable signature length");
  }
  const out = new Uint8Array(65);
  out[0] = 27 + recovered[0] + (compressed ? 4 : 0);
  out.set(recovered.subarray(1), 1);
  return base64.encode(out);
}
