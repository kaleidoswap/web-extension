import { describe, expect, it } from "vitest";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

describe("STORAGE_KEYS registry", () => {
  it("every key maps to a unique literal value (no internal collisions)", () => {
    const values = Object.values(STORAGE_KEYS);
    const unique = new Set(values);
    // If this fails, two `STORAGE_KEYS.*` names point at the same underlying
    // chrome.storage entry — the second write silently clobbers the first.
    // The audit in docs/security/storage-isolation.md depends on this
    // invariant; fix the duplicate before merging.
    expect(unique.size).toBe(values.length);
  });

  it("every storage value is a non-empty string", () => {
    // Catch the case where a future contributor accidentally redeclares a
    // key as a number, symbol, or undefined — chrome.storage would happily
    // accept it, but our type-narrowing assumes string keys.
    for (const [name, value] of Object.entries(STORAGE_KEYS)) {
      expect(typeof value, `${name} should be a string`).toBe("string");
      expect((value as string).length, `${name} should be non-empty`).toBeGreaterThan(0);
    }
  });

  it("keys use safe characters (no spaces / dots / slashes that could confuse a serializer)", () => {
    // chrome.storage keys are free-form, but introducing a separator could
    // shadow another key after a round-trip through a future nested-path
    // helper. The registry uses camelCase for legacy keys and snake_case
    // for newer (post-2026-04) entries — both are fine. What we reject is
    // anything with whitespace, dots, slashes, or quotes.
    for (const [name, value] of Object.entries(STORAGE_KEYS)) {
      const s = value as string;
      expect(s, `${name} should not contain whitespace`).not.toMatch(/\s/);
      expect(s, `${name} should not contain . / \\ or quotes`).not.toMatch(/[./\\'"]/);
    }
  });

  it("the canonical security-sensitive keys are present in the registry", () => {
    // Sanity-check the set referenced by docs/security/storage-isolation.md.
    // If one of these gets renamed, re-read the audit before merging.
    const required = [
      "MASTER_MNEMONIC_ENCRYPTED",
      "MASTER_MNEMONIC_SALT",
      "MASTER_MNEMONIC_FINGERPRINT",
      "PASSWORD_HASH",
      "PASSWORD_SALT",
    ];
    for (const k of required) {
      expect(STORAGE_KEYS).toHaveProperty(k);
    }
    // SESSION_MNEMONIC is intentionally NOT in STORAGE_KEYS — it's a
    // chrome.storage.session-scoped key defined inline in
    // src/background/session.ts. The audit notes this distinction.
    expect(STORAGE_KEYS).not.toHaveProperty("SESSION_MNEMONIC");
  });
});
