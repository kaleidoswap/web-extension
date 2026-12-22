import { beforeEach, describe, expect, it } from "vitest";
import { generateMnemonic, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { clearStorage } from "./setup";
import {
  deriveNostrKeysFromMnemonic,
  importNostrPrivateKey,
  resolveActiveNostrKeys,
} from "@/protocols/nostr/nostr";
import {
  clearImportedNostrIdentity,
  clearNostrIdentityRemoved,
  getImportedNostrIdentityPubkey,
  isNostrIdentityRemoved,
  loadImportedNostrIdentitySecret,
  removeNostrIdentity,
  saveImportedNostrIdentity,
} from "@/protocols/nostr/identity-store";

// Fixed test vectors.
const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const IMPORTED_HEX = "1".repeat(63) + "2"; // 64-char hex, valid secp256k1 scalar
const IMPORTED = importNostrPrivateKey(IMPORTED_HEX)!;

describe("resolveActiveNostrKeys", () => {
  it("uses the imported identity when present", () => {
    const keys = resolveActiveNostrKeys({
      mnemonic: MNEMONIC,
      importedIdentitySecret: IMPORTED.nsec,
    });
    expect(keys.npub).toBe(IMPORTED.npub);
    expect(keys.privateKey).toBe(IMPORTED.privateKey);
  });

  it("derives via NIP-06 from the mnemonic when no identity is imported", () => {
    const derived = deriveNostrKeysFromMnemonic(MNEMONIC);
    const keys = resolveActiveNostrKeys({ mnemonic: MNEMONIC, importedIdentitySecret: null });
    expect(keys.npub).toBe(derived.npub);
  });

  it("imports directly for a legacy nsec-rooted wallet secret", () => {
    const keys = resolveActiveNostrKeys({ mnemonic: IMPORTED.nsec });
    expect(keys.npub).toBe(IMPORTED.npub);
  });
});

describe("BIP-39 root generation", () => {
  it("produces a valid 12-word phrase (not an nsec)", () => {
    const phrase = generateMnemonic(wordlist, 128);
    expect(phrase.split(" ")).toHaveLength(12);
    expect(validateMnemonic(phrase, wordlist)).toBe(true);
    expect(phrase.startsWith("nsec")).toBe(false);
  });
});

describe("imported Nostr identity store", () => {
  beforeEach(() => clearStorage());

  it("round-trips: save then load returns the canonical nsec", async () => {
    const { npub } = await saveImportedNostrIdentity(IMPORTED.nsec, MNEMONIC);
    expect(npub).toBe(IMPORTED.npub);
    expect(await getImportedNostrIdentityPubkey()).toBe(IMPORTED.npub);
    expect(await loadImportedNostrIdentitySecret(MNEMONIC)).toBe(IMPORTED.nsec);
  });

  it("accepts a hex secret and stores the canonical nsec", async () => {
    await saveImportedNostrIdentity(IMPORTED_HEX, MNEMONIC);
    expect(await loadImportedNostrIdentitySecret(MNEMONIC)).toBe(IMPORTED.nsec);
  });

  it("returns null when decrypting with the wrong mnemonic", async () => {
    await saveImportedNostrIdentity(IMPORTED.nsec, MNEMONIC);
    const wrong = "zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong";
    expect(await loadImportedNostrIdentitySecret(wrong)).toBeNull();
  });

  it("throws on an invalid secret", async () => {
    await expect(saveImportedNostrIdentity("not-a-key", MNEMONIC)).rejects.toThrow();
  });

  it("clear removes all identity keys", async () => {
    await saveImportedNostrIdentity(IMPORTED.nsec, MNEMONIC);
    await clearImportedNostrIdentity();
    expect(await getImportedNostrIdentityPubkey()).toBeNull();
    expect(await loadImportedNostrIdentitySecret(MNEMONIC)).toBeNull();
  });

  it("Remove Nostr Account drops the imported key and stays removed", async () => {
    await saveImportedNostrIdentity(IMPORTED.nsec, MNEMONIC);
    await removeNostrIdentity();
    expect(await isNostrIdentityRemoved()).toBe(true);
    expect(await loadImportedNostrIdentitySecret(MNEMONIC)).toBeNull();
    // Reverting to the derived key does not undo a removal by itself.
    await clearImportedNostrIdentity();
    expect(await isNostrIdentityRemoved()).toBe(true);
  });

  it("adding a Nostr account again ends the removal", async () => {
    await removeNostrIdentity();
    await saveImportedNostrIdentity(IMPORTED.nsec, MNEMONIC);
    expect(await isNostrIdentityRemoved()).toBe(false);

    await removeNostrIdentity();
    await clearNostrIdentityRemoved();
    expect(await isNostrIdentityRemoved()).toBe(false);
  });
});
