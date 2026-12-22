import { describe, expect, it } from "vitest";
import { schnorr } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import {
  importNostrPrivateKey,
  resolveSchnorrDigest,
  signSchnorrDigest,
} from "@/protocols/nostr/nostr";

// Deterministic test key (valid secp256k1 scalar).
const KEY = importNostrPrivateKey("1".repeat(63) + "2")!;

describe("resolveSchnorrDigest", () => {
  it("returns the pre-hashed digest verbatim for signSchnorr(sigHash)", () => {
    const sigHash = "00".repeat(31) + "01";
    expect(bytesToHex(resolveSchnorrDigest({ sigHash }))).toBe(sigHash);
  });

  it("SHA-256s the message for hashAndSignSchnorr(message)", () => {
    const message = "hello kaleido";
    const expected = sha256(new TextEncoder().encode(message));
    expect(bytesToHex(resolveSchnorrDigest({ message }))).toBe(bytesToHex(expected));
  });

  it("prefers sigHash when both are supplied", () => {
    const sigHash = "ab".repeat(32);
    expect(bytesToHex(resolveSchnorrDigest({ sigHash, message: "ignored" }))).toBe(sigHash);
  });

  it("treats a missing message as the empty string", () => {
    const expected = sha256(new TextEncoder().encode(""));
    expect(bytesToHex(resolveSchnorrDigest({}))).toBe(bytesToHex(expected));
  });
});

describe("signSchnorrDigest", () => {
  it("produces a 64-byte signature that verifies against the pubkey", () => {
    const digest = resolveSchnorrDigest({ message: "prove it" });
    const sig = signSchnorrDigest(digest, KEY.privateKey);
    expect(sig).toHaveLength(128); // 64 bytes hex
    expect(schnorr.verify(hexToBytes(sig), digest, hexToBytes(KEY.publicKey))).toBe(true);
  });

  it("verifies a pre-hashed (signSchnorr) path end to end", () => {
    const sigHash = "12".repeat(32);
    const digest = resolveSchnorrDigest({ sigHash });
    const sig = signSchnorrDigest(digest, KEY.privateKey);
    expect(schnorr.verify(hexToBytes(sig), hexToBytes(sigHash), hexToBytes(KEY.publicKey))).toBe(true);
  });

  it("does not verify against a different message", () => {
    const sig = signSchnorrDigest(resolveSchnorrDigest({ message: "a" }), KEY.privateKey);
    const other = resolveSchnorrDigest({ message: "b" });
    expect(schnorr.verify(hexToBytes(sig), other, hexToBytes(KEY.publicKey))).toBe(false);
  });
});
