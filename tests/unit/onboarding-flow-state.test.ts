import { describe, it, expect, vi, beforeEach } from "vitest";
import { useWalletStore } from "@/store/wallet-store";
import { buildPersistedPopupUiState, resolveOnboardingPopupUiState } from "@/lib/popup-ui-state";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { chromeStorage } from "@/lib/runtime/chrome-storage";
import { seedStorage, clearStorage } from "./setup";

vi.mock("@/lib/runtime/background-api-protocol", () => ({
  lockWallet: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/runtime/phone-companion", () => ({
  getPhoneCompanionPresence: vi.fn().mockResolvedValue(true),
}));

describe("onboarding flow state", () => {
  beforeEach(() => clearStorage());
  it("requires unlock instead of discarding an already persisted seed", async () => {
    seedStorage({ [STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED]: "saved-ciphertext" });
    await useWalletStore.getState().startOnboarding("create");
    expect(useWalletStore.getState().currentView).toBe("lock-screen");
    expect(
      (await chromeStorage.get(STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED))[
        STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED
      ],
    ).toBe("saved-ciphertext");
    expect(resolveOnboardingPopupUiState(undefined, true).currentView).toBe("lock-screen");
  });
  it("preserves passkey metadata even if malformed instead of silently replacing a wallet", async () => {
    seedStorage({ [STORAGE_KEYS.PASSKEY_CREDENTIAL]: { credentialId: "old" } });
    await useWalletStore.getState().startOnboarding("create");
    expect(useWalletStore.getState().currentView).toBe("lock-screen");
    expect(
      (await chromeStorage.get(STORAGE_KEYS.PASSKEY_CREDENTIAL))[STORAGE_KEYS.PASSKEY_CREDENTIAL],
    ).toEqual({ credentialId: "old" });
  });
  it("preserves a phone connection when another popup starts a local wallet", async () => {
    seedStorage({ [STORAGE_KEYS.PHONE_COMPANION]: { version: 1 } });
    useWalletStore.setState({
      isFirstTime: true,
      currentView: "onboarding",
      masterMnemonic: "unsaved",
    });
    await useWalletStore.getState().startOnboarding("import");
    expect(useWalletStore.getState()).toMatchObject({
      currentView: "phone-companion",
      masterMnemonic: null,
      isLocked: true,
    });
    await useWalletStore.getState().setPassword("UnusedPassword");
    expect(
      (await chromeStorage.get(STORAGE_KEYS.PASSWORD_HASH))[STORAGE_KEYS.PASSWORD_HASH],
    ).toBeUndefined();
  });
  it("cannot complete onboarding without the imported secret", async () => {
    await useWalletStore.getState().startOnboarding("import");
    useWalletStore.getState().setOnboardingStep("accounts");
    await expect(useWalletStore.getState().completeOnboarding()).rejects.toThrow("recovery secret");
  });
  it("creates a fresh seed after abandoning import, but preserves it on Back", async () => {
    const store = useWalletStore;
    store.getState().importMasterMnemonic("abandoned imported secret");
    store.setState({ nostrPrivateKey: "old identity" });
    await store.getState().startOnboarding("create");
    expect(store.getState().masterMnemonic).toBeNull();
    expect(store.getState().nostrPrivateKey).toBeNull();
    const phrase = await store.getState().generateMasterMnemonic();
    expect(phrase).not.toBe("abandoned imported secret");
    store.getState().setOnboardingStep("backup");
    store.getState().setOnboardingStep("password");
    expect(await store.getState().generateMasterMnemonic()).toBe(phrase);
    await store.getState().startOnboarding("create");
    expect(await store.getState().generateMasterMnemonic()).not.toBe(phrase);
  });
  it("restarts a cold import at seed entry without persisting the secret", async () => {
    await useWalletStore.getState().startOnboarding("import");
    useWalletStore.getState().importMasterMnemonic("private seed");
    useWalletStore.getState().setOnboardingStep("passkey");
    const saved = buildPersistedPopupUiState(useWalletStore.getState());
    expect(JSON.stringify(saved)).not.toContain("private seed");
    expect(resolveOnboardingPopupUiState(saved)).toMatchObject({
      onboardingFlow: "import",
      onboardingStep: "import",
    });
    expect(resolveOnboardingPopupUiState({ ...saved, onboardingFlow: undefined })).toMatchObject({
      onboardingStep: "welcome",
    });
  });
});
