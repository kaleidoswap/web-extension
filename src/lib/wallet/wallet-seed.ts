import { mnemonicToSeedSync, validateMnemonic, entropyToMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { nip19 } from "nostr-tools";

/**
 * Convert any wallet root secret into a stable BIP-32 master seed.
 *
 * Most wallets are rooted in a BIP-39 mnemonic and seed normally. But a wallet
 * can be restored from a Nostr key — `Onboarding.tsx` stores the `nsec` itself
 * as the master secret ("legacy nsec-rooted wallets") — in which case the stored
 * secret is a single `nsec1…` / 64-hex string, NOT a word phrase. Feeding that
 * to `mnemonicToSeedSync` throws "Invalid mnemonic" (the @scure/bip39 word-count
 * check), which breaks every HD-derived feature, including LNURL-auth.
 *
 * For those wallets we deterministically expand the 32-byte key into a
 * "complementary" BIP-39 mnemonic and seed from that, so downstream derivation
 * (LNURL-auth `m/138'`, message signing, …) is identical to a normal wallet and
 * stable across sessions. In LNURL-auth the per-domain HMAC keeps service
 * identities unlinkable even though the root is shared with the Nostr identity —
 * and an nsec-rooted wallet has no other root available.
 *
 * A real BIP-39 phrase is seeded exactly as before (trimmed) — no behaviour
 * change for the common case.
 */
export function walletSecretToSeed(secret: string): Uint8Array {
  const trimmed = secret.trim();

  // Common case: a genuine BIP-39 phrase. validateMnemonic is case/word-list
  // strict, and every phrase this app stores is lower-cased at creation/import,
  // so a match here means seeding from `trimmed` reproduces the legacy seed.
  if (validateMnemonic(trimmed, wordlist)) {
    return mnemonicToSeedSync(trimmed);
  }

  // nsec / hex-rooted wallet: expand the 32-byte key into a deterministic
  // 24-word phrase, then seed it through the standard path.
  const keyBytes = rootKeyBytes(trimmed);
  if (keyBytes) {
    return mnemonicToSeedSync(entropyToMnemonic(keyBytes, wordlist));
  }

  // Neither a valid phrase nor a recognizable key — preserve the original
  // failure mode (mnemonicToSeedSync throws "Invalid mnemonic").
  return mnemonicToSeedSync(secret);
}

/** Decode an `nsec1…` or 64-char hex secret to its 32 raw private-key bytes. */
function rootKeyBytes(secret: string): Uint8Array | null {
  if (secret.startsWith("nsec1")) {
    try {
      const decoded = nip19.decode(secret);
      return decoded.type === "nsec" ? (decoded.data as Uint8Array) : null;
    } catch {
      return null;
    }
  }
  if (/^[0-9a-f]{64}$/i.test(secret)) {
    const bytes = new Uint8Array(32);
    for (let i = 0; i < 32; i++) {
      bytes[i] = parseInt(secret.slice(i * 2, i * 2 + 2), 16);
    }
    return bytes;
  }
  return null;
}
