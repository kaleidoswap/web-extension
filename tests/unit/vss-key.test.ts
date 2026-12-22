import { describe, it, expect } from "vitest";
import { deriveVssSigningKey, buildVssStoreId } from "@/lib/wallet/vss-key";
import { deriveNostrKeysFromMnemonic } from "@/protocols/nostr/nostr";

// A fixed BIP39 test mnemonic (never a real wallet).
const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

describe("deriveVssSigningKey", () => {
  it("derives a valid 32-byte secp256k1 key (64 hex chars) + 33-byte compressed pubkey", () => {
    const { privateKey, publicKey } = deriveVssSigningKey(MNEMONIC);
    expect(privateKey).toMatch(/^[0-9a-f]{64}$/);
    // compressed pubkey: 33 bytes, leading 02/03
    expect(publicKey).toMatch(/^0[23][0-9a-f]{64}$/);
  });

  it("is deterministic for the same mnemonic (so restore reproduces the identity)", () => {
    expect(deriveVssSigningKey(MNEMONIC).privateKey).toBe(deriveVssSigningKey(MNEMONIC).privateKey);
  });

  it("does NOT reuse the Nostr identity key (distinct hardened path)", () => {
    const vss = deriveVssSigningKey(MNEMONIC).privateKey;
    const nostr = deriveNostrKeysFromMnemonic(MNEMONIC).privateKey;
    expect(vss).not.toBe(nostr);
  });
});

describe("buildVssStoreId", () => {
  it("is stable and namespaced per network, lowercasing the network", () => {
    expect(buildVssStoreId("abc123", "MainNet")).toBe("rgb-l1-v2-abc123-mainnet");
  });

  it("keeps Mutinynet on the signet store it was backed up to, and gives the public signet its own", () => {
    expect(buildVssStoreId("abc123", "mutinynet")).toBe("rgb-l1-v2-abc123-signet");
    expect(buildVssStoreId("abc123", "signet")).toBe("rgb-l1-v2-abc123-signet-public");
  });

  it("separates networks for the same wallet", () => {
    expect(buildVssStoreId("abc123", "signet")).not.toBe(buildVssStoreId("abc123", "regtest"));
  });
});
