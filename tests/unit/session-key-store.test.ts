import "fake-indexeddb/auto";
import { describe, it, expect } from "vitest";
import {
  SESSION_WRAP_KEY_ID,
  deleteKey,
  generateSessionWrapKey,
  getKey,
  putKey,
} from "@/lib/wallet/session-key-store";

describe("session-key-store", () => {
  it("generates a non-extractable AES-GCM key", async () => {
    const key = await generateSessionWrapKey();
    expect(key.extractable).toBe(false);
    expect(key.algorithm.name).toBe("AES-GCM");
    // A non-extractable key cannot be exported to raw bytes.
    await expect(crypto.subtle.exportKey("raw", key)).rejects.toBeTruthy();
  });

  it("round-trips a CryptoKey through IndexedDB and keeps it usable + non-extractable", async () => {
    const key = await generateSessionWrapKey();
    await putKey(SESSION_WRAP_KEY_ID, key);

    const loaded = await getKey(SESSION_WRAP_KEY_ID);
    expect(loaded).not.toBeNull();
    expect(loaded!.extractable).toBe(false);

    // Encrypt with the original, decrypt with the loaded copy → still usable.
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      new TextEncoder().encode("secret"),
    );
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, loaded!, ct);
    expect(new TextDecoder().decode(pt)).toBe("secret");
  });

  it("returns null for a missing key and after delete", async () => {
    expect(await getKey("does-not-exist")).toBeNull();
    const key = await generateSessionWrapKey();
    await putKey("tmp", key);
    await deleteKey("tmp");
    expect(await getKey("tmp")).toBeNull();
  });
});
