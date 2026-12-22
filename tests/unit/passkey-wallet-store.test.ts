import { create } from "zustand";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAuthSlice } from "@/store/slices/auth.slice";
import type { WalletStore } from "@/store/slices/types";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage, seedStorage } from "./setup";

vi.mock("@/lib/runtime/background-api-protocol", () => ({
  lockWallet: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/protocols/nostr/nostr", () => ({
  resolveActiveNostrKeys: () => ({ npub: "public", nsec: "private" }),
}));
const id = new Uint8Array([1, 2, 3, 4]);
const createCredential = vi.fn();
const getCredential = vi.fn();
function store() {
  return create<WalletStore>()((...args) => ({ ...createAuthSlice(...args) }) as WalletStore);
}

beforeEach(() => {
  clearStorage();
  vi.clearAllMocks();
  vi.stubGlobal("navigator", {
    credentials: { create: createCredential, get: getCredential },
    locks: { request: async (_name: string, task: () => Promise<unknown>) => task() },
  });
  vi.stubGlobal("window", {});
  vi.stubGlobal("PublicKeyCredential", class {});
  createCredential.mockResolvedValue({ rawId: id.buffer });
  getCredential.mockImplementation(async () => ({
    rawId: id.buffer,
    getClientExtensionResults: () => ({ prf: { results: { first: new Uint8Array(32).buffer } } }),
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("passwordless wallet lifecycle", () => {
  it("creates, cold-loads and unlocks without storing a password or a seed blob", async () => {
    const initial = store();
    await initial.getState().setupPasskeyWallet(false);
    const mnemonic = initial.getState().masterMnemonic;
    const data = await chrome.storage.local.get(null);
    expect(data[STORAGE_KEYS.PASSKEY_CREDENTIAL].version).toBe(2);
    expect(data[STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT]).toBeTruthy();
    for (const key of [
      STORAGE_KEYS.PASSWORD_HASH,
      STORAGE_KEYS.PASSWORD_SALT,
      STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED,
      STORAGE_KEYS.MASTER_MNEMONIC_SALT,
      STORAGE_KEYS.PASSKEY_WALLET_PENDING,
    ])
      expect(data[key]).toBeUndefined();
    expect(JSON.stringify(data)).not.toContain(mnemonic);
    const cold = store();
    await cold.getState().loadPasskeyStatus();
    expect(cold.getState().passkeyWallet).toBe(true);
    expect(await cold.getState().unlockWithPasskey()).toBe(true);
    expect(cold.getState().masterMnemonic).toBe(mnemonic);
    expect(await cold.getState().unlock("anything")).toBe(false);
    await expect(cold.getState().disablePasskey()).rejects.toThrow("This passkey is your wallet");
    await expect(cold.getState().setPassword("NeverAddAFallback123!")).rejects.toThrow(
      "cannot be converted",
    );
    await expect(cold.getState().authenticatePasskeyForBackup()).resolves.toBe(mnemonic);
    cold.setState({ isLocked: true });
    await expect(cold.getState().authenticatePasskeyForBackup()).rejects.toThrow(
      "Unlock your wallet",
    );
  });

  it("reuses a pending credential after interrupted registration", async () => {
    getCredential.mockRejectedValueOnce(new DOMException("Cancelled", "NotAllowedError"));
    await expect(store().getState().setupPasskeyWallet(false)).rejects.toThrow(
      "continue with the same passkey",
    );
    expect((await chrome.storage.local.get(null))[STORAGE_KEYS.PASSKEY_CREDENTIAL]).toBeUndefined();
    await store().getState().setupPasskeyWallet(false);
    expect(createCredential).toHaveBeenCalledTimes(1);
  });

  it("does not overwrite an existing password wallet or passkey wallet", async () => {
    seedStorage({ [STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED]: "existing" });
    await expect(store().getState().setupPasskeyWallet(false)).rejects.toThrow("already exists");
    expect(createCredential).not.toHaveBeenCalled();
    clearStorage();
    await store().getState().setupPasskeyWallet(false);
    const snapshot = JSON.stringify(await chrome.storage.local.get(null));
    await expect(store().getState().setupPasskeyWallet(true)).rejects.toThrow("already exists");
    expect(JSON.stringify(await chrome.storage.local.get(null))).toBe(snapshot);
  });

  it("retries the same pending credential after missing PRF without committing a wallet", async () => {
    getCredential.mockResolvedValueOnce({
      rawId: id.buffer,
      getClientExtensionResults: () => ({}),
    });
    await expect(store().getState().setupPasskeyWallet(false)).rejects.toThrow("WebAuthn PRF");
    const data = await chrome.storage.local.get(null);
    expect(data[STORAGE_KEYS.PASSKEY_WALLET_PENDING]).toBeTruthy();
    expect(data[STORAGE_KEYS.PASSKEY_CREDENTIAL]).toBeUndefined();
    await store().getState().setupPasskeyWallet(false);
    expect(createCredential).toHaveBeenCalledTimes(1);
  });

  it("preserves unrelated pending setup when restore returns no PRF", async () => {
    getCredential.mockRejectedValueOnce(new DOMException("Cancelled", "NotAllowedError"));
    const s = store();
    await expect(s.getState().setupPasskeyWallet(false)).rejects.toThrow();
    const pending = (await chrome.storage.local.get(null))[STORAGE_KEYS.PASSKEY_WALLET_PENDING];
    getCredential.mockResolvedValueOnce({
      rawId: new Uint8Array([9, 8, 7]).buffer,
      getClientExtensionResults: () => ({}),
    });
    await expect(s.getState().setupPasskeyWallet(true)).rejects.toThrow("WebAuthn PRF");
    expect((await chrome.storage.local.get(null))[STORAGE_KEYS.PASSKEY_WALLET_PENDING]).toEqual(
      pending,
    );
    expect(s.getState().passkeyWalletPending).toBe(true);
    await s.getState().setupPasskeyWallet(false);
    expect(createCredential).toHaveBeenCalledTimes(1);
  });

  it("restores on a clean install without registration", async () => {
    const restored = store();
    await restored.getState().setupPasskeyWallet(true);
    expect(createCredential).not.toHaveBeenCalled();
    expect(restored.getState().onboardingFlow).toBe("import");
    // The restore confirmation shows the wallet ID before onboarding continues.
    expect(restored.getState().onboardingStep).toBe("passkey-wallet");
    expect(restored.getState().passkeyWallet).toBe(true);
  });
});
