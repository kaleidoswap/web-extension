import { describe, it, expect, beforeEach } from "vitest";
import { clearStorage, seedStorage } from "./setup";
import {
  saveEncryptedJwt,
  loadDecryptedJwt,
  loadDecryptedJwtForNode,
  clearEncryptedJwt,
  saveEncryptedNwcUri,
  loadDecryptedNwcUri,
  clearEncryptedNwcUri,
  saveEncryptedLightningNwcUri,
  loadDecryptedLightningNwcUri,
  clearEncryptedLightningNwcUri,
  saveEncryptedLightningLndCredentials,
  loadDecryptedLightningLndCredentials,
  clearEncryptedLightningLndCredentials,
} from "@/lib/wallet/credential-store";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

// Argon2id key derivation (64 MiB) is slow — give each test headroom.
const TIMEOUT = 30_000;

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const JWT = "biscuit-token-eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig";
const NWC_URI =
  "nostr+walletconnect://b889ff5b1513b641e2a139f661a661364979c5beee91842f8f0ef42ab558e9d4?relay=wss%3A%2F%2Frelay.kaleidoswap.com&secret=71a8c14c1628aa9c14a3c4a02b3d2a7b9f1c0e5d6a7b8c9d0e1f2a3b4c5d6e7f";
const LND_CREDENTIALS = {
  baseUrl: "https://lnd.kaleidoswap.test:8080",
  macaroon:
    "0201036c6e6402f801030a10e5ddfbf1a8fa0e7d0102030405060708120d6f6666636861696e3a726561641a0d6f6666636861696e3a7772697465220b696e666f3a726561642a0d696e766f696365733a72656164320e696e766f696365733a7772697465",
} as const;

describe("credential-store", () => {
  beforeEach(() => {
    clearStorage();
  });

  it(
    "round-trips encrypt -> store -> decrypt",
    async () => {
      await saveEncryptedJwt(JWT, MNEMONIC);
      const out = await loadDecryptedJwt(MNEMONIC);
      expect(out).toBe(JWT);
    },
    TIMEOUT,
  );

  it(
    "never returns an encrypted node token for a different node URL",
    async () => {
      await saveEncryptedJwt(JWT, MNEMONIC, "https://node-a.example");

      expect(await loadDecryptedJwtForNode(MNEMONIC, "https://node-a.example")).toBe(JWT);
      expect(await loadDecryptedJwtForNode(MNEMONIC, "https://node-b.example")).toBe("");
    },
    TIMEOUT,
  );

  it(
    "persists the credential as ciphertext only — never plaintext",
    async () => {
      await saveEncryptedJwt(JWT, MNEMONIC);
      const stored = await chrome.storage.local.get([
        STORAGE_KEYS.SAVED_JWT_ENCRYPTED,
        STORAGE_KEYS.SAVED_JWT_SALT,
        STORAGE_KEYS.SAVED_JWT,
      ]);
      // Legacy plaintext key must be absent.
      expect(stored[STORAGE_KEYS.SAVED_JWT]).toBeUndefined();
      // Encrypted payload + salt present, and the raw JWT must not appear.
      const encryptedJson = stored[STORAGE_KEYS.SAVED_JWT_ENCRYPTED] as string;
      expect(typeof encryptedJson).toBe("string");
      expect(encryptedJson).not.toContain(JWT);
      expect(stored[STORAGE_KEYS.SAVED_JWT_SALT]).toMatch(/^[0-9a-f]{32}$/);
      const payload = JSON.parse(encryptedJson);
      expect(payload.iv).toMatch(/^[0-9a-f]{24}$/);
      expect(typeof payload.ciphertext).toBe("string");
    },
    TIMEOUT,
  );

  it(
    "returns '' when no credential is stored",
    async () => {
      expect(await loadDecryptedJwt(MNEMONIC)).toBe("");
    },
    TIMEOUT,
  );

  it(
    "returns '' (does not throw) when decrypted with the wrong mnemonic",
    async () => {
      await saveEncryptedJwt(JWT, MNEMONIC);
      const wrong = "zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong";
      expect(await loadDecryptedJwt(wrong)).toBe("");
    },
    TIMEOUT,
  );

  it(
    "uses a fresh salt + IV on each save",
    async () => {
      await saveEncryptedJwt(JWT, MNEMONIC);
      const first = await chrome.storage.local.get([
        STORAGE_KEYS.SAVED_JWT_ENCRYPTED,
        STORAGE_KEYS.SAVED_JWT_SALT,
      ]);
      await saveEncryptedJwt(JWT, MNEMONIC);
      const second = await chrome.storage.local.get([
        STORAGE_KEYS.SAVED_JWT_ENCRYPTED,
        STORAGE_KEYS.SAVED_JWT_SALT,
      ]);
      expect(first[STORAGE_KEYS.SAVED_JWT_SALT]).not.toBe(second[STORAGE_KEYS.SAVED_JWT_SALT]);
      expect(first[STORAGE_KEYS.SAVED_JWT_ENCRYPTED]).not.toBe(
        second[STORAGE_KEYS.SAVED_JWT_ENCRYPTED],
      );
      // Still decrypts correctly after re-save.
      expect(await loadDecryptedJwt(MNEMONIC)).toBe(JWT);
    },
    TIMEOUT,
  );

  it(
    "clears all credential keys",
    async () => {
      await saveEncryptedJwt(JWT, MNEMONIC);
      await clearEncryptedJwt();
      const stored = await chrome.storage.local.get([
        STORAGE_KEYS.SAVED_JWT_ENCRYPTED,
        STORAGE_KEYS.SAVED_JWT_SALT,
        STORAGE_KEYS.SAVED_JWT,
      ]);
      expect(stored[STORAGE_KEYS.SAVED_JWT_ENCRYPTED]).toBeUndefined();
      expect(stored[STORAGE_KEYS.SAVED_JWT_SALT]).toBeUndefined();
      expect(stored[STORAGE_KEYS.SAVED_JWT]).toBeUndefined();
      expect(await loadDecryptedJwt(MNEMONIC)).toBe("");
    },
    TIMEOUT,
  );

  it(
    "saving an empty string clears the credential",
    async () => {
      await saveEncryptedJwt(JWT, MNEMONIC);
      await saveEncryptedJwt("", MNEMONIC);
      const stored = await chrome.storage.local.get(STORAGE_KEYS.SAVED_JWT_ENCRYPTED);
      expect(stored[STORAGE_KEYS.SAVED_JWT_ENCRYPTED]).toBeUndefined();
      expect(await loadDecryptedJwt(MNEMONIC)).toBe("");
    },
    TIMEOUT,
  );

  it(
    "migrates a legacy plaintext SAVED_JWT to the encrypted form on first read",
    async () => {
      // Simulate an install written by a pre-encryption build.
      seedStorage({ [STORAGE_KEYS.SAVED_JWT]: JWT });
      const out = await loadDecryptedJwt(MNEMONIC);
      expect(out).toBe(JWT);

      // Plaintext key purged, encrypted form now present.
      const stored = await chrome.storage.local.get([
        STORAGE_KEYS.SAVED_JWT,
        STORAGE_KEYS.SAVED_JWT_ENCRYPTED,
        STORAGE_KEYS.SAVED_JWT_SALT,
      ]);
      expect(stored[STORAGE_KEYS.SAVED_JWT]).toBeUndefined();
      expect(typeof stored[STORAGE_KEYS.SAVED_JWT_ENCRYPTED]).toBe("string");
      expect(stored[STORAGE_KEYS.SAVED_JWT_SALT]).toMatch(/^[0-9a-f]{32}$/);

      // Subsequent reads come from the encrypted form.
      expect(await loadDecryptedJwt(MNEMONIC)).toBe(JWT);
    },
    TIMEOUT,
  );

  it(
    "round-trips a JWT containing unicode and multi-byte characters",
    async () => {
      const unicodeJwt = "tok-café́🔐-مرحبا";
      await saveEncryptedJwt(unicodeJwt, MNEMONIC);
      expect(await loadDecryptedJwt(MNEMONIC)).toBe(unicodeJwt);
    },
    TIMEOUT,
  );
});

describe("credential-store — NWC URI", () => {
  beforeEach(() => {
    clearStorage();
  });

  it(
    "round-trips encrypt -> store -> decrypt",
    async () => {
      await saveEncryptedNwcUri(NWC_URI, MNEMONIC);
      expect(await loadDecryptedNwcUri(MNEMONIC)).toBe(NWC_URI);
    },
    TIMEOUT,
  );

  it(
    "persists the connection string as ciphertext only — never plaintext",
    async () => {
      await saveEncryptedNwcUri(NWC_URI, MNEMONIC);
      const stored = await chrome.storage.local.get([
        STORAGE_KEYS.SAVED_NWC_URI_ENCRYPTED,
        STORAGE_KEYS.SAVED_NWC_URI_SALT,
      ]);
      const encryptedJson = stored[STORAGE_KEYS.SAVED_NWC_URI_ENCRYPTED] as string;
      expect(typeof encryptedJson).toBe("string");
      // The secret in the URI must not appear anywhere in the ciphertext blob.
      expect(encryptedJson).not.toContain("secret=");
      expect(encryptedJson).not.toContain(NWC_URI);
      expect(stored[STORAGE_KEYS.SAVED_NWC_URI_SALT]).toMatch(/^[0-9a-f]{32}$/);
    },
    TIMEOUT,
  );

  it(
    "returns '' when no connection string is stored",
    async () => {
      expect(await loadDecryptedNwcUri(MNEMONIC)).toBe("");
    },
    TIMEOUT,
  );

  it(
    "returns '' (does not throw) when decrypted with the wrong mnemonic",
    async () => {
      await saveEncryptedNwcUri(NWC_URI, MNEMONIC);
      const wrong = "zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong";
      expect(await loadDecryptedNwcUri(wrong)).toBe("");
    },
    TIMEOUT,
  );

  it(
    "clears the connection string keys",
    async () => {
      await saveEncryptedNwcUri(NWC_URI, MNEMONIC);
      await clearEncryptedNwcUri();
      const stored = await chrome.storage.local.get([
        STORAGE_KEYS.SAVED_NWC_URI_ENCRYPTED,
        STORAGE_KEYS.SAVED_NWC_URI_SALT,
      ]);
      expect(stored[STORAGE_KEYS.SAVED_NWC_URI_ENCRYPTED]).toBeUndefined();
      expect(stored[STORAGE_KEYS.SAVED_NWC_URI_SALT]).toBeUndefined();
      expect(await loadDecryptedNwcUri(MNEMONIC)).toBe("");
    },
    TIMEOUT,
  );

  it(
    "saving an empty string clears the connection string",
    async () => {
      await saveEncryptedNwcUri(NWC_URI, MNEMONIC);
      await saveEncryptedNwcUri("", MNEMONIC);
      expect(await loadDecryptedNwcUri(MNEMONIC)).toBe("");
    },
    TIMEOUT,
  );
});

describe("credential-store — Lightning NWC URI", () => {
  beforeEach(() => {
    clearStorage();
  });

  it("keeps the serialized credential keys stable across the product rename", () => {
    expect(STORAGE_KEYS.LIGHTNING_NWC_URI_ENCRYPTED).toBe("vanillaLightningNwcUriEncrypted");
    expect(STORAGE_KEYS.LIGHTNING_NWC_URI_SALT).toBe("vanillaLightningNwcUriSalt");
  });

  it(
    "isolates the Lightning credential and persists ciphertext only",
    async () => {
      const rlnUri = NWC_URI.replace("relay.kaleidoswap.com", "rln.example");
      await saveEncryptedNwcUri(rlnUri, MNEMONIC);
      await saveEncryptedLightningNwcUri(NWC_URI, MNEMONIC);

      expect(await loadDecryptedNwcUri(MNEMONIC)).toBe(rlnUri);
      expect(await loadDecryptedLightningNwcUri(MNEMONIC)).toBe(NWC_URI);

      const stored = await chrome.storage.local.get(null);
      const projection = JSON.stringify(stored);
      expect(projection).not.toContain(NWC_URI);
      expect(projection).not.toContain("secret=");
      expect(stored[STORAGE_KEYS.LIGHTNING_NWC_URI_ENCRYPTED]).toBeTypeOf("string");
      expect(stored[STORAGE_KEYS.LIGHTNING_NWC_URI_SALT]).toMatch(/^[0-9a-f]{32}$/);

      await clearEncryptedLightningNwcUri();
      expect(await loadDecryptedLightningNwcUri(MNEMONIC)).toBe("");
      expect(await loadDecryptedNwcUri(MNEMONIC)).toBe(rlnUri);
    },
    TIMEOUT,
  );
});

describe("credential-store — Lightning LND credentials", () => {
  beforeEach(() => {
    clearStorage();
  });

  it("keeps the serialized credential keys stable for direct LND", () => {
    expect(STORAGE_KEYS.LIGHTNING_LND_CREDENTIALS_ENCRYPTED).toBe(
      "vanillaLightningLndCredentialsEncrypted",
    );
    expect(STORAGE_KEYS.LIGHTNING_LND_CREDENTIALS_SALT).toBe("vanillaLightningLndCredentialsSalt");
  });

  it(
    "isolates the direct LND credential bundle and persists ciphertext only",
    async () => {
      await saveEncryptedLightningNwcUri(NWC_URI, MNEMONIC);
      await saveEncryptedLightningLndCredentials(LND_CREDENTIALS, MNEMONIC);

      expect(await loadDecryptedLightningNwcUri(MNEMONIC)).toBe(NWC_URI);
      expect(await loadDecryptedLightningLndCredentials(MNEMONIC)).toEqual(LND_CREDENTIALS);

      const stored = await chrome.storage.local.get(null);
      const projection = JSON.stringify(stored);
      expect(projection).not.toContain(LND_CREDENTIALS.baseUrl);
      expect(projection).not.toContain(LND_CREDENTIALS.macaroon);
      expect(stored[STORAGE_KEYS.LIGHTNING_LND_CREDENTIALS_ENCRYPTED]).toBeTypeOf("string");
      expect(stored[STORAGE_KEYS.LIGHTNING_LND_CREDENTIALS_SALT]).toMatch(/^[0-9a-f]{32}$/);

      await clearEncryptedLightningLndCredentials();
      expect(await loadDecryptedLightningLndCredentials(MNEMONIC)).toBeNull();
      expect(await loadDecryptedLightningNwcUri(MNEMONIC)).toBe(NWC_URI);
    },
    TIMEOUT,
  );
});
