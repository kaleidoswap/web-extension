/**
 * Encrypted-at-rest store for the RGB node JWT.
 *
 * The credential is persisted as AES-GCM ciphertext only — never plaintext.
 * The key is derived (Argon2id) from the master mnemonic, which is in memory
 * whenever the wallet is unlocked, so call sites stay password-free while the
 * credential remains gated behind the wallet's secret.
 *
 * Storage layout:
 *  - SAVED_JWT_ENCRYPTED: JSON { iv, ciphertext }
 *  - SAVED_JWT_SALT:      hex salt for key derivation
 *  - SAVED_JWT:           legacy plaintext — read-only, migrated then purged
 */

import { log } from "@/lib/log";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import {
  deriveEncryptionKey,
  encryptData,
  decryptData,
  generateSalt,
  type EncryptedPayload,
} from "@/lib/wallet/crypto";

export interface PreparedEncryptedCredential {
  encryptedJson: string;
  salt: string;
}

export interface LightningLndCredentials {
  baseUrl: string;
  macaroon: string;
}

/** Build an encrypted payload without mutating storage (for batched transactions). */
export async function prepareEncryptedCredential(
  value: string,
  mnemonic: string,
): Promise<PreparedEncryptedCredential> {
  const salt = generateSalt();
  const key = await deriveEncryptionKey(mnemonic, salt);
  const encrypted = await encryptData(value, key);
  return { encryptedJson: JSON.stringify(encrypted), salt };
}

function normalizeNodeUrl(nodeUrl: string): string {
  return nodeUrl.trim().replace(/\/$/, "");
}

export async function saveEncryptedJwt(
  jwt: string,
  mnemonic: string,
  nodeUrl?: string,
): Promise<void> {
  if (!jwt) {
    await clearEncryptedJwt();
    return;
  }
  const prepared = await prepareEncryptedCredential(jwt, mnemonic);
  await chrome.storage.local.set({
    [STORAGE_KEYS.SAVED_JWT_ENCRYPTED]: prepared.encryptedJson,
    [STORAGE_KEYS.SAVED_JWT_SALT]: prepared.salt,
    ...(nodeUrl ? { [STORAGE_KEYS.SAVED_JWT_NODE_URL]: normalizeNodeUrl(nodeUrl) } : {}),
  });
  // The encrypted form is now authoritative; drop any legacy plaintext copy.
  await chrome.storage.local.remove(
    nodeUrl ? STORAGE_KEYS.SAVED_JWT : [STORAGE_KEYS.SAVED_JWT, STORAGE_KEYS.SAVED_JWT_NODE_URL],
  );
}

export async function clearEncryptedJwt(): Promise<void> {
  await chrome.storage.local.remove([
    STORAGE_KEYS.SAVED_JWT_ENCRYPTED,
    STORAGE_KEYS.SAVED_JWT_SALT,
    STORAGE_KEYS.SAVED_JWT_NODE_URL,
    STORAGE_KEYS.SAVED_JWT,
  ]);
}

/**
 * Returns the decrypted JWT, or "" when none is configured. Returns "" on
 * decryption failure (e.g. mnemonic mismatch) rather than throwing — the
 * caller treats that as "no credential" instead of breaking the unlock flow.
 */
export async function loadDecryptedJwt(mnemonic: string): Promise<string> {
  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.SAVED_JWT_ENCRYPTED,
    STORAGE_KEYS.SAVED_JWT_SALT,
    STORAGE_KEYS.SAVED_JWT,
  ]);

  const encryptedJson = stored[STORAGE_KEYS.SAVED_JWT_ENCRYPTED] as string | undefined;
  const salt = stored[STORAGE_KEYS.SAVED_JWT_SALT] as string | undefined;

  if (encryptedJson && salt) {
    try {
      const key = await deriveEncryptionKey(mnemonic, salt);
      return await decryptData(JSON.parse(encryptedJson) as EncryptedPayload, key);
    } catch (err) {
      log.warn("[CredentialStore] Failed to decrypt RGB JWT:", (err as Error)?.message ?? err);
      return "";
    }
  }

  // Lazy migration from the legacy plaintext key: re-encrypt then return.
  const legacy = stored[STORAGE_KEYS.SAVED_JWT] as string | undefined;
  if (legacy) {
    try {
      await saveEncryptedJwt(legacy, mnemonic);
    } catch (err) {
      log.warn("[CredentialStore] Failed to migrate legacy JWT:", (err as Error)?.message ?? err);
    }
    return legacy;
  }

  return "";
}

/** Decrypt a node credential only when its persisted owner URL matches. */
export async function loadDecryptedJwtForNode(mnemonic: string, nodeUrl: string): Promise<string> {
  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.SAVED_JWT_ENCRYPTED,
    STORAGE_KEYS.SAVED_JWT_SALT,
    STORAGE_KEYS.SAVED_JWT,
    STORAGE_KEYS.SAVED_JWT_NODE_URL,
    STORAGE_KEYS.SAVED_NODE_URL,
  ]);
  const requestedUrl = normalizeNodeUrl(nodeUrl);
  const ownerUrl = normalizeNodeUrl(
    String(stored[STORAGE_KEYS.SAVED_JWT_NODE_URL] ?? stored[STORAGE_KEYS.SAVED_NODE_URL] ?? ""),
  );
  if (!ownerUrl || ownerUrl !== requestedUrl) return "";

  const encryptedJson = stored[STORAGE_KEYS.SAVED_JWT_ENCRYPTED] as string | undefined;
  const salt = stored[STORAGE_KEYS.SAVED_JWT_SALT] as string | undefined;
  if (encryptedJson && salt) {
    try {
      const key = await deriveEncryptionKey(mnemonic, salt);
      return await decryptData(JSON.parse(encryptedJson) as EncryptedPayload, key);
    } catch (err) {
      log.warn("[CredentialStore] Failed to decrypt RGB JWT:", (err as Error)?.message ?? err);
      return "";
    }
  }

  const legacy = stored[STORAGE_KEYS.SAVED_JWT] as string | undefined;
  // URL-bound callers perform migration in their enclosing storage transaction
  // so a failed encryption/readback cannot consume the recovery source here.
  return legacy ?? "";
}

// ---------------------------------------------------------------------------
// RLN-over-NWC connection string — same encrypted-at-rest scheme as the JWT.
// The `nostr+walletconnect://` URI carries the client secret, so it is wallet
// credential material and is never written in plaintext. There is no legacy
// plaintext key to migrate (this path is new).
// ---------------------------------------------------------------------------

export async function saveEncryptedNwcUri(uri: string, mnemonic: string): Promise<void> {
  if (!uri) {
    await clearEncryptedNwcUri();
    return;
  }
  const prepared = await prepareEncryptedCredential(uri, mnemonic);
  await chrome.storage.local.set({
    [STORAGE_KEYS.SAVED_NWC_URI_ENCRYPTED]: prepared.encryptedJson,
    [STORAGE_KEYS.SAVED_NWC_URI_SALT]: prepared.salt,
  });
}

export async function clearEncryptedNwcUri(): Promise<void> {
  await chrome.storage.local.remove([
    STORAGE_KEYS.SAVED_NWC_URI_ENCRYPTED,
    STORAGE_KEYS.SAVED_NWC_URI_SALT,
  ]);
}

/**
 * Returns the decrypted NWC URI, or "" when none is configured. Returns ""
 * on decryption failure (e.g. mnemonic mismatch) rather than throwing, so a
 * locked/seed-mismatched wallet degrades to "not configured" instead of
 * breaking the unlock/restore flow.
 */
export async function loadDecryptedNwcUri(mnemonic: string): Promise<string> {
  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.SAVED_NWC_URI_ENCRYPTED,
    STORAGE_KEYS.SAVED_NWC_URI_SALT,
  ]);

  const encryptedJson = stored[STORAGE_KEYS.SAVED_NWC_URI_ENCRYPTED] as string | undefined;
  const salt = stored[STORAGE_KEYS.SAVED_NWC_URI_SALT] as string | undefined;

  if (!encryptedJson || !salt) return "";

  try {
    const key = await deriveEncryptionKey(mnemonic, salt);
    return await decryptData(JSON.parse(encryptedJson) as EncryptedPayload, key);
  } catch (err) {
    log.warn("[CredentialStore] Failed to decrypt RLN NWC URI:", (err as Error)?.message ?? err);
    return "";
  }
}

// ---------------------------------------------------------------------------
// External Lightning over NWC. This has its own isolated credential
// slot so configuring an external Lightning wallet cannot overwrite the RLN
// transport URI above. Encryption and key derivation stay centralized here.
// ---------------------------------------------------------------------------

export async function saveEncryptedLightningNwcUri(uri: string, mnemonic: string): Promise<void> {
  if (!uri) {
    await clearEncryptedLightningNwcUri();
    return;
  }
  const prepared = await prepareEncryptedCredential(uri, mnemonic);
  await chrome.storage.local.set({
    [STORAGE_KEYS.LIGHTNING_NWC_URI_ENCRYPTED]: prepared.encryptedJson,
    [STORAGE_KEYS.LIGHTNING_NWC_URI_SALT]: prepared.salt,
  });
}

export async function clearEncryptedLightningNwcUri(): Promise<void> {
  await chrome.storage.local.remove([
    STORAGE_KEYS.LIGHTNING_NWC_URI_ENCRYPTED,
    STORAGE_KEYS.LIGHTNING_NWC_URI_SALT,
  ]);
}

export async function loadDecryptedLightningNwcUri(mnemonic: string): Promise<string> {
  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.LIGHTNING_NWC_URI_ENCRYPTED,
    STORAGE_KEYS.LIGHTNING_NWC_URI_SALT,
  ]);
  const encryptedJson = stored[STORAGE_KEYS.LIGHTNING_NWC_URI_ENCRYPTED] as string | undefined;
  const salt = stored[STORAGE_KEYS.LIGHTNING_NWC_URI_SALT] as string | undefined;
  if (!encryptedJson || !salt) return "";

  try {
    const key = await deriveEncryptionKey(mnemonic, salt);
    return await decryptData(JSON.parse(encryptedJson) as EncryptedPayload, key);
  } catch (err) {
    log.warn(
      "[CredentialStore] Failed to decrypt Lightning credential:",
      (err as Error)?.message ?? err,
    );
    return "";
  }
}

export async function saveEncryptedLightningLndCredentials(
  credentials: LightningLndCredentials | null,
  mnemonic: string,
): Promise<void> {
  if (!credentials) {
    await clearEncryptedLightningLndCredentials();
    return;
  }

  const prepared = await prepareEncryptedCredential(JSON.stringify(credentials), mnemonic);
  await chrome.storage.local.set({
    [STORAGE_KEYS.LIGHTNING_LND_CREDENTIALS_ENCRYPTED]: prepared.encryptedJson,
    [STORAGE_KEYS.LIGHTNING_LND_CREDENTIALS_SALT]: prepared.salt,
  });
}

export async function clearEncryptedLightningLndCredentials(): Promise<void> {
  await chrome.storage.local.remove([
    STORAGE_KEYS.LIGHTNING_LND_CREDENTIALS_ENCRYPTED,
    STORAGE_KEYS.LIGHTNING_LND_CREDENTIALS_SALT,
  ]);
}

export async function loadDecryptedLightningLndCredentials(
  mnemonic: string,
): Promise<LightningLndCredentials | null> {
  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.LIGHTNING_LND_CREDENTIALS_ENCRYPTED,
    STORAGE_KEYS.LIGHTNING_LND_CREDENTIALS_SALT,
  ]);
  const encryptedJson = stored[STORAGE_KEYS.LIGHTNING_LND_CREDENTIALS_ENCRYPTED] as
    string | undefined;
  const salt = stored[STORAGE_KEYS.LIGHTNING_LND_CREDENTIALS_SALT] as string | undefined;
  if (!encryptedJson || !salt) return null;

  try {
    const key = await deriveEncryptionKey(mnemonic, salt);
    const decrypted = await decryptData(JSON.parse(encryptedJson) as EncryptedPayload, key);
    const parsed = JSON.parse(decrypted) as Partial<LightningLndCredentials>;
    if (typeof parsed.baseUrl !== "string" || typeof parsed.macaroon !== "string") {
      return null;
    }
    return {
      baseUrl: parsed.baseUrl,
      macaroon: parsed.macaroon,
    };
  } catch (err) {
    log.warn(
      "[CredentialStore] Failed to decrypt Lightning LND credential:",
      (err as Error)?.message ?? err,
    );
    return null;
  }
}

// ---------------------------------------------------------------------------
// Partner organization API key (swap attribution).
//
// The key identifies the organization that created a swap. It cannot move
// funds. Store it encrypted and expose only its public identifier to the UI.
//
// Bound to the maker URL it was configured against, like the JWT is bound to
// its node: the SDK sends the key to exactly one origin, and re-pointing the
// maker must not silently hand the new one someone else's key.
// ---------------------------------------------------------------------------

export async function saveEncryptedPartnerApiKey(
  apiKey: string,
  mnemonic: string,
  makerUrl: string,
): Promise<void> {
  if (!apiKey) {
    await clearEncryptedPartnerApiKey();
    return;
  }
  const prepared = await prepareEncryptedCredential(apiKey, mnemonic);
  await chrome.storage.local.set({
    [STORAGE_KEYS.PARTNER_API_KEY_ENCRYPTED]: prepared.encryptedJson,
    [STORAGE_KEYS.PARTNER_API_KEY_SALT]: prepared.salt,
    [STORAGE_KEYS.PARTNER_API_KEY_MAKER_URL]: normalizeNodeUrl(makerUrl),
  });
}

export async function clearEncryptedPartnerApiKey(): Promise<void> {
  await chrome.storage.local.remove([
    STORAGE_KEYS.PARTNER_API_KEY_ENCRYPTED,
    STORAGE_KEYS.PARTNER_API_KEY_SALT,
    STORAGE_KEYS.PARTNER_API_KEY_MAKER_URL,
  ]);
}

/**
 * The decrypted partner key for `makerUrl`, or "" when none is configured for
 * that maker. Returns "" on a decryption failure (seed mismatch, locked
 * wallet) rather than throwing: an absent attribution key must degrade to an
 * unattributed swap, never to a broken swap panel.
 */
export async function loadDecryptedPartnerApiKey(
  mnemonic: string,
  makerUrl: string,
): Promise<string> {
  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.PARTNER_API_KEY_ENCRYPTED,
    STORAGE_KEYS.PARTNER_API_KEY_SALT,
    STORAGE_KEYS.PARTNER_API_KEY_MAKER_URL,
  ]);

  const ownerUrl = normalizeNodeUrl(String(stored[STORAGE_KEYS.PARTNER_API_KEY_MAKER_URL] ?? ""));
  if (!ownerUrl || ownerUrl !== normalizeNodeUrl(makerUrl)) return "";

  const encryptedJson = stored[STORAGE_KEYS.PARTNER_API_KEY_ENCRYPTED] as string | undefined;
  const salt = stored[STORAGE_KEYS.PARTNER_API_KEY_SALT] as string | undefined;
  if (!encryptedJson || !salt) return "";

  try {
    const key = await deriveEncryptionKey(mnemonic, salt);
    return await decryptData(JSON.parse(encryptedJson) as EncryptedPayload, key);
  } catch (err) {
    log.warn(
      "[CredentialStore] Failed to decrypt partner API key:",
      (err as Error)?.message ?? err,
    );
    return "";
  }
}
