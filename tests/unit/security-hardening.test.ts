import { entropyToMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { walletSecretToSeed } from "@/lib/wallet/wallet-seed";
import { create } from "zustand";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  isExtensionInternalSender,
  requiresExtensionInternalSender,
} from "@/background/sender-guards";
import { createAuthSlice } from "@/store/slices/auth.slice";
import type { WalletStore } from "@/store/slices/types";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { computeMnemonicFingerprint } from "@/lib/wallet/crypto";
import { clearStorage, mockStorageSet, seedSessionStorage, seedStorage } from "./setup";

const {
  lockWalletMock,
  resetWalletRuntimeMock,
  createPasskeyCredentialForMnemonicMock,
  unlockMnemonicWithPasskeyMock,
} = vi.hoisted(() => ({
  lockWalletMock: vi.fn().mockResolvedValue(undefined),
  resetWalletRuntimeMock: vi.fn().mockResolvedValue(undefined),
  createPasskeyCredentialForMnemonicMock: vi.fn(),
  unlockMnemonicWithPasskeyMock: vi.fn(),
}));

vi.mock("@/lib/runtime/background-api-protocol", () => ({
  lockWallet: lockWalletMock,
  resetWalletRuntime: resetWalletRuntimeMock,
}));

vi.mock("@/lib/wallet/passkeys", () => ({
  createPasskeyCredentialForMnemonic: createPasskeyCredentialForMnemonicMock,
  unlockMnemonicWithPasskey: unlockMnemonicWithPasskeyMock,
  isPasskeyApiAvailable: () => true,
  parsePasskeyCredentialRecord: (value: unknown) => {
    if (!value || typeof value !== "object") return null;
    const record = value as Record<string, unknown>;
    if (
      record.version !== 1 ||
      typeof record.credentialId !== "string" ||
      typeof record.prfSalt !== "string" ||
      typeof record.createdAt !== "number" ||
      typeof record.userHandle !== "string"
    ) {
      return null;
    }
    return value;
  },
}));

const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const PASSKEY_RECORD = {
  version: 1,
  credentialId: "credential-id",
  prfSalt: "salt",
  encryptedMnemonic: { iv: "00".repeat(12), ciphertext: "ciphertext" },
  createdAt: 1_700_000_000_000,
  userHandle: "user-handle",
} as const;

// Argon2id key derivation is slow — give crypto-dependent tests headroom so
// they don't flake under WASM contention when the full suite runs.
const CRYPTO_TIMEOUT = 30_000;

function createTestAuthStore() {
  // This fixture exercises auth only; other slices are supplied by individual tests.
  return create<WalletStore>()((...args) => createAuthSlice(...args) as WalletStore);
}

describe("security hardening", () => {
  beforeEach(() => {
    clearStorage();
    mockStorageSet.mockClear();
    lockWalletMock.mockClear();
    resetWalletRuntimeMock.mockClear();
    createPasskeyCredentialForMnemonicMock.mockReset();
    unlockMnemonicWithPasskeyMock.mockReset();
    createPasskeyCredentialForMnemonicMock.mockResolvedValue(PASSKEY_RECORD);
    unlockMnemonicWithPasskeyMock.mockResolvedValue(TEST_MNEMONIC);
  });

  it("accepts the extension's own pages (incl. the popup window) and rejects content scripts", () => {
    const id = chrome.runtime.id;
    const extOrigin = `chrome-extension://${id}`;
    const extUrl = `${extOrigin}/confirmation-popup.html`;
    const tab = {} as chrome.tabs.Tab;

    // Side panel / options / action popup — extension url + origin, no tab.
    expect(isExtensionInternalSender({ id, url: extUrl, origin: extOrigin })).toBe(true);
    // The confirmation popup is a popup WINDOW, so it HAS a tab — still internal.
    // (Regression guard: keying off `!sender.tab` broke every dApp connect.)
    expect(isExtensionInternalSender({ id, url: extUrl, origin: extOrigin, tab })).toBe(true);
    // A content script shares our extension id but reports the host page's
    // url/origin — must be rejected.
    expect(
      isExtensionInternalSender({
        id,
        url: "https://evil.example/p",
        origin: "https://evil.example",
        tab,
      }),
    ).toBe(false);
    // A different extension, or no sender at all.
    expect(isExtensionInternalSender({ id: "external-extension", url: extUrl })).toBe(false);
    expect(isExtensionInternalSender(undefined)).toBe(false);
  });

  it("fails closed for content-script actions", () => {
    expect(requiresExtensionInternalSender("WEBAPP_REQUEST")).toBe(false);
    expect(requiresExtensionInternalSender("OPEN_URI_INTENT_FROM_PAGE")).toBe(false);

    for (const sensitiveAction of [
      "SEND_BTC",
      "SEND_ASSET",
      "SEND_PAYMENT",
      "EXECUTE_SWAP",
      "UI_LNURL_AUTH",
      "VSS_RESTORE_BACKUP",
      "SET_ACTIVE_PROTOCOL",
      "A_FUTURE_ACTION",
    ]) {
      expect(requiresExtensionInternalSender(sensitiveAction)).toBe(true);
    }
  });

  it("keeps full wallet reset restricted to extension pages", () => {
    expect(requiresExtensionInternalSender("WALLET_RESET")).toBe(true);
  });

  it("keeps extension CSP free of unsafe-eval while documenting the WASM exception", () => {
    const manifest = JSON.parse(readFileSync(resolve("manifest.json"), "utf8")) as {
      content_security_policy?: { extension_pages?: string };
    };
    const csp = manifest.content_security_policy?.extension_pages ?? "";

    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).toContain("'wasm-unsafe-eval'");
  });

  it("never hides PSBT destinations after an output-count threshold", () => {
    const source = readFileSync(resolve("src/confirmation-popup/App.tsx"), "utf8");
    expect(source).toContain("const rows = outputs.map");
    expect(source).not.toContain("MAX_SHOWN");
    expect(source).not.toContain("hiddenSats");
  });

  it("auto-lock delegates to the background lock path", () => {
    const store = createTestAuthStore();
    store.setState({
      isLocked: false,
      passwordHash: "configured",
      lockTimeout: 1,
      lastActivityTime: Date.now() - 10_000,
      masterMnemonic: TEST_MNEMONIC,
    });

    store.getState().checkAutoLock();

    expect(store.getState().isLocked).toBe(true);
    expect(store.getState().masterMnemonic).toBeNull();
    expect(lockWalletMock).toHaveBeenCalledTimes(1);
  });

  it("clears the active wallet runtime and both storage areas before onboarding another wallet", async () => {
    seedStorage({
      [STORAGE_KEYS.PASSWORD_HASH]: "old-wallet-password-hash",
      [STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT]: "old-wallet-fingerprint",
    });
    seedSessionStorage({
      session_mnemonic_ct: { iv: "old-wallet-iv", ciphertext: "old-wallet-ciphertext" },
      "query-cache:balance:SPARK": { data: 42, fetchedAt: Date.now() },
    });
    const store = createTestAuthStore();
    store.setState({
      isFirstTime: false,
      isLocked: true,
      currentView: "lock-screen",
      masterMnemonic: TEST_MNEMONIC,
    });

    await store.getState().resetWallet();

    expect(resetWalletRuntimeMock).toHaveBeenCalledOnce();
    await expect(chrome.storage.local.get(null)).resolves.toEqual({});
    await expect(chrome.storage.session.get(null)).resolves.toEqual({});
    expect(store.getState()).toMatchObject({
      isFirstTime: true,
      isLocked: false,
      currentView: "onboarding",
      masterMnemonic: null,
    });
  });

  it("still clears local wallet data when background runtime teardown fails", async () => {
    resetWalletRuntimeMock.mockRejectedValueOnce(new Error("background unavailable"));
    lockWalletMock.mockRejectedValueOnce(new Error("background unavailable"));
    seedStorage({
      [STORAGE_KEYS.PASSWORD_HASH]: "old-wallet-password-hash",
      [STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT]: "old-wallet-fingerprint",
    });
    seedSessionStorage({
      session_mnemonic_ct: { iv: "old-wallet-iv", ciphertext: "old-wallet-ciphertext" },
    });
    const store = createTestAuthStore();
    store.setState({
      isFirstTime: false,
      isLocked: true,
      currentView: "lock-screen",
      masterMnemonic: TEST_MNEMONIC,
    });

    await expect(store.getState().resetWallet()).resolves.toBeUndefined();

    expect(resetWalletRuntimeMock).toHaveBeenCalledOnce();
    expect(lockWalletMock).toHaveBeenCalledOnce();
    await expect(chrome.storage.local.get(null)).resolves.toEqual({});
    await expect(chrome.storage.session.get(null)).resolves.toEqual({});
    expect(store.getState()).toMatchObject({
      isFirstTime: true,
      isLocked: false,
      currentView: "onboarding",
      masterMnemonic: null,
    });
  });

  it(
    "changes password atomically and unlocks with the new password",
    async () => {
      const store = createTestAuthStore();
      store.setState({ masterMnemonic: TEST_MNEMONIC });

      await store.getState().setPassword("old-password");
      const changed = await store.getState().changePassword("old-password", "new-password");

      expect(changed).toBe(true);
      expect(await store.getState().verifyPasswordInput("old-password")).toBe(false);
      expect(await store.getState().unlock("new-password")).toBe(true);
      expect(store.getState().masterMnemonic).toBe(TEST_MNEMONIC);
    },
    CRYPTO_TIMEOUT,
  );

  it(
    "serializes reset with a password change's storage commit",
    async () => {
      const store = createTestAuthStore();
      store.setState({ masterMnemonic: TEST_MNEMONIC });
      await store.getState().setPassword("old-password");

      let notifyCommit!: () => void;
      let finishCommit!: () => void;
      const aboutToCommit = new Promise<void>((resolve) => {
        notifyCommit = resolve;
      });
      const commitGate = new Promise<void>((resolve) => {
        finishCommit = resolve;
      });
      const realSet = mockStorageSet.getMockImplementation()!;
      mockStorageSet.mockImplementationOnce(async (patch) => {
        notifyCommit();
        await commitGate;
        await realSet(patch);
      });

      const changing = store.getState().changePassword("old-password", "new-password");
      await aboutToCommit;
      const resetting = store.getState().resetWallet();
      await Promise.resolve();
      const resetStartedBeforeCommit = resetWalletRuntimeMock.mock.calls.length !== 0;
      finishCommit();

      await expect(changing).resolves.toBe(true);
      await resetting;
      expect(resetStartedBeforeCommit).toBe(false);
      await expect(chrome.storage.local.get(null)).resolves.toEqual({});
      expect(store.getState()).toMatchObject({ masterMnemonic: null, passwordHash: null });
    },
    CRYPTO_TIMEOUT,
  );

  it(
    "rejects rewrapping a replacement wallet from a stale popup",
    async () => {
      const stale = createTestAuthStore();
      stale.setState({ masterMnemonic: TEST_MNEMONIC });
      const replacement = createTestAuthStore();
      replacement.setState({
        masterMnemonic: entropyToMnemonic(new Uint8Array(16).fill(1), wordlist),
      });
      await replacement.getState().setPassword("original-password");

      await expect(
        stale.getState().changePassword("original-password", "replacement-password"),
      ).rejects.toThrow("wallet changed");
      await expect(replacement.getState().verifyPasswordInput("original-password")).resolves.toBe(
        true,
      );
    },
    CRYPTO_TIMEOUT,
  );

  it(
    "reveals the recovery phrase for backup only with the password, without keeping it",
    async () => {
      const store = createTestAuthStore();
      store.setState({ masterMnemonic: TEST_MNEMONIC });
      await store.getState().setPassword("backup-password");
      store.setState({ masterMnemonic: null, isLocked: false });

      expect(await store.getState().authenticatePasswordForBackup("wrong-password")).toBeNull();
      expect(await store.getState().authenticatePasswordForBackup("backup-password")).toBe(
        TEST_MNEMONIC,
      );
      expect(store.getState().masterMnemonic).toBeNull();

      const get = chrome.storage.local.get as unknown as ReturnType<
        typeof vi.fn<(keys: unknown) => Promise<Record<string, unknown>>>
      >;
      const realGet = get.getMockImplementation()!;
      let reads = 0;
      get.mockImplementation(async (keys: unknown) => {
        const result = (await realGet(keys)) as Record<string, unknown>;
        // The wallet is read again after decryption: a reset replaced it.
        if (
          Array.isArray(keys) &&
          keys.includes(STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT) &&
          ++reads === 2
        )
          return { ...result, [STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT]: "replaced" };
        return result;
      });
      try {
        await expect(
          store.getState().authenticatePasswordForBackup("backup-password"),
        ).rejects.toThrow("changed during verification");
      } finally {
        get.mockImplementation(realGet);
      }

      store.setState({ isLocked: true });
      expect(await store.getState().authenticatePasswordForBackup("backup-password")).toBeNull();
      expect(await store.getState().authenticatePasswordForBackup("wrong-password")).toBeNull();
    },
    CRYPTO_TIMEOUT,
  );

  it.each([16, 32])(
    "restores a %i-byte entropy phrase after installation data is lost and password changes",
    async (entropyBytes) => {
      // Public, deterministic test phrases: never a funded or user wallet.
      const phrase = entropyToMnemonic(new Uint8Array(entropyBytes), wordlist);
      const original = createTestAuthStore();
      original.getState().importMasterMnemonic(phrase);
      await original.getState().setPassword("original-test-password");
      const identity = original.getState().nostrPublicKey;
      expect(identity).toBeTruthy();
      const seed = walletSecretToSeed(phrase);
      const fingerprint = await computeMnemonicFingerprint(phrase);

      await original.getState().changePassword("original-test-password", "changed-test-password");
      original.setState({ masterMnemonic: null, nostrPrivateKey: null, isLocked: true });
      expect(await original.getState().unlock("original-test-password")).toBe(false);
      expect(await original.getState().unlock("changed-test-password")).toBe(true);
      expect(original.getState().masterMnemonic).toBe(phrase);

      // A reinstall has no local/session data and no in-memory wallet store.
      clearStorage();
      const restored = createTestAuthStore();
      restored.getState().importMasterMnemonic(phrase);
      await restored.getState().setPassword("replacement-test-password");
      expect(restored.getState().nostrPublicKey).toBe(identity);
      expect(walletSecretToSeed(restored.getState().masterMnemonic!)).toEqual(seed);
      const stored = await chrome.storage.local.get(null);
      expect(stored[STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT]).toBe(fingerprint);
      expect(JSON.stringify(stored)).not.toContain(phrase);

      restored.setState({ masterMnemonic: null, nostrPrivateKey: null, isLocked: true });
      expect(await restored.getState().unlock("changed-test-password")).toBe(false);
      expect(await restored.getState().unlock("replacement-test-password")).toBe(true);
      expect(restored.getState().masterMnemonic?.split(" ")).toHaveLength(
        entropyBytes === 16 ? 12 : 24,
      );
      expect(restored.getState().nostrPublicKey).toBe(identity);
    },
    CRYPTO_TIMEOUT,
  );

  it(
    "stamps the mnemonic fingerprint on first unlock for legacy installs (TOFU migration)",
    async () => {
      // Simulate a legacy install: encrypted mnemonic + password are present
      // but the fingerprint was never stamped (pre-fingerprint code shipped
      // both). The fix migrates here — popup-side, after a successful
      // AES-GCM decrypt proves password possession.
      const setupStore = createTestAuthStore();
      setupStore.setState({ masterMnemonic: TEST_MNEMONIC });
      await setupStore.getState().setPassword("legacy-password");
      await chrome.storage.local.remove(STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT);
      expect(
        (await chrome.storage.local.get(STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT))[
          STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT
        ],
      ).toBeUndefined();

      const store = createTestAuthStore();
      const ok = await store.getState().unlock("legacy-password");
      expect(ok).toBe(true);

      const stamped = (await chrome.storage.local.get(STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT))[
        STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT
      ];
      expect(typeof stamped).toBe("string");
      expect((stamped as string).length).toBe(64); // sha256 hex
    },
    CRYPTO_TIMEOUT,
  );

  it(
    "does not overwrite an already-stamped fingerprint on unlock",
    async () => {
      const setupStore = createTestAuthStore();
      setupStore.setState({ masterMnemonic: TEST_MNEMONIC });
      await setupStore.getState().setPassword("password");

      const before = (await chrome.storage.local.get(STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT))[
        STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT
      ];
      expect(typeof before).toBe("string");

      mockStorageSet.mockClear();
      const store = createTestAuthStore();
      const ok = await store.getState().unlock("password");
      expect(ok).toBe(true);

      const fingerprintWrites = mockStorageSet.mock.calls.filter(([payload]) =>
        Object.prototype.hasOwnProperty.call(payload, STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT),
      );
      expect(fingerprintWrites).toEqual([]);

      const after = (await chrome.storage.local.get(STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT))[
        STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT
      ];
      expect(after).toBe(before);
    },
    CRYPTO_TIMEOUT,
  );

  it(
    "rolls password storage back when the atomic commit fails",
    async () => {
      const store = createTestAuthStore();
      store.setState({ masterMnemonic: TEST_MNEMONIC });

      await store.getState().setPassword("old-password");
      const previous = await chrome.storage.local.get([
        STORAGE_KEYS.PASSWORD_HASH,
        STORAGE_KEYS.PASSWORD_SALT,
        STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED,
        STORAGE_KEYS.MASTER_MNEMONIC_SALT,
      ]);

      // The accepted old password first resets the shared attempt counter.
      const realSet = mockStorageSet.getMockImplementation()!;
      mockStorageSet.mockImplementationOnce(realSet);
      mockStorageSet.mockRejectedValueOnce(new Error("storage write failed"));

      await expect(store.getState().changePassword("old-password", "new-password")).rejects.toThrow(
        "storage write failed",
      );

      await expect(
        chrome.storage.local.get([
          STORAGE_KEYS.PASSWORD_HASH,
          STORAGE_KEYS.PASSWORD_SALT,
          STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED,
          STORAGE_KEYS.MASTER_MNEMONIC_SALT,
        ]),
      ).resolves.toEqual(previous);
      expect(await store.getState().verifyPasswordInput("old-password")).toBe(true);
      expect(await store.getState().verifyPasswordInput("new-password")).toBe(false);
    },
    CRYPTO_TIMEOUT,
  );

  it("enables passkey unlock only after verifying the wallet password", async () => {
    const store = createTestAuthStore();
    store.setState({ masterMnemonic: TEST_MNEMONIC });
    await store.getState().setPassword("wallet-password");

    await expect(store.getState().enablePasskey("wrong-password")).resolves.toBe(false);
    expect(createPasskeyCredentialForMnemonicMock).not.toHaveBeenCalled();

    await expect(store.getState().enablePasskey("wallet-password")).resolves.toBe(true);

    expect(createPasskeyCredentialForMnemonicMock).toHaveBeenCalledWith(TEST_MNEMONIC, undefined);
    await expect(chrome.storage.local.get(STORAGE_KEYS.PASSKEY_CREDENTIAL)).resolves.toEqual({
      [STORAGE_KEYS.PASSKEY_CREDENTIAL]: PASSKEY_RECORD,
    });
    expect(store.getState().passkeyEnabled).toBe(true);
  });

  it("disables passkey unlock without changing password unlock", async () => {
    const store = createTestAuthStore();
    store.setState({ masterMnemonic: TEST_MNEMONIC });
    await store.getState().setPassword("wallet-password");
    await store.getState().enablePasskey("wallet-password");

    await store.getState().disablePasskey();

    await expect(chrome.storage.local.get(STORAGE_KEYS.PASSKEY_CREDENTIAL)).resolves.toEqual({
      [STORAGE_KEYS.PASSKEY_CREDENTIAL]: undefined,
    });
    expect(store.getState().passkeyEnabled).toBe(false);
    expect(await store.getState().verifyPasswordInput("wallet-password")).toBe(true);
  });

  it("unlocks with a stored passkey credential and verifies the mnemonic fingerprint", async () => {
    const store = createTestAuthStore();
    const fingerprint = await computeMnemonicFingerprint(TEST_MNEMONIC);
    await chrome.storage.local.set({
      [STORAGE_KEYS.PASSKEY_CREDENTIAL]: PASSKEY_RECORD,
      [STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT]: fingerprint,
    });

    await expect(store.getState().unlockWithPasskey()).resolves.toBe(true);

    expect(unlockMnemonicWithPasskeyMock).toHaveBeenCalledWith(PASSKEY_RECORD);
    expect(store.getState().masterMnemonic).toBe(TEST_MNEMONIC);
    expect(store.getState().isLocked).toBe(false);
    expect(store.getState().passkeyEnabled).toBe(true);
  });
});
