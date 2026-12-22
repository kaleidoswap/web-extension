/**
 * Wallet cryptography utilities.
 *
 * Uses Argon2id for password-based key derivation and Web Crypto for AES-GCM.
 *
 * Key design:
 *  - Password verification:  Argon2id → 32-byte hash (hex)
 *  - Mnemonic encryption:    separate Argon2id derivation → AES-GCM 256-bit key
 *  - Salt: 16 random bytes, stored as hex in chrome.storage.local
 *  - IV:   12 random bytes per encryption, stored as hex alongside ciphertext
 */

// The production-grade KDF (64 MiB / 3 iterations) takes ~hundreds of ms per
// call, which dominates the unit suite. Lower the cost in the test runner only.
// This override CAN NEVER reach the shipped extension: `process` is undefined in
// the browser bundle, so the guard short-circuits to the production parameters.
const IS_VITEST = typeof process !== "undefined" && process.env?.VITEST === "true";

const ARGON2_ITERATIONS = IS_VITEST ? 1 : 3;
const ARGON2_MEMORY_KIB = IS_VITEST ? 8 : 64 * 1024;
const ARGON2_PARALLELISM = 1;
const ARGON2_AES_KEY_LEN = 32;
const ARGON2_HASH_LEN = 32;

const ENCRYPTION_PURPOSE = new Uint8Array([0x01]);
const PASSWORD_PURPOSE = new Uint8Array([0x02]);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function base64Encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function base64Decode(str: string): Uint8Array {
  return Uint8Array.from(atob(str), (c) => c.charCodeAt(0));
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

async function deriveArgon2(
  password: string,
  saltHex: string,
  purpose: Uint8Array,
  dkLen: number,
): Promise<Uint8Array> {
  const passwordBytes = new TextEncoder().encode(password);
  const saltBytes = hexToBytes(saltHex);
  const scopedSalt = concatBytes(saltBytes, purpose);
  // Load the KDF only when a password operation needs it. The service-worker
  // build inlines this import (splitting is disabled there).
  const { argon2id } = await import("./argon2");
  const hash = await argon2id({
    password: passwordBytes,
    salt: scopedSalt,
    iterations: ARGON2_ITERATIONS,
    memorySize: ARGON2_MEMORY_KIB,
    parallelism: ARGON2_PARALLELISM,
    hashLength: dkLen,
    outputType: "binary",
  });
  return hash;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Generate a random 16-byte salt. Returns hex string for storage. */
export function generateSalt(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

/**
 * Derive an AES-GCM-256 key from a password + salt via Argon2id.
 * Used for mnemonic encryption/decryption.
 */
export async function deriveEncryptionKey(password: string, saltHex: string): Promise<CryptoKey> {
  const keyMaterial = await deriveArgon2(password, saltHex, ENCRYPTION_PURPOSE, ARGON2_AES_KEY_LEN);
  return crypto.subtle.importKey("raw", new Uint8Array(keyMaterial), "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

/**
 * Derive an Argon2id hash from password + salt for password verification.
 * Uses a separate purpose byte to keep it distinct from encryption derivation.
 */
export async function derivePasswordHash(password: string, saltHex: string): Promise<string> {
  const hash = await deriveArgon2(password, saltHex, PASSWORD_PURPOSE, ARGON2_HASH_LEN);
  return bytesToHex(hash);
}

/**
 * Constant-time comparison of two equal-length hex strings. Decodes both to
 * bytes first so the inner loop XORs raw bytes — string `charCodeAt` walks
 * UTF-16 code units which engines may shortcut on length / index optimisations,
 * undermining the constant-time guarantee on a hot path.
 */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const aBytes = hexToBytes(a);
  const bBytes = hexToBytes(b);
  if (aBytes.length !== bBytes.length) return false;
  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0;
}

/** Verify a password against a stored Argon2id hash + salt. */
export async function verifyPasswordArgon2(
  password: string,
  storedHash: string,
  saltHex: string,
): Promise<boolean> {
  const derived = await derivePasswordHash(password, saltHex);
  return timingSafeEqual(derived, storedHash);
}

export interface EncryptedPayload {
  iv: string; // hex-encoded 12-byte IV
  ciphertext: string; // base64-encoded ciphertext
}

/**
 * Encrypt a plaintext string with an AES-GCM key.
 * A fresh random IV is generated for each call.
 */
export async function encryptData(plaintext: string, key: CryptoKey): Promise<EncryptedPayload> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);

  const encoder = new TextEncoder();
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv.buffer as ArrayBuffer },
    key,
    encoder.encode(plaintext),
  );

  return {
    iv: bytesToHex(iv),
    ciphertext: base64Encode(new Uint8Array(encrypted)),
  };
}

/**
 * Decrypt an AES-GCM ciphertext back to plaintext.
 */
export async function decryptData(payload: EncryptedPayload, key: CryptoKey): Promise<string> {
  const ivBytes = hexToBytes(payload.iv);
  const ciphertextBytes = base64Decode(payload.ciphertext);
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: ivBytes.buffer as ArrayBuffer },
    key,
    ciphertextBytes.buffer as ArrayBuffer,
  );
  return new TextDecoder().decode(decrypted);
}

/**
 * Deterministic fingerprint of a BIP-39 mnemonic — `sha256(normalized)`.
 *
 * Used to verify that a mnemonic handed to the background via
 * WALLET_UNLOCK_SESSION matches the one this wallet was initialised with.
 * The fingerprint is one-way; brute-forcing back to the mnemonic is
 * computationally infeasible, so it's safe to store in chrome.storage.local
 * alongside the encrypted blob.
 */
export async function computeMnemonicFingerprint(mnemonic: string): Promise<string> {
  const normalized = mnemonic.trim().toLowerCase().replace(/\s+/g, " ");
  const bytes = new TextEncoder().encode(normalized);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
