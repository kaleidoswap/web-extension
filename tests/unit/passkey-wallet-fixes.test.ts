import { create } from "zustand";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAuthSlice } from "@/store/slices/auth.slice";
import type { WalletStore } from "@/store/slices/types";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import {
  createDerivedPasskeyWallet,
  assertPasskeyWalletContext,
  formatPasskeyWalletId,
  PASSKEY_WALLET_RP_ID,
  PasskeyPendingUnavailableError,
  PasskeyPrfUnsupportedError,
  unlockDerivedPasskeyWallet,
} from "@/lib/wallet/passkey-wallet";
import { clearStorage, seedStorage } from "./setup";

vi.mock("@/lib/runtime/background-api-protocol", () => ({
  lockWallet: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/protocols/nostr/nostr", () => ({
  resolveActiveNostrKeys: () => ({ npub: "public", nsec: "private" }),
}));

const idA = new Uint8Array([1, 2, 3, 4]);
const idB = new Uint8Array([9, 9, 9, 9]);
const userHandle = new Uint8Array([7, 7, 7]);
const createCredential = vi.fn();
const getCredential = vi.fn();
const signalUnknownCredential = vi.fn().mockResolvedValue(undefined);
const signalCurrentUserDetails = vi.fn().mockResolvedValue(undefined);
const permissions = {
  contains: vi.fn().mockResolvedValue(true),
  request: vi.fn().mockResolvedValue(true),
};

function assertion(rawId = idA, fill = 0) {
  return {
    rawId: rawId.buffer,
    response: { userHandle: userHandle.buffer },
    getClientExtensionResults: () => ({
      prf: { results: { first: new Uint8Array(32).fill(fill).buffer } },
    }),
  };
}
const noPrfAssertion = () => ({ rawId: idA.buffer, getClientExtensionResults: () => ({}) });
const notAllowed = () =>
  new DOMException("The operation either timed out or was not allowed.", "NotAllowedError");
function store() {
  return create<WalletStore>()((...args) => ({ ...createAuthSlice(...args) }) as WalletStore);
}
const local = () => chrome.storage.local.get(null);

beforeEach(() => {
  clearStorage();
  vi.clearAllMocks();
  permissions.contains.mockResolvedValue(true);
  permissions.request.mockResolvedValue(true);
  (chrome as unknown as { permissions: typeof permissions }).permissions = permissions;
  vi.stubGlobal("navigator", {
    credentials: { create: createCredential, get: getCredential },
    locks: { request: async (_name: string, task: () => Promise<unknown>) => task() },
  });
  vi.stubGlobal("window", {});
  vi.stubGlobal(
    "PublicKeyCredential",
    Object.assign(class {}, { signalUnknownCredential, signalCurrentUserDetails }),
  );
  createCredential.mockResolvedValue({
    rawId: idA.buffer,
    getClientExtensionResults: () => ({ prf: { enabled: true } }),
  });
  getCredential.mockImplementation(async () => assertion());
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete (chrome as unknown as { permissions?: unknown }).permissions;
});

describe("fix 1: a deleted pending passkey is not a dead end", () => {
  it("explains the failure, offers a discard, and the next attempt creates a new passkey", async () => {
    // Interrupted registration: pending saved, second prompt fails.
    getCredential.mockRejectedValueOnce(notAllowed());
    const s = store();
    await expect(s.getState().setupPasskeyWallet(false)).rejects.toThrow("Setup was interrupted");
    expect(s.getState().passkeyWalletPending).toBe(true);
    expect((await local())[STORAGE_KEYS.PASSKEY_WALLET_PENDING]).toBeTruthy();

    // The pending passkey was deleted: retries now fail with a specific error.
    getCredential.mockRejectedValueOnce(notAllowed());
    const retry = s.getState().setupPasskeyWallet(false);
    await expect(retry).rejects.toBeInstanceOf(PasskeyPendingUnavailableError);
    await expect(retry).rejects.toThrow("discard the unfinished setup");
    expect(createCredential).toHaveBeenCalledTimes(1);

    // A cold popup still knows there is a pending registration to discard.
    const cold = store();
    await cold.getState().loadPasskeyStatus();
    expect(cold.getState().passkeyWalletPending).toBe(true);

    await cold.getState().discardPendingPasskeyWallet();
    expect(cold.getState().passkeyWalletPending).toBe(false);
    expect((await local())[STORAGE_KEYS.PASSKEY_WALLET_PENDING]).toBeUndefined();
    // Discarding never asks the provider to delete a passkey that may be in use elsewhere.
    expect(signalUnknownCredential).not.toHaveBeenCalled();

    await cold.getState().setupPasskeyWallet(false);
    expect(createCredential).toHaveBeenCalledTimes(2);
    expect(cold.getState().passkeyWallet).toBe(true);
  });

  it("treats a different returned passkey as an unusable pending credential", async () => {
    getCredential.mockRejectedValueOnce(notAllowed());
    await expect(store().getState().setupPasskeyWallet(false)).rejects.toThrow();
    getCredential.mockResolvedValueOnce(assertion(idB));
    await expect(store().getState().setupPasskeyWallet(false)).rejects.toBeInstanceOf(
      PasskeyPendingUnavailableError,
    );
  });

  it("refuses to discard once a wallet exists", async () => {
    await store().getState().setupPasskeyWallet(false);
    await expect(store().getState().discardPendingPasskeyWallet()).rejects.toThrow(
      "already exists",
    );
  });
});

describe("extension-scoped passkeys", () => {
  it("uses the extension RP without requesting website access", async () => {
    permissions.contains.mockResolvedValue(false);
    permissions.request.mockResolvedValue(false);
    assertPasskeyWalletContext();
    await store().getState().setupPasskeyWallet(false);
    expect(PASSKEY_WALLET_RP_ID).toBe(chrome.runtime.id);
    expect(permissions.contains).not.toHaveBeenCalled();
    expect(permissions.request).not.toHaveBeenCalled();
    expect(createCredential.mock.calls[0][0].publicKey.rp.id).toBe(chrome.runtime.id);
    expect(getCredential.mock.calls[0][0].publicKey.rpId).toBe(chrome.runtime.id);
  });
});

describe("missing PRF never deletes synced credentials", () => {
  it("stops after registration when the provider reports prf.enabled=false", async () => {
    createCredential.mockResolvedValueOnce({
      rawId: idA.buffer,
      getClientExtensionResults: () => ({ prf: { enabled: false } }),
    });
    const attempt = createDerivedPasskeyWallet(vi.fn());
    await expect(attempt).rejects.toBeInstanceOf(PasskeyPrfUnsupportedError);
    await expect(attempt).rejects.toMatchObject({ leftoverPasskey: true });
    expect(getCredential).not.toHaveBeenCalled();
    expect(signalUnknownCredential).not.toHaveBeenCalled();
  });

  it("keeps the just-registered passkey for retry when verification has no PRF output", async () => {
    getCredential.mockResolvedValueOnce(noPrfAssertion());
    const s = store();
    await expect(s.getState().setupPasskeyWallet(false)).rejects.toMatchObject({
      name: "PasskeyPrfUnsupportedError",
      leftoverPasskey: true,
    });
    expect(signalUnknownCredential).not.toHaveBeenCalled();
    expect(s.getState().passkeyWalletPending).toBe(true);
    expect((await local())[STORAGE_KEYS.PASSKEY_WALLET_PENDING]).toBeTruthy();
    await s.getState().setupPasskeyWallet(false);
    expect(createCredential).toHaveBeenCalledTimes(1);
  });

  it("works when the browser has no signal API", async () => {
    vi.stubGlobal("PublicKeyCredential", class {});
    getCredential.mockResolvedValueOnce(noPrfAssertion());
    await expect(store().getState().setupPasskeyWallet(false)).rejects.toThrow("WebAuthn PRF");
  });

  it("never signals a credential that is a wallet, nor restore-picked passkeys", async () => {
    const s = store();
    await s.getState().setupPasskeyWallet(false);
    const record = (await local())[STORAGE_KEYS.PASSKEY_CREDENTIAL];
    getCredential.mockResolvedValueOnce(noPrfAssertion());
    await expect(unlockDerivedPasskeyWallet(record)).rejects.toThrow("WebAuthn PRF");
    clearStorage();
    getCredential.mockResolvedValueOnce(noPrfAssertion());
    await expect(store().getState().setupPasskeyWallet(true)).rejects.toMatchObject({
      leftoverPasskey: false,
    });
    expect(signalUnknownCredential).not.toHaveBeenCalled();
  });

  it("does not change the PRF-capable path", async () => {
    await store().getState().setupPasskeyWallet(false);
    expect(createCredential).toHaveBeenCalledTimes(1);
    expect(getCredential).toHaveBeenCalledTimes(1);
    expect(signalUnknownCredential).not.toHaveBeenCalled();
  });
});

describe("fix 4: wallets are identifiable before setup continues", () => {
  it("formats a short wallet ID from the public fingerprint", () => {
    expect(formatPasskeyWalletId("a1b2c3d4" + "0".repeat(56))).toBe("A1B2-C3D4");
  });

  it("shows the wallet ID after creation and renames the passkey with it", async () => {
    const s = store();
    await s.getState().setupPasskeyWallet(false);
    const record = (await local())[STORAGE_KEYS.PASSKEY_CREDENTIAL];
    const walletId = formatPasskeyWalletId(record.fingerprint);
    expect(s.getState().passkeyWalletId).toBe(walletId);
    expect(s.getState().onboardingStep).toBe("passkey-wallet");
    expect(signalCurrentUserDetails).toHaveBeenCalledWith({
      rpId: PASSKEY_WALLET_RP_ID,
      userId: "BwcH",
      name: `KaleidoSwap Wallet ${walletId}`,
      displayName: `KaleidoSwap Wallet ${walletId}`,
    });
    const cold = store();
    await cold.getState().loadPasskeyStatus();
    expect(cold.getState().passkeyWalletId).toBe(walletId);
  });

  it("two passkeys give two different IDs, and a wrong restore can be undone", async () => {
    const a = store();
    await a.getState().setupPasskeyWallet(false);
    const idOfA = a.getState().passkeyWalletId;
    clearStorage();

    getCredential.mockImplementation(async () => assertion(idB, 1));
    const restored = store();
    restored.setState({ isFirstTime: true });
    await restored.getState().setupPasskeyWallet(true);
    expect(restored.getState().passkeyWalletId).not.toBe(idOfA);
    expect(restored.getState().onboardingStep).toBe("passkey-wallet");

    await restored.getState().rejectRestoredPasskeyWallet();
    const data = await local();
    expect(data[STORAGE_KEYS.PASSKEY_CREDENTIAL]).toBeUndefined();
    expect(data[STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT]).toBeUndefined();
    expect(restored.getState()).toMatchObject({
      masterMnemonic: null,
      passkeyWallet: false,
      passkeyWalletId: null,
      onboardingFlow: "import",
      onboardingStep: "passkey-wallet",
    });

    getCredential.mockImplementation(async () => assertion(idA, 0));
    await restored.getState().setupPasskeyWallet(true);
    expect(restored.getState().passkeyWalletId).toBe(idOfA);
  });

  it("shows a clear message when passkey restore is cancelled or finds no passkey", async () => {
    getCredential.mockRejectedValueOnce(new DOMException("timed out", "NotAllowedError"));
    const s = store();
    s.setState({ isFirstTime: true, onboardingFlow: "import" });
    await expect(s.getState().setupPasskeyWallet(true)).rejects.toThrow(
      /Passkey sign-in was cancelled, timed out, or no matching passkey was found/,
    );
  });

  it("will not undo a wallet once setup has finished", async () => {
    const s = store();
    await s.getState().setupPasskeyWallet(true);
    s.setState({ isFirstTime: true });
    seedStorage({ [STORAGE_KEYS.FIRST_TIME_SETUP]: true });
    await expect(s.getState().rejectRestoredPasskeyWallet()).rejects.toThrow();
    expect((await local())[STORAGE_KEYS.PASSKEY_CREDENTIAL]).toBeTruthy();
    s.setState({ isFirstTime: false });
    await expect(s.getState().rejectRestoredPasskeyWallet()).rejects.toThrow("Only a wallet");
  });
});
