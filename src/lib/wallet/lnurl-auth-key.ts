import { HDKey } from "@scure/bip32";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { walletSecretToSeed } from "@/lib/wallet/wallet-seed";

// LUD-04 / LUD-05 — domain-scoped linking key derivation for LNURL-auth.
//
// The wallet derives a single "hashing key" at `m/138'/0` and uses it as the
// HMAC key over the service domain to produce a per-domain BIP-32 path
// suffix. The resulting `m/138'/long1/long2/long3/long4` key signs the
// service's k1 challenge.
//
// Test vector from LUD-05:
//   getPathSuffix("site.com",
//     "7d417a6a5e9a6a4a879aeaba11a11838764c8fa2b959c242d43dea682b3e409b")
//   === [1588488367, 2659270754, 38110259, 4136336762]
//
// This gives each LNURL service a unique, unlinkable identity per the spec
// — the wallet's general signing key (Nostr identity, on-chain key, LN
// node key) is never exposed to LNURL-auth services.

/**
 * Derive the four-index path suffix for a service domain.
 *
 * `host` should be the hostname of the service URL (e.g. "site.com"),
 * NOT the full URL.
 */
export function getPathSuffix(host: string, hashingKeyPrivHex: string): number[] {
  const key = hexToBytes(hashingKeyPrivHex);
  const derivation = hmac(sha256, key, new TextEncoder().encode(host));
  // The 32-byte HMAC output is interpreted as 4 big-endian uint32 from the
  // first 16 bytes (LUD-05).
  const view = new DataView(derivation.buffer, derivation.byteOffset, 16);
  return [
    view.getUint32(0, false),
    view.getUint32(4, false),
    view.getUint32(8, false),
    view.getUint32(12, false),
  ];
}

/**
 * Derive the LNURL-auth linking private key for a given service host.
 *
 * `walletSecret` is the wallet's root secret — a BIP-39 mnemonic, or for
 * nsec-rooted wallets the `nsec`/hex key itself. `walletSecretToSeed` handles
 * both (see its doc), so this works regardless of how the wallet was created.
 *
 * Returns `{ privateKey, publicKey }` both as hex. `publicKey` is the
 * compressed-form secp256k1 public key (33 bytes / 66 hex chars).
 */
export function deriveLnurlAuthKey(
  walletSecret: string,
  host: string,
): {
  privateKey: string;
  publicKey: string;
} {
  const seed = walletSecretToSeed(walletSecret);
  const root = HDKey.fromMasterSeed(seed);

  const hashingKey = root.derive("m/138'/0");
  if (!hashingKey.privateKey) throw new Error("Failed to derive LNURL-auth hashing key");
  const pathSuffix = getPathSuffix(host, bytesToHex(hashingKey.privateKey));

  // Per LUD-05 the linking-key path indices are non-hardened, so we derive
  // child-by-child from the m/138' branch. We can't pass them to
  // `derive("m/138'/<u32>/...")` because the uint32 values may exceed the
  // 2^31 hardened threshold and would be reinterpreted as hardened paths
  // by some libraries.
  let linkingKey: HDKey = root.derive("m/138'");
  for (const index of pathSuffix) {
    linkingKey = linkingKey.deriveChild(index);
  }
  if (!linkingKey.privateKey) {
    throw new Error("Failed to derive LNURL-auth linking key");
  }

  const privateKey = bytesToHex(linkingKey.privateKey);
  const publicKey = bytesToHex(secp256k1.getPublicKey(linkingKey.privateKey, true));
  return { privateKey, publicKey };
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.substr(i * 2, 2), 16);
  }
  return out;
}
