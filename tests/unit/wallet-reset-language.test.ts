import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearStorage, seedSessionStorage, seedStorage } from "./setup";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearWalletStorage } from "@/lib/wallet/clear-wallet-storage";
import { i18n, onStoredLanguageChanged, setI18nLanguage } from "@/i18n";
import { useWalletStore } from "@/store/wallet-store";

beforeEach(async () => {
  clearStorage();
  await setI18nLanguage("en");
});

describe("clearWalletStorage", () => {
  it("clears both storage areas and keeps the language", async () => {
    seedStorage({
      [STORAGE_KEYS.PASSWORD_HASH]: "old-wallet-password-hash",
      [STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT]: "old-wallet-fingerprint",
      [STORAGE_KEYS.LANGUAGE]: "it",
    });
    seedSessionStorage({ session_mnemonic_ct: { iv: "iv", ciphertext: "ct" } });

    await clearWalletStorage();

    await expect(chrome.storage.local.get(null)).resolves.toEqual({
      [STORAGE_KEYS.LANGUAGE]: "it",
    });
    await expect(chrome.storage.session.get(null)).resolves.toEqual({});
  });

  it("finishes the reset when restoring the language fails", async () => {
    seedStorage({
      [STORAGE_KEYS.PASSWORD_HASH]: "old-wallet-password-hash",
      [STORAGE_KEYS.LANGUAGE]: "it",
    });
    const set = vi.spyOn(chrome.storage.local, "set").mockRejectedValueOnce(new Error("quota"));
    try {
      await expect(clearWalletStorage()).resolves.toBeUndefined();
    } finally {
      set.mockRestore();
    }
    await expect(chrome.storage.local.get(null)).resolves.toEqual({});
  });

  it("leaves storage empty when no language was chosen", async () => {
    seedStorage({ [STORAGE_KEYS.PASSWORD_HASH]: "old-wallet-password-hash" });

    await clearWalletStorage();

    await expect(chrome.storage.local.get(null)).resolves.toEqual({});
  });
});

describe("language changes from another view", () => {
  it("switches this view and its language setting", async () => {
    onStoredLanguageChanged({ [STORAGE_KEYS.LANGUAGE]: { newValue: "it" } }, "local");
    await expect.poll(() => i18n.language).toBe("it");
    expect(useWalletStore.getState().appLanguage).toBe("it");
  });

  it("keeps the current language when the value is removed or comes from another area", async () => {
    await setI18nLanguage("fr");
    onStoredLanguageChanged({ [STORAGE_KEYS.LANGUAGE]: { oldValue: "fr" } }, "local");
    onStoredLanguageChanged({ [STORAGE_KEYS.LANGUAGE]: { newValue: "de" } }, "session");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(i18n.language).toBe("fr");
    expect(useWalletStore.getState().appLanguage).toBe("fr");
  });
});
