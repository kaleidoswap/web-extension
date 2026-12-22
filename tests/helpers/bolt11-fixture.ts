import { bech32 } from "@scure/base";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const PRIVATE_KEY = new Uint8Array(32).fill(7);

function intToWords(value: number, length: number): number[] {
  const words: number[] = [];
  for (let i = length - 1; i >= 0; i--) words.push(Math.floor(value / 2 ** (5 * i)) % 32);
  return words;
}

function minimalIntWords(value: number): number[] {
  const words: number[] = [];
  let v = value;
  do {
    words.unshift(v % 32);
    v = Math.floor(v / 32);
  } while (v > 0);
  return words;
}

function tagged(tag: string, words: number[]): number[] {
  return [CHARSET.indexOf(tag), words.length >> 5, words.length & 31, ...words];
}

function wordsToPaddedBytes(words: number[]): Uint8Array {
  const bytes: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const w of words) {
    acc = (acc << 5) | w;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      bytes.push((acc >> bits) & 0xff);
    }
  }
  if (bits > 0) bytes.push((acc << (8 - bits)) & 0xff);
  return Uint8Array.from(bytes);
}

/** The payment hash an invoice built with this `preimage` commits to. */
export function paymentHashOf(preimage: string): string {
  return bytesToHex(sha256(hexToBytes(preimage)));
}

/** Build a correctly signed BOLT11 invoice for tests. */
export function makeBolt11(
  options: {
    hrp?: string;
    amount?: string;
    timestamp?: number;
    /** null omits the optional expiry tag (the BOLT11 default is one hour). */
    expirySeconds?: number | null;
    description?: string;
    /** Hex SHA-256 committed in an `h` field; replaces the `d` description. */
    descriptionHash?: string;
    /** Hex preimage whose SHA-256 is the payment hash (default: a hash of 0x01 bytes). */
    preimage?: string;
  } = {},
): string {
  const prefix = `ln${options.hrp ?? "bc"}${options.amount ?? ""}`;
  const timestamp = options.timestamp ?? Math.floor(Date.now() / 1000);
  const data = [
    ...intToWords(timestamp, 7),
    ...tagged(
      "p",
      bech32.toWords(
        options.preimage ? hexToBytes(paymentHashOf(options.preimage)) : new Uint8Array(32).fill(1),
      ),
    ),
    ...tagged("s", bech32.toWords(new Uint8Array(32).fill(2))),
    ...(options.descriptionHash
      ? tagged("h", bech32.toWords(hexToBytes(options.descriptionHash)))
      : tagged("d", bech32.toWords(new TextEncoder().encode(options.description ?? "test")))),
    ...(options.expirySeconds === null
      ? []
      : tagged("x", minimalIntWords(options.expirySeconds ?? 3600))),
  ];
  const prefixBytes = new TextEncoder().encode(prefix);
  const dataBytes = wordsToPaddedBytes(data);
  const preimage = new Uint8Array(prefixBytes.length + dataBytes.length);
  preimage.set(prefixBytes);
  preimage.set(dataBytes, prefixBytes.length);
  const recovered = secp256k1.sign(sha256(preimage), PRIVATE_KEY, {
    prehash: false,
    format: "recovered",
  });
  const signature = Uint8Array.from([...recovered.slice(1), recovered[0]]);
  return bech32.encode(prefix, [...data, ...bech32.toWords(signature)], false);
}
