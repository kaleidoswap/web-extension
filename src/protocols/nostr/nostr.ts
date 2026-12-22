import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { nip19 } from "nostr-tools";
import { HDKey } from "@scure/bip32";
import { mnemonicToSeedSync } from "@scure/bip39";
import { schnorr } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { log } from "@/lib/log";

/**
 * Canonical default Nostr relay list used by every subsystem in the
 * extension. Imported by nostr-backup.ts and any future NIP-07 / NWC code.
 */
export const DEFAULT_NOSTR_RELAYS = [
  "wss://relay.kaleidoswap.com",
  "wss://relay.damus.io",
  "wss://relay.primal.net",
  "wss://nos.lol",
  "wss://relay.nostr.band",
] as const;

/**
 * Convert hex string to Uint8Array
 */
function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16);
  }
  return bytes;
}

/**
 * Convert Uint8Array to hex string
 */
function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Derive Nostr keys deterministically from a BIP39 mnemonic using NIP-06.
 * Derivation path: m/44'/1237'/0'/0/0
 */
export function deriveNostrKeysFromMnemonic(mnemonic: string): {
  privateKey: string;
  publicKey: string;
  nsec: string;
  npub: string;
} {
  const seed = mnemonicToSeedSync(mnemonic);
  const root = HDKey.fromMasterSeed(seed);
  // NIP-06: m/44'/1237'/0'/0/0
  const child = root.derive("m/44'/1237'/0'/0/0");
  if (!child.privateKey) throw new Error("Failed to derive private key");
  const privateKeyBytes = child.privateKey;
  const privateKeyHex = bytesToHex(privateKeyBytes);
  // getPublicKey returns a hex string; the cast through unknown handles
  // mismatches between @scure/bip32 Uint8Array and nostr-tools' expected bytes type.
  const publicKeyHex: string = getPublicKey(privateKeyBytes as unknown as Uint8Array);
  const nsec = nip19.nsecEncode(privateKeyBytes);
  const npub = nip19.npubEncode(publicKeyHex);
  return { privateKey: privateKeyHex, publicKey: publicKeyHex, nsec, npub };
}

/**
 * Generate a new cryptographically secure Nostr keypair
 * Uses cryptographically secure random number generation from nostr-tools
 */
export function generateNostrKeys(): {
  privateKey: string;
  publicKey: string;
  nsec: string;
  npub: string;
} {
  try {
    // Generate a secure random private key (uses crypto.getRandomValues internally)
    const privateKeyBytes = generateSecretKey();
    const privateKeyHex = bytesToHex(privateKeyBytes);

    // getPublicKey returns a hex string
    const publicKeyHex: string = getPublicKey(privateKeyBytes as unknown as Uint8Array);

    // Encode keys in bech32 format
    // nsecEncode expects Uint8Array, npubEncode expects hex string (it calls hexToBytes internally)
    const nsec = nip19.nsecEncode(privateKeyBytes);
    const npub = nip19.npubEncode(publicKeyHex);

    return {
      privateKey: privateKeyHex,
      publicKey: publicKeyHex,
      nsec,
      npub,
    };
  } catch (error) {
    log.error("[nostr] Error generating keys:", error);
    throw error;
  }
}

/**
 * Import and validate a Nostr private key
 * Accepts both hex and nsec formats
 */
export function importNostrPrivateKey(input: string): {
  privateKey: string;
  publicKey: string;
  nsec: string;
  npub: string;
} | null {
  try {
    let privateKeyHex: string;
    let privateKeyBytes: Uint8Array;

    // Check if input is nsec format
    if (input.startsWith("nsec1")) {
      const decoded = nip19.decode(input);
      if (decoded.type !== "nsec") {
        throw new Error("Invalid nsec format");
      }
      privateKeyBytes = decoded.data as Uint8Array;
      privateKeyHex = bytesToHex(privateKeyBytes);
    }
    // Assume hex format
    else if (input.match(/^[0-9a-f]{64}$/i)) {
      privateKeyHex = input.toLowerCase();
      privateKeyBytes = hexToBytes(privateKeyHex);
    } else {
      throw new Error("Invalid key format. Must be hex (64 chars) or nsec1...");
    }

    // getPublicKey returns a hex string
    const publicKeyHex: string = getPublicKey(privateKeyBytes as unknown as Uint8Array);

    // Encode in bech32 format
    // nsecEncode expects Uint8Array, npubEncode expects hex string
    const nsec = nip19.nsecEncode(privateKeyBytes);
    const npub = nip19.npubEncode(publicKeyHex);

    return {
      privateKey: privateKeyHex,
      publicKey: publicKeyHex,
      nsec,
      npub,
    };
  } catch (error) {
    log.error("Failed to import Nostr key:", error);
    return null;
  }
}

export function formatNostrPrivateKeyAsNsec(input: string): string | null {
  const keys = importNostrPrivateKey(input);
  return keys?.nsec ?? null;
}

export function resolveNostrKeysFromWalletSecret(secret: string): {
  privateKey: string;
  publicKey: string;
  nsec: string;
  npub: string;
} {
  const trimmed = secret.trim();
  if (trimmed.startsWith("nsec1") || /^[0-9a-f]{64}$/i.test(trimmed)) {
    const importedKeys = importNostrPrivateKey(trimmed);
    if (importedKeys) {
      return importedKeys;
    }
  }
  return deriveNostrKeysFromMnemonic(secret);
}

/**
 * Resolve the active Nostr identity keys for a wallet.
 *
 * Precedence:
 *  1. An explicitly imported identity secret (the user's own nsec/hex), when
 *     present and valid — this is the user's existing Nostr identity, NOT
 *     derived from the funds seed.
 *  2. Otherwise the default identity derived from the wallet secret:
 *     - a BIP-39 mnemonic → NIP-06 (m/44'/1237'/0'/0/0)
 *     - a legacy nsec-rooted secret → the nsec itself (back-compat)
 *
 * Funds keys (Spark/Arkade/BTC) never flow through here — they derive from the
 * mnemonic independently, so the Nostr identity stays decoupled from funds.
 */
export function resolveActiveNostrKeys(args: {
  mnemonic: string;
  importedIdentitySecret?: string | null;
}): {
  privateKey: string;
  publicKey: string;
  nsec: string;
  npub: string;
} {
  if (args.importedIdentitySecret) {
    const imported = importNostrPrivateKey(args.importedIdentitySecret);
    if (imported) return imported;
  }
  return resolveNostrKeysFromWalletSecret(args.mnemonic);
}

/**
 * Validate if a string is a valid Nostr public key (npub or hex)
 */
export function isValidNostrPublicKey(input: string): boolean {
  try {
    if (input.startsWith("npub1")) {
      const decoded = nip19.decode(input);
      return decoded.type === "npub";
    }
    return /^[0-9a-f]{64}$/i.test(input);
  } catch {
    return false;
  }
}

/**
 * Normalize a Nostr public key to lowercase x-only hex (NIP-05 / kind-0 form).
 * Accepts both `npub1…` bech32 and 64-char hex input; returns `undefined` for
 * empty/invalid input rather than throwing.
 */
export function nostrPubkeyToHex(input: string | null | undefined): string | undefined {
  if (!input) return undefined;
  if (/^[0-9a-fA-F]{64}$/.test(input)) return input.toLowerCase();
  try {
    const decoded = nip19.decode(input);
    if (decoded.type === "npub" && typeof decoded.data === "string") {
      return decoded.data.toLowerCase();
    }
  } catch {
    // fall through
  }
  return undefined;
}

/**
 * Format a public key for display (abbreviated)
 */
export function formatNostrPublicKey(pubkey: string, length: number = 12): string {
  if (pubkey.startsWith("npub1")) {
    return `${pubkey.slice(0, length)}...${pubkey.slice(-8)}`;
  }
  // Hex format
  return `${pubkey.slice(0, 8)}...${pubkey.slice(-8)}`;
}

/**
 * Resolve the 32-byte digest a NIP-07 Schnorr request signs. `signSchnorr`
 * passes `sigHash` (a pre-hashed 32-byte hex value); `hashAndSignSchnorr`
 * passes `message` plaintext we SHA-256 here. Exactly one should be set —
 * `sigHash` wins if both are present.
 */
export function resolveSchnorrDigest(input: { sigHash?: string; message?: string }): Uint8Array {
  if (typeof input.sigHash === "string") return hexToBytes(input.sigHash);
  return sha256(new TextEncoder().encode(input.message ?? ""));
}

/**
 * BIP340 Schnorr-sign a 32-byte digest with a hex private key, returning the
 * 64-byte signature as hex. Used by the NIP-07 `signSchnorr` /
 * `hashAndSignSchnorr` provider methods.
 */
export function signSchnorrDigest(digest: Uint8Array, privateKeyHex: string): string {
  return bytesToHex(schnorr.sign(digest, hexToBytes(privateKeyHex)));
}
