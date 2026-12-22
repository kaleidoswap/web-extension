/**
 * Imported Nostr identity store.
 *
 * Holds an OPTIONAL user-supplied Nostr secret key (their existing `nsec`),
 * decoupled from the wallet funds seed. When present, it is the active Nostr
 * identity used for all signing; when absent, the identity is derived from the
 * mnemonic via NIP-06 (see resolveActiveNostrKeys).
 *
 * Encryption-at-rest: the secret is wrapped with an AES-GCM key derived from
 * the wallet MNEMONIC via HKDF-SHA256 (the mnemonic is already high-entropy, so
 * a slow password KDF is unnecessary). Binding the wrap key to the mnemonic —
 * rather than the password — lets BOTH password unlock and passkey unlock
 * recover the identity (each recovers the mnemonic first), with no passkey
 * machinery and no secret threaded through the unlock RPC.
 *
 * The imported secret is independent entropy, NOT derivable from the mnemonic;
 * the mnemonic only wraps it. Users are told to back up the nsec separately.
 */

import { chromeStorage } from "@/lib/runtime/chrome-storage";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { decryptData, encryptData, generateSalt, type EncryptedPayload } from "@/lib/wallet/crypto";
import { importNostrPrivateKey } from "@/protocols/nostr/nostr";

const HKDF_INFO = new TextEncoder().encode("kaleidoswap:nostr-identity:v1");

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/** Derive a non-extractable AES-GCM key from the mnemonic + salt via HKDF. */
async function deriveWrapKey(mnemonic: string, saltHex: string): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(mnemonic),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: hexToBytes(saltHex).buffer as ArrayBuffer,
      info: HKDF_INFO.buffer as ArrayBuffer,
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/**
 * Encrypt and persist an imported Nostr identity. The secret may be an `nsec`
 * or 64-char hex; the canonical `nsec` is stored. Throws on an invalid key.
 */
export async function saveImportedNostrIdentity(
  secret: string,
  mnemonic: string,
): Promise<{ npub: string }> {
  const keys = importNostrPrivateKey(secret);
  if (!keys) throw new Error("Invalid Nostr private key. Expected nsec1… or 64-char hex.");

  const salt = generateSalt();
  const wrapKey = await deriveWrapKey(mnemonic, salt);
  const encrypted = await encryptData(keys.nsec, wrapKey);

  await chromeStorage.set({
    [STORAGE_KEYS.NOSTR_IDENTITY_SECRET_ENCRYPTED]: JSON.stringify(encrypted),
    [STORAGE_KEYS.NOSTR_IDENTITY_SALT]: salt,
    [STORAGE_KEYS.NOSTR_IDENTITY_PUBKEY]: keys.npub,
  });
  // Importing a key adds a Nostr account again.
  await clearNostrIdentityRemoved();
  return { npub: keys.npub };
}

/**
 * Load and decrypt the imported Nostr identity secret (canonical nsec), or null
 * if none is stored / decryption fails (wrong mnemonic, corrupt blob).
 */
export async function loadImportedNostrIdentitySecret(mnemonic: string): Promise<string | null> {
  const stored = await chromeStorage.get<Record<string, string>>([
    STORAGE_KEYS.NOSTR_IDENTITY_SECRET_ENCRYPTED,
    STORAGE_KEYS.NOSTR_IDENTITY_SALT,
  ]);
  const encryptedJson = stored[STORAGE_KEYS.NOSTR_IDENTITY_SECRET_ENCRYPTED];
  const salt = stored[STORAGE_KEYS.NOSTR_IDENTITY_SALT];
  if (!encryptedJson || !salt) return null;
  try {
    const wrapKey = await deriveWrapKey(mnemonic, salt);
    return await decryptData(JSON.parse(encryptedJson) as EncryptedPayload, wrapKey);
  } catch {
    return null;
  }
}

/** Remove the imported identity, reverting to the mnemonic-derived NIP-06 key. */
export async function clearImportedNostrIdentity(): Promise<void> {
  await chromeStorage.remove([
    STORAGE_KEYS.NOSTR_IDENTITY_SECRET_ENCRYPTED,
    STORAGE_KEYS.NOSTR_IDENTITY_SALT,
    STORAGE_KEYS.NOSTR_IDENTITY_PUBKEY,
  ]);
}

/** Read the imported identity's npub (non-sensitive) without the mnemonic. */
export async function getImportedNostrIdentityPubkey(): Promise<string | null> {
  const stored = await chromeStorage.get<Record<string, string>>([
    STORAGE_KEYS.NOSTR_IDENTITY_PUBKEY,
  ]);
  return stored[STORAGE_KEYS.NOSTR_IDENTITY_PUBKEY] ?? null;
}

/** Whether an imported identity exists (cheap; reads the pubkey marker). */
export async function hasImportedNostrIdentity(): Promise<boolean> {
  return (await getImportedNostrIdentityPubkey()) !== null;
}

/**
 * "Remove Nostr Account": drop any imported identity and record that the
 * wallet has no Nostr account, so the background stops signing (NIP-07,
 * NIP-46, zap requests) and unlock does not bring the derived key back.
 */
export async function removeNostrIdentity(): Promise<void> {
  await chromeStorage.set({ [STORAGE_KEYS.NOSTR_IDENTITY_REMOVED]: true });
  await clearImportedNostrIdentity();
}

/** Undo removeNostrIdentity: the user added a Nostr account again. */
export async function clearNostrIdentityRemoved(): Promise<void> {
  await chromeStorage.remove([STORAGE_KEYS.NOSTR_IDENTITY_REMOVED]);
}

/** Whether the user removed their Nostr account and has not added one since. */
export async function isNostrIdentityRemoved(): Promise<boolean> {
  const stored = await chromeStorage.get<Record<string, unknown>>([
    STORAGE_KEYS.NOSTR_IDENTITY_REMOVED,
  ]);
  return stored[STORAGE_KEYS.NOSTR_IDENTITY_REMOVED] === true;
}
