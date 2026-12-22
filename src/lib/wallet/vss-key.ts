import { HDKey } from "@scure/bip32";
import { mnemonicToSeedSync } from "@scure/bip39";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { bytesToHex } from "@noble/hashes/utils.js";

// Dedicated hardened path for the VSS backup authentication key.
//
// This key ONLY authenticates backup requests to the VSS server (the server
// isolates each wallet's store by this key's pubkey) and never signs a spend.
// It must stay FIXED forever: changing it would orphan every existing backup
// (the server would see a different identity). Kept distinct from the Nostr
// identity (m/44'/1237'/0'/0/0) and LNURL-auth (m/138'/...) — same coin type as
// Nostr, but a separate hardened account (1') reserved for VSS.
const VSS_SIGNING_PATH = "m/44'/1237'/1'/0/0";

/**
 * Derive the VSS backup signing key from the wallet mnemonic.
 *
 * Returns the 32-byte secp256k1 secret as hex (what rgb-lib's
 * `configureVssBackup` expects) plus the compressed public key hex.
 */
export function deriveVssSigningKey(mnemonic: string): {
  privateKey: string;
  publicKey: string;
} {
  const seed = mnemonicToSeedSync(mnemonic);
  const root = HDKey.fromMasterSeed(seed);
  const child = root.derive(VSS_SIGNING_PATH);
  if (!child.privateKey) throw new Error("Failed to derive VSS signing key");
  return {
    privateKey: bytesToHex(child.privateKey),
    publicKey: bytesToHex(secp256k1.getPublicKey(child.privateKey, true)),
  };
}

/**
 * Stable per-wallet, per-network VSS store namespace. Deterministic from the
 * seed fingerprint + network, so restoring the same seed on any device
 * reproduces the same store id. Non-secret (the fingerprint is a one-way hash).
 *
 * `v2` holds backups of rgb-lib-wasm 1.0.0-beta.4 and later, which cannot read
 * the earlier ones: a new wallet must neither restore nor overwrite those.
 */
export function buildVssStoreId(mnemonicFingerprint: string, network: string): string {
  return `rgb-l1-v2-${mnemonicFingerprint}-${vssNetworkKey(network.toLowerCase())}`;
}

/** Mutinynet backups predate the split and stay under `signet`. */
function vssNetworkKey(network: string): string {
  if (network === "mutinynet") return "signet";
  if (network === "signet") return "signet-public";
  return network;
}
