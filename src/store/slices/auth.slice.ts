import { withWalletSetupLock } from "@/lib/wallet/setup-lock";
import { clearWalletStorage } from "@/lib/wallet/clear-wallet-storage";
import {
  createDerivedPasskeyWallet,
  assertPasskeyWalletContext,
  formatPasskeyWalletId,
  isPasskeyNotAllowed,
  recoverPasskeyWallet,
  parsePendingPasskeyWallet,
  PasskeyPendingUnavailableError,
} from "@/lib/wallet/passkey-wallet";
import { log } from "@/lib/log";
import { chromeStorage } from "@/lib/runtime/chrome-storage";
import { validatePassword } from "@/lib/wallet/password";
import {
  generateSalt,
  derivePasswordHash,
  deriveEncryptionKey,
  encryptData,
  decryptData,
  computeMnemonicFingerprint,
} from "@/lib/wallet/crypto";
import {
  isPasswordBackoffError,
  verifyPasswordWithBackoff,
} from "@/lib/wallet/password-throttle";
import {
  createPasskeyCredentialForMnemonic,
  parsePasskeyCredentialRecord,
  unlockMnemonicWithPasskey,
} from "@/lib/wallet/passkeys";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { shouldAutoLock } from "@/lib/wallet/auto-lock";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { invalidate as invalidateQueryCache } from "@/lib/runtime/query-cache";
import { resetAssetsCacheLatch } from "./assets.slice";
import type { StoreSlice, AuthSlice } from "./types";
import { deriveWalletAccounts } from "@/lib/wallet/accounts";
import { DEFAULT_PROTOCOL_STATUSES } from "@/lib/wallet/state";
import { DEFAULT_ACCOUNT_NETWORKS } from "@/lib/wallet/networks";
import { DEFAULT_RGB_L1_NETWORK, getDefaultRgbL1Indexer, getDefaultRgbL1Proxy } from "@/lib/config";
import {
  clearPersistedPopupUiState,
  loadPersistedPopupUiState,
  resolveUnlockedPopupUiState,
} from "@/lib/popup-ui-state";

const PASSWORD_CHANGE_STORAGE_KEYS = [
  STORAGE_KEYS.PASSWORD_HASH,
  STORAGE_KEYS.PASSWORD_SALT,
  STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED,
  STORAGE_KEYS.MASTER_MNEMONIC_SALT,
] as const;

type PasswordChangeStorageKey = (typeof PASSWORD_CHANGE_STORAGE_KEYS)[number];
type PasswordChangeStorageSnapshot = Record<PasswordChangeStorageKey, string | undefined>;

async function restorePasswordStorageSnapshot(
  snapshot: PasswordChangeStorageSnapshot,
): Promise<void> {
  const entries = Object.entries(snapshot).filter((entry): entry is [string, string] => {
    return typeof entry[1] === "string";
  });
  const missingKeys = PASSWORD_CHANGE_STORAGE_KEYS.filter((key) => snapshot[key] === undefined);

  if (entries.length > 0) {
    await chromeStorage.set(Object.fromEntries(entries));
  }
  if (missingKeys.length > 0) {
    await chromeStorage.remove([...missingKeys]);
  }
}

// Caller holds the wallet setup lock shared by popup, tab and companion pairing.
async function hasPhoneWallet(): Promise<boolean> {
  const row = await chromeStorage.get(STORAGE_KEYS.PHONE_COMPANION);
  if (!row[STORAGE_KEYS.PHONE_COMPANION]) return false;
  const { getPhoneCompanionPresence } = await import("@/lib/runtime/phone-companion");
  return getPhoneCompanionPresence();
}

const phoneWalletView = {
  isFirstTime: true,
  isLocked: true,
  currentView: "phone-companion",
  masterMnemonic: null,
  nostrPrivateKey: null,
} as const;

export const createAuthSlice: StoreSlice<AuthSlice> = (set, get) => ({
  nostrPublicKey: null,
  nostrPrivateKey: null,
  nostrAccountConfigured: false,

  passwordHash: null,
  masterMnemonic: null,

  isFirstTime: false,
  onboardingStep: "welcome",
  onboardingFlow: "create",
  importNetworkSet: "mainnet",
  setImportNetworkSet: (network) => set({ importNetworkSet: network }),
  startOnboarding: async (flow) =>
    withWalletSetupLock(async () => {
      if (await hasPhoneWallet()) {
        set(phoneWalletView);
        return;
      }
      await backgroundApi.lockWallet();
      const stored = await chromeStorage.get([
        STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED,
        STORAGE_KEYS.PASSKEY_CREDENTIAL,
      ]);
      if (
        stored[STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED] ||
        stored[STORAGE_KEYS.PASSKEY_CREDENTIAL]
      ) {
        set({
          masterMnemonic: null,
          nostrPrivateKey: null,
          isLocked: true,
          currentView: "lock-screen",
        });
        return;
      }
      await chromeStorage.remove(STORAGE_KEYS.PASSKEY_CREDENTIAL);
      set({
        onboardingFlow: flow,
        importNetworkSet: "mainnet",
        onboardingStep: flow === "import" ? "import-method" : "passkey-wallet",
        masterMnemonic: null,
        nostrPublicKey: null,
        nostrPrivateKey: null,
        nostrAccountConfigured: false,
        passkeyEnabled: false,
        passkeyWallet: false,
        passkeyWalletId: null,
      });
    }),
  isLocked: true,
  lastActivityTime: Date.now(),
  lockTimeout: 600000, // 10 minutes in milliseconds
  passkeyEnabled: false,
  passkeyWallet: false,
  passkeyWalletId: null,
  passkeyWalletPending: false,

  setNostrKeys: (publicKey, privateKey) => {
    set({ nostrPublicKey: publicKey, nostrPrivateKey: privateKey, nostrAccountConfigured: true });
    // Public key in persistent storage (not sensitive). The private key is kept
    // in Zustand memory only — never persisted — and is re-derived on each
    // unlock from the (in-memory) master mnemonic / imported identity.
    chromeStorage.set({ [STORAGE_KEYS.NOSTR_PUBLIC_KEY]: publicKey });
  },

  clearNostrKeys: () => {
    set({ nostrPublicKey: null, nostrPrivateKey: null, nostrAccountConfigured: false });
    chromeStorage.remove([STORAGE_KEYS.NOSTR_PUBLIC_KEY]);
  },

  initializeNostr: async () => {
    try {
      // Purge any legacy plaintext private key left in session by an older
      // build (upgrade-in-place); we no longer persist it anywhere.
      chrome.storage.session.remove(STORAGE_KEYS.NOSTR_PRIVATE_KEY).catch(() => {});
      // Load only the public key (persistent). The private key is never read
      // from storage — it lives in memory after unlock. While locked, Nostr
      // actions are gated on a present private key and degrade gracefully.
      const localResult = await chromeStorage.get<{ [key: string]: string }>([
        STORAGE_KEYS.NOSTR_PUBLIC_KEY,
      ]);
      const publicKey = localResult[STORAGE_KEYS.NOSTR_PUBLIC_KEY];
      if (publicKey) {
        set({
          nostrPublicKey: publicKey,
          nostrPrivateKey: null,
          nostrAccountConfigured: true,
        });
      }
    } catch (error) {
      log.error("Failed to initialize Nostr:", error);
    }
  },

  setPassword: async (password) =>
    withWalletSetupLock(async () => {
      if (await hasPhoneWallet()) {
        set(phoneWalletView);
        return;
      }
      const existing = await chromeStorage.get(STORAGE_KEYS.PASSKEY_CREDENTIAL);
      if (parsePasskeyCredentialRecord(existing[STORAGE_KEYS.PASSKEY_CREDENTIAL])?.version === 2)
        throw new Error("A passkey-derived wallet cannot be converted to password access here.");
      // Derive Argon2id hash for verification
      const passwordSalt = generateSalt();
      const hash = await derivePasswordHash(password, passwordSalt);

      // Persist verification hash + salt
      set({ passwordHash: hash });
      await chromeStorage.set({
        [STORAGE_KEYS.PASSWORD_HASH]: hash,
        [STORAGE_KEYS.PASSWORD_SALT]: passwordSalt,
      });

      // If the wallet recovery secret is already in state (set during onboarding),
      // encrypt and store it now. The field name remains masterMnemonic for store
      // compatibility, but new wallets use an nsec root secret.
      const { masterMnemonic } = get();
      if (masterMnemonic) {
        try {
          const mnemonicSalt = generateSalt();
          const encKey = await deriveEncryptionKey(password, mnemonicSalt);
          const encrypted = await encryptData(masterMnemonic, encKey);
          // Stamp the mnemonic fingerprint alongside the encrypted blob so the
          // background can verify a session-mnemonic handed in via
          // WALLET_UNLOCK_SESSION. Without this, the popup's session-unlock
          // path can never satisfy the background's fingerprint check.
          const fingerprint = await computeMnemonicFingerprint(masterMnemonic);
          await chromeStorage.set({
            [STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED]: JSON.stringify(encrypted),
            [STORAGE_KEYS.MASTER_MNEMONIC_SALT]: mnemonicSalt,
            [STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT]: fingerprint,
          });
          // Auto-load the active Nostr keys: an imported identity if one already
          // exists for this install, otherwise NIP-06 derived from the mnemonic.
          // (A fresh wallet has none yet; the optional onboarding step saves one
          // later and re-runs setNostrKeys.)
          try {
            const [{ resolveActiveNostrKeys }, { loadImportedNostrIdentitySecret }] =
              await Promise.all([
                import("@/protocols/nostr/nostr"),
                import("@/protocols/nostr/identity-store"),
              ]);
            const importedIdentitySecret = await loadImportedNostrIdentitySecret(masterMnemonic);
            const nostrKeys = resolveActiveNostrKeys({
              mnemonic: masterMnemonic,
              importedIdentitySecret,
            });
            get().setNostrKeys(nostrKeys.npub, nostrKeys.nsec);
          } catch (nostrErr) {
            log.error("[Auth] Failed to resolve Nostr keys:", nostrErr);
          }
        } catch (err) {
          log.error("[Auth] Failed to encrypt master mnemonic:", err);
          throw err;
        }
      }
    }),

  verifyPasswordInput: async (password) => {
    const stored = await chromeStorage.get<{ [key: string]: string }>([
      STORAGE_KEYS.PASSWORD_HASH,
      STORAGE_KEYS.PASSWORD_SALT,
    ]);
    const hash = stored[STORAGE_KEYS.PASSWORD_HASH];
    const salt = stored[STORAGE_KEYS.PASSWORD_SALT];
    if (!hash || !salt) return false;
    return verifyPasswordWithBackoff(password, hash, salt);
  },

  changePassword: async (currentPassword, newPassword) =>
    withWalletSetupLock(async () => {
      const stored = await chromeStorage.get<Record<PasswordChangeStorageKey, string | undefined>>([
        ...PASSWORD_CHANGE_STORAGE_KEYS,
      ]);
      const previousSnapshot: PasswordChangeStorageSnapshot = {
        [STORAGE_KEYS.PASSWORD_HASH]: stored[STORAGE_KEYS.PASSWORD_HASH],
        [STORAGE_KEYS.PASSWORD_SALT]: stored[STORAGE_KEYS.PASSWORD_SALT],
        [STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED]: stored[STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED],
        [STORAGE_KEYS.MASTER_MNEMONIC_SALT]: stored[STORAGE_KEYS.MASTER_MNEMONIC_SALT],
      };

      const currentHash = previousSnapshot[STORAGE_KEYS.PASSWORD_HASH];
      const currentPasswordSalt = previousSnapshot[STORAGE_KEYS.PASSWORD_SALT];
      if (!currentHash || !currentPasswordSalt) return false;

      const isCurrentPasswordValid = await verifyPasswordWithBackoff(
        currentPassword,
        currentHash,
        currentPasswordSalt,
      );
      if (!isCurrentPasswordValid) return false;

      const encryptedJson = previousSnapshot[STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED];
      const mnemonicSalt = previousSnapshot[STORAGE_KEYS.MASTER_MNEMONIC_SALT];
      if (!encryptedJson || !mnemonicSalt) {
        throw new Error("No encrypted wallet secret available for password change");
      }
      const currentEncryptionKey = await deriveEncryptionKey(currentPassword, mnemonicSalt);
      const mnemonic = await decryptData(JSON.parse(encryptedJson), currentEncryptionKey);
      const openMnemonic = get().masterMnemonic;
      if (openMnemonic && openMnemonic !== mnemonic) {
        throw new Error("The wallet changed in another window. Reopen the extension.");
      }

      const nextPasswordSalt = generateSalt();
      const nextHash = await derivePasswordHash(newPassword, nextPasswordSalt);
      const nextMnemonicSalt = generateSalt();
      const nextEncryptionKey = await deriveEncryptionKey(newPassword, nextMnemonicSalt);
      const nextEncryptedMnemonic = await encryptData(mnemonic, nextEncryptionKey);

      // chrome.storage.local.set is not transactional — a partial failure can
      // leave a mix of new/old keys. We make a best-effort rollback below; if
      // the rollback itself throws, we surface the original error and rely on
      // the next unlock to detect the mismatch (verifyPasswordArgon2 will fail).
      try {
        await chromeStorage.set({
          [STORAGE_KEYS.PASSWORD_HASH]: nextHash,
          [STORAGE_KEYS.PASSWORD_SALT]: nextPasswordSalt,
          [STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED]: JSON.stringify(nextEncryptedMnemonic),
          [STORAGE_KEYS.MASTER_MNEMONIC_SALT]: nextMnemonicSalt,
        });
        set({ passwordHash: nextHash });
        return true;
      } catch (error) {
        try {
          await restorePasswordStorageSnapshot(previousSnapshot);
        } catch (rollbackError) {
          log.error("[Auth] changePassword rollback failed", rollbackError);
        }
        set({ passwordHash: currentHash });
        throw error;
      }
    }),

  loadPasswordHash: async () => {
    try {
      const result = await chromeStorage.get<{ [key: string]: string }>(STORAGE_KEYS.PASSWORD_HASH);
      if (result[STORAGE_KEYS.PASSWORD_HASH]) {
        set({ passwordHash: result[STORAGE_KEYS.PASSWORD_HASH] });
      }
    } catch (error) {
      log.error("Failed to load password hash:", error);
    }
  },

  loadPasskeyStatus: async () => {
    try {
      const result = await chromeStorage.get<{ [key: string]: unknown }>([
        STORAGE_KEYS.PASSKEY_CREDENTIAL,
        STORAGE_KEYS.PASSKEY_WALLET_PENDING,
      ]);
      const record = parsePasskeyCredentialRecord(result[STORAGE_KEYS.PASSKEY_CREDENTIAL]);
      set({
        passkeyEnabled: Boolean(record),
        passkeyWallet: record?.version === 2,
        passkeyWalletId: record?.version === 2 ? formatPasskeyWalletId(record.fingerprint) : null,
        passkeyWalletPending:
          !record &&
          Boolean(parsePendingPasskeyWallet(result[STORAGE_KEYS.PASSKEY_WALLET_PENDING])),
      });
    } catch (error) {
      log.error("Failed to load passkey status:", error);
      set({ passkeyEnabled: false });
    }
  },

  enablePasskey: async (currentPassword) =>
    withWalletSetupLock(async () => {
      const configured = await chromeStorage.get(STORAGE_KEYS.PASSKEY_CREDENTIAL);
      if (parsePasskeyCredentialRecord(configured[STORAGE_KEYS.PASSKEY_CREDENTIAL])?.version === 2)
        throw new Error("This passkey is your wallet and cannot be replaced here.");
      const isValid = await get().verifyPasswordInput(currentPassword);
      if (!isValid) return false;

      let mnemonic = get().masterMnemonic;
      if (!mnemonic) {
        const stored = await chromeStorage.get<{ [key: string]: string }>([
          STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED,
          STORAGE_KEYS.MASTER_MNEMONIC_SALT,
        ]);
        const encryptedJson = stored[STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED];
        const mnemonicSalt = stored[STORAGE_KEYS.MASTER_MNEMONIC_SALT];
        if (!encryptedJson || !mnemonicSalt) {
          throw new Error("No encrypted mnemonic available for passkey setup");
        }
        const encKey = await deriveEncryptionKey(currentPassword, mnemonicSalt);
        mnemonic = await decryptData(JSON.parse(encryptedJson), encKey);
      }

      const existing = await chromeStorage.get<{ [key: string]: unknown }>(
        STORAGE_KEYS.PASSKEY_CREDENTIAL,
      );
      const existingCredential = parsePasskeyCredentialRecord(
        existing[STORAGE_KEYS.PASSKEY_CREDENTIAL],
      );
      const passkeyRecord = await createPasskeyCredentialForMnemonic(
        mnemonic,
        existingCredential?.credentialId,
      );
      await chromeStorage.set({ [STORAGE_KEYS.PASSKEY_CREDENTIAL]: passkeyRecord });
      set({ passkeyEnabled: true, masterMnemonic: mnemonic });
      return true;
    }),

  disablePasskey: async () =>
    withWalletSetupLock(async () => {
      const stored = await chromeStorage.get(STORAGE_KEYS.PASSKEY_CREDENTIAL);
      if (parsePasskeyCredentialRecord(stored[STORAGE_KEYS.PASSKEY_CREDENTIAL])?.version === 2)
        throw new Error(
          "This passkey is your wallet. Back up the recovery phrase before changing wallets.",
        );
      await chromeStorage.remove(STORAGE_KEYS.PASSKEY_CREDENTIAL);
      set({ passkeyEnabled: false });
    }),

  setupPasskeyWallet: async (restore) => {
    // Serialize across popup/tab instances. Re-check persisted state under the lock
    // so a second onboarding cannot replace a wallet already created elsewhere.
    if (!navigator.locks)
      throw new Error("This browser does not support secure passkey wallet setup.");
    assertPasskeyWalletContext();
    await withWalletSetupLock(async () => {
      if (await hasPhoneWallet()) {
        set(phoneWalletView);
        return;
      }
      const before = await chromeStorage.get([
        STORAGE_KEYS.PASSKEY_CREDENTIAL,
        STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED,
        STORAGE_KEYS.FIRST_TIME_SETUP,
        STORAGE_KEYS.PASSKEY_WALLET_PENDING,
      ]);
      if (
        before[STORAGE_KEYS.PASSKEY_CREDENTIAL] ||
        before[STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED] ||
        before[STORAGE_KEYS.FIRST_TIME_SETUP]
      )
        throw new Error("A wallet already exists. Unlock it instead.");
      const pending = parsePendingPasskeyWallet(before[STORAGE_KEYS.PASSKEY_WALLET_PENDING]);
      let recovered: Awaited<ReturnType<typeof recoverPasskeyWallet>>;
      // Failed attempts preserve pending setup for retry or explicit local discard.
      if (restore) {
        try {
          recovered = await recoverPasskeyWallet(undefined, { rename: true });
        } catch (error) {
          if (!isPasskeyNotAllowed(error)) throw error;
          throw new Error(
            "Passkey sign-in was cancelled, timed out, or no matching passkey was found for this extension. Try again or use a recovery phrase.",
            { cause: error },
          );
        }
      } else if (pending) {
        try {
          recovered = await recoverPasskeyWallet(pending, { rename: true });
        } catch (error) {
          // Cancelled, timed out, deleted, or on another device: WebAuthn cannot
          // tell these apart. Explain and let the user discard the pending setup.
          if (
            isPasskeyNotAllowed(error) ||
            (error instanceof Error && error.message.startsWith("A different passkey"))
          )
            throw new PasskeyPendingUnavailableError(error);
          throw error;
        }
      } else {
        let saved = false;
        try {
          recovered = await createDerivedPasskeyWallet(async (record) => {
            await chromeStorage.set({ [STORAGE_KEYS.PASSKEY_WALLET_PENDING]: record });
            saved = true;
            set({ passkeyWalletPending: true });
          });
        } catch (error) {
          if (!isPasskeyNotAllowed(error)) throw error;
          throw new Error(
            saved
              ? "Setup was interrupted before your wallet was created. Select “Create with passkey” again to continue with the same passkey."
              : "Passkey creation was cancelled or timed out. Try again.",
            { cause: error },
          );
        }
      }
      const current = await chromeStorage.get([
        STORAGE_KEYS.PASSKEY_CREDENTIAL,
        STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED,
        STORAGE_KEYS.FIRST_TIME_SETUP,
      ]);
      if (
        current[STORAGE_KEYS.PASSKEY_CREDENTIAL] ||
        current[STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED] ||
        current[STORAGE_KEYS.FIRST_TIME_SETUP]
      )
        throw new Error("Wallet setup changed in another window. Reopen the extension.");
      // One metadata write; no password verifier or recoverable seed blob.
      await chromeStorage.set({
        [STORAGE_KEYS.PASSKEY_CREDENTIAL]: recovered.record,
        [STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT]: recovered.record.fingerprint,
      });
      await chromeStorage.remove([
        STORAGE_KEYS.PASSKEY_WALLET_PENDING,
        STORAGE_KEYS.PASSWORD_HASH,
        STORAGE_KEYS.PASSWORD_SALT,
        STORAGE_KEYS.MASTER_MNEMONIC_SALT,
      ]);
      set({
        masterMnemonic: recovered.mnemonic,
        passwordHash: null,
        passkeyEnabled: true,
        passkeyWallet: true,
        passkeyWalletId: formatPasskeyWalletId(recovered.record.fingerprint),
        passkeyWalletPending: false,
        onboardingFlow: restore ? "import" : "create",
        // Stay on the passkey screen: it shows the wallet ID so the user can check
        // which wallet a passkey opened before continuing.
        onboardingStep: "passkey-wallet",
      });
      const { resolveActiveNostrKeys } = await import("@/protocols/nostr/nostr");
      const keys = resolveActiveNostrKeys({ mnemonic: recovered.mnemonic });
      get().setNostrKeys(keys.npub, keys.nsec);
    });
  },

  discardPendingPasskeyWallet: async () =>
    withWalletSetupLock(async () => {
      const stored = await chromeStorage.get([
        STORAGE_KEYS.PASSKEY_CREDENTIAL,
        STORAGE_KEYS.PASSKEY_WALLET_PENDING,
      ]);
      if (stored[STORAGE_KEYS.PASSKEY_CREDENTIAL])
        throw new Error("A wallet already exists. Unlock it instead.");
      // Metadata only. The passkey itself is not deleted: a synced copy may have been
      // used to restore a wallet on another device before this one was discarded.
      await chromeStorage.remove(STORAGE_KEYS.PASSKEY_WALLET_PENDING);
      set({ passkeyWalletPending: false });
    }),

  rejectRestoredPasskeyWallet: async () =>
    withWalletSetupLock(async () => {
      const state = get();
      if (!state.isFirstTime || !state.passkeyWallet || state.onboardingFlow !== "import")
        throw new Error("Only a wallet restored during setup can be undone here.");
      const stored = await chromeStorage.get([
        STORAGE_KEYS.PASSKEY_CREDENTIAL,
        STORAGE_KEYS.FIRST_TIME_SETUP,
        STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED,
      ]);
      if (
        stored[STORAGE_KEYS.FIRST_TIME_SETUP] ||
        stored[STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED] ||
        parsePasskeyCredentialRecord(stored[STORAGE_KEYS.PASSKEY_CREDENTIAL])?.version !== 2
      )
        throw new Error("Wallet setup changed in another window. Reopen the extension.");
      // Nothing beyond the passkey metadata exists yet; restore did not finish.
      await backgroundApi.lockWallet();
      await chromeStorage.remove([
        STORAGE_KEYS.PASSKEY_CREDENTIAL,
        STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT,
      ]);
      set({
        masterMnemonic: null,
        nostrPublicKey: null,
        nostrPrivateKey: null,
        nostrAccountConfigured: false,
        passkeyEnabled: false,
        passkeyWallet: false,
        passkeyWalletId: null,
        onboardingFlow: "import",
        onboardingStep: "passkey-wallet",
      });
    }),

  authenticatePasskeyForBackup: async () => {
    const stored = await chromeStorage.get([
      STORAGE_KEYS.PASSKEY_CREDENTIAL,
      STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT,
    ]);
    const record = parsePasskeyCredentialRecord(stored[STORAGE_KEYS.PASSKEY_CREDENTIAL]);
    if (!record) throw new Error("No passkey is configured.");
    if (record.version === 2) assertPasskeyWalletContext();
    const mnemonic = await unlockMnemonicWithPasskey(record);
    if (
      (await computeMnemonicFingerprint(mnemonic)) !==
      stored[STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT]
    )
      throw new Error("Passkey does not match this wallet.");
    const current = await chromeStorage.get(STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT);
    if (
      current[STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT] !==
      stored[STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT]
    )
      throw new Error("The wallet changed during verification. Try again.");
    if (get().isLocked) throw new Error("Unlock your wallet before exporting its recovery phrase.");
    return mnemonic;
  },

  authenticatePasswordForBackup: async (password) => {
    // Checked first, so a locked wallet answers like a wrong password.
    if (get().isLocked) return null;
    const stored = await chromeStorage.get<{ [key: string]: string }>([
      STORAGE_KEYS.PASSWORD_HASH,
      STORAGE_KEYS.PASSWORD_SALT,
      STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED,
      STORAGE_KEYS.MASTER_MNEMONIC_SALT,
      STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT,
    ]);
    const hash = stored[STORAGE_KEYS.PASSWORD_HASH];
    const passwordSalt = stored[STORAGE_KEYS.PASSWORD_SALT];
    const encryptedJson = stored[STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED];
    const mnemonicSalt = stored[STORAGE_KEYS.MASTER_MNEMONIC_SALT];
    if (!hash || !passwordSalt || !encryptedJson || !mnemonicSalt) return null;
    if (!(await verifyPasswordWithBackoff(password, hash, passwordSalt))) return null;
    const encKey = await deriveEncryptionKey(password, mnemonicSalt);
    const mnemonic = await decryptData(JSON.parse(encryptedJson), encKey);
    const expected = stored[STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT];
    if (expected && (await computeMnemonicFingerprint(mnemonic)) !== expected)
      throw new Error("Password does not match this wallet.");
    // The slow derivation above must not hand back a wallet that a reset
    // replaced meanwhile.
    const current = await chromeStorage.get<{ [key: string]: string }>([
      STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED,
      STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT,
    ]);
    if (
      current[STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED] !== encryptedJson ||
      current[STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT] !== expected
    )
      throw new Error("The wallet changed during verification. Try again.");
    if (get().isLocked || get().isFirstTime) return null;
    return mnemonic;
  },

  setIsFirstTime: (isFirst) => set({ isFirstTime: isFirst }),
  setOnboardingStep: (step) => set({ onboardingStep: step }),

  generateMasterMnemonic: async () => {
    // Generate ONE wallet recovery secret if not already set (in-memory;
    // encryption happens in setPassword()). New wallets are rooted on a BIP-39
    // mnemonic: funds (Spark/Arkade/BTC) derive via standard HD paths and the
    // Nostr identity via NIP-06 — so the Nostr key is a child of the seed, not
    // its root. nsec remains a supported IMPORT format, never a generated root.
    const { masterMnemonic } = get();
    if (!masterMnemonic) {
      const { generateMnemonic } = await import("@scure/bip39");
      const { wordlist } = await import("@scure/bip39/wordlists/english.js");
      const phrase = generateMnemonic(wordlist, 128); // 12 words
      set({ masterMnemonic: phrase });
      return phrase;
    }
    return masterMnemonic;
  },

  importMasterMnemonic: (mnemonic) => {
    set({ masterMnemonic: mnemonic });
    // mnemonic imported in-memory only
  },

  completeOnboarding: async () => {
    if (!get().masterMnemonic)
      throw new Error("Wallet recovery secret is required to complete setup");
    // Wallet secret should already be in state and encrypted (done in setPassword).
    // Just mark setup complete.
    const currentNodeUrl = get().nodeUrl;
    if (!currentNodeUrl) {
      const result = await backgroundApi.clearRlnConfig().catch(() => null);
      if (result?.state) {
        get().handleWalletStateChanged(result.state);
      }
      set({
        nodeUrl: "",
        jwt: "",
        makerUrl: "",
      });
    }
    // RGB-L1 (node-less, on-chain) is ON BY DEFAULT — seed its config with our
    // Mutinynet indexer + proxy so it auto-connects on unlock. RGB Lightning
    // stays opt-in (no node configured here). The esplora/proxy hosts are in the
    // manifest's static host_permissions, so no runtime prompt is needed.
    try {
      const stored =
        (await chromeStorage.get<Record<string, Record<string, unknown>>>(
          STORAGE_KEYS.PROTOCOLS,
        )) ?? {};
      const protocols = (stored[STORAGE_KEYS.PROTOCOLS] as Record<string, unknown>) ?? {};
      if (!protocols.rgbL1) {
        protocols.rgbL1 = {
          network: DEFAULT_RGB_L1_NETWORK,
          indexerUrl: getDefaultRgbL1Indexer(DEFAULT_RGB_L1_NETWORK),
          transportEndpoints: [getDefaultRgbL1Proxy(DEFAULT_RGB_L1_NETWORK)],
          connected: false,
        };
        await chromeStorage.set({ [STORAGE_KEYS.PROTOCOLS]: protocols });
      }
    } catch (error) {
      log.warn("[onboarding] failed to seed default RGB-L1 config:", error);
    }

    await chromeStorage.set({ [STORAGE_KEYS.FIRST_TIME_SETUP]: true });
    set({ isFirstTime: false, isLocked: true, currentView: "lock-screen" });
  },

  unlock: async (password) => {
    try {
      const stored = await chromeStorage.get<{ [key: string]: string }>([
        STORAGE_KEYS.PASSKEY_CREDENTIAL,
        STORAGE_KEYS.PASSWORD_HASH,
        STORAGE_KEYS.PASSWORD_SALT,
        STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED,
        STORAGE_KEYS.MASTER_MNEMONIC_SALT,
        STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT,
      ]);
      if (parsePasskeyCredentialRecord(stored[STORAGE_KEYS.PASSKEY_CREDENTIAL])?.version === 2)
        return false;
      const persistedPopupUiState = await loadPersistedPopupUiState();
      const recoveredUnlockedUiState = resolveUnlockedPopupUiState(persistedPopupUiState);

      const hash = stored[STORAGE_KEYS.PASSWORD_HASH];
      const passwordSalt = stored[STORAGE_KEYS.PASSWORD_SALT];
      if (!hash || !passwordSalt) return false;

      const isValid = await verifyPasswordWithBackoff(password, hash, passwordSalt);
      if (!isValid) return false;

      // Decrypt master mnemonic
      const encryptedJson = stored[STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED];
      const mnemonicSalt = stored[STORAGE_KEYS.MASTER_MNEMONIC_SALT];
      if (encryptedJson && mnemonicSalt) {
        const encKey = await deriveEncryptionKey(password, mnemonicSalt);
        const mnemonic = await decryptData(JSON.parse(encryptedJson), encKey);

        // Legacy-install fingerprint migration. New installs always stamp the
        // fingerprint in setPassword(); installs from before that change have
        // an encrypted mnemonic but no fingerprint. We migrate here — NOT in
        // the background's WALLET_UNLOCK_SESSION handler — because a successful
        // AES-GCM decrypt above (auth-tag verified) proves the caller possesses
        // the password. The previous TOFU stamp in the background let any
        // extension-internal sender racing LockScreen bind the wallet to
        // attacker-chosen bytes.
        const storedFingerprint = stored[STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT];
        if (!storedFingerprint) {
          const fingerprint = await computeMnemonicFingerprint(mnemonic);
          await chromeStorage.set({
            [STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT]: fingerprint,
          });
        }

        set({
          masterMnemonic: mnemonic,
          isLocked: false,
          lastActivityTime: Date.now(),
          ...recoveredUnlockedUiState,
          // A lock→unlock transition ALWAYS lands on the dashboard. The
          // persisted lastUnlockedView is only restored when the popup is
          // reopened while already unlocked (see useAppInitializer).
          currentView: get().isFirstTime ? "onboarding" : "dashboard",
          ...(get().isFirstTime
            ? {
                onboardingStep: get().passkeyWallet
                  ? get().onboardingFlow === "import"
                    ? ("accounts" as const)
                    : ("nostr" as const)
                  : get().onboardingFlow === "import"
                    ? ("passkey" as const)
                    : ("backup" as const),
              }
            : {}),
        });
        // wallet unlocked — mnemonic decrypted in-memory

        // Re-load the active Nostr keys in-memory: an imported identity (if the
        // user set one) wins, otherwise NIP-06 derived from the mnemonic.
        try {
          const [
            { resolveActiveNostrKeys },
            { isNostrIdentityRemoved, loadImportedNostrIdentitySecret },
          ] = await Promise.all([
            import("@/protocols/nostr/nostr"),
            import("@/protocols/nostr/identity-store"),
          ]);
          // A removed Nostr account stays removed until the user adds one.
          if (!(await isNostrIdentityRemoved())) {
            const importedIdentitySecret = await loadImportedNostrIdentitySecret(mnemonic);
            const nostrKeys = resolveActiveNostrKeys({ mnemonic, importedIdentitySecret });
            get().setNostrKeys(nostrKeys.npub, nostrKeys.nsec);
          }
        } catch (nostrErr) {
          log.error("[Auth] Failed to resolve Nostr keys on unlock:", nostrErr);
        }
      } else {
        set({
          isLocked: false,
          lastActivityTime: Date.now(),
          ...recoveredUnlockedUiState,
          // Unlock always lands on the dashboard (see above).
          currentView: get().isFirstTime ? "onboarding" : "dashboard",
          ...(get().isFirstTime
            ? {
                onboardingStep: get().passkeyWallet
                  ? get().onboardingFlow === "import"
                    ? ("accounts" as const)
                    : ("nostr" as const)
                  : get().onboardingFlow === "import"
                    ? ("passkey" as const)
                    : ("backup" as const),
              }
            : {}),
        });
      }

      return true;
    } catch (err) {
      if (isPasswordBackoffError(err)) {
        throw err;
      }
      log.error("[Auth] Unlock failed:", err);
      return false;
    }
  },

  unlockWithPasskey: async () => {
    try {
      const stored = await chromeStorage.get<{ [key: string]: unknown }>([
        STORAGE_KEYS.PASSKEY_CREDENTIAL,
        STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT,
      ]);
      const passkeyRecord = parsePasskeyCredentialRecord(stored[STORAGE_KEYS.PASSKEY_CREDENTIAL]);
      if (!passkeyRecord) {
        set({ passkeyEnabled: false });
        return false;
      }
      if (passkeyRecord.version === 2) assertPasskeyWalletContext();

      const mnemonic = await unlockMnemonicWithPasskey(passkeyRecord);
      const expectedFingerprint = stored[STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT];
      if (typeof expectedFingerprint === "string") {
        const fingerprint = await computeMnemonicFingerprint(mnemonic);
        if (fingerprint !== expectedFingerprint) {
          throw new Error("Passkey mnemonic does not match this wallet.");
        }
      }

      const current = await chromeStorage.get([
        STORAGE_KEYS.PASSKEY_CREDENTIAL,
        STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT,
      ]);
      const currentRecord = parsePasskeyCredentialRecord(current[STORAGE_KEYS.PASSKEY_CREDENTIAL]);
      if (
        currentRecord?.credentialId !== passkeyRecord.credentialId ||
        current[STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT] !== expectedFingerprint
      )
        throw new Error("The wallet changed during sign-in. Reopen the extension.");

      const persistedPopupUiState = await loadPersistedPopupUiState();
      const recoveredUnlockedUiState = resolveUnlockedPopupUiState(persistedPopupUiState);
      set({
        masterMnemonic: mnemonic,
        isLocked: false,
        lastActivityTime: Date.now(),
        passkeyEnabled: true,
        passkeyWallet: passkeyRecord.version === 2,
        passkeyWalletId:
          passkeyRecord.version === 2 ? formatPasskeyWalletId(passkeyRecord.fingerprint) : null,
        ...recoveredUnlockedUiState,
        // A lock→unlock transition ALWAYS lands on the dashboard — same rule
        // as the password unlock path above.
        currentView: get().isFirstTime ? "onboarding" : "dashboard",
        ...(get().isFirstTime
          ? {
              onboardingStep:
                passkeyRecord.version === 2
                  ? get().onboardingFlow === "import"
                    ? ("accounts" as const)
                    : ("nostr" as const)
                  : get().onboardingFlow === "import"
                    ? ("passkey" as const)
                    : ("backup" as const),
            }
          : {}),
      });

      try {
        // Use the same resolver as password unlock so an imported identity is
        // honoured (it's wrapped under a mnemonic-derived key, which passkey
        // unlock has just recovered) and the stored format stays consistent.
        const [
          { resolveActiveNostrKeys },
          { isNostrIdentityRemoved, loadImportedNostrIdentitySecret },
        ] = await Promise.all([
          import("@/protocols/nostr/nostr"),
          import("@/protocols/nostr/identity-store"),
        ]);
        // A removed Nostr account stays removed until the user adds one.
        if (!(await isNostrIdentityRemoved())) {
          const importedIdentitySecret = await loadImportedNostrIdentitySecret(mnemonic);
          const nostrKeys = resolveActiveNostrKeys({ mnemonic, importedIdentitySecret });
          get().setNostrKeys(nostrKeys.npub, nostrKeys.nsec);
        }
      } catch (nostrErr) {
        log.error("[Auth] Failed to re-derive Nostr keys on passkey unlock:", nostrErr);
      }

      return true;
    } catch (err) {
      log.error("[Auth] Passkey unlock failed:", err);
      return false;
    }
  },

  updateActivity: () => {
    const now = Date.now();
    set({ lastActivityTime: now });
    // Persist to storage so it survives popup close/reopen
    chromeStorage.set({ [STORAGE_KEYS.LAST_ACTIVITY_TIME]: now });
  },

  checkAutoLock: () => {
    const state = get();
    if (
      shouldAutoLock({
        isLocked: state.isLocked,
        passwordHash: state.passwordHash,
        passkeyEnabled: state.passkeyEnabled,
        lockTimeout: state.lockTimeout,
        lastActivityTime: state.lastActivityTime,
      })
    ) {
      get().setLocked(true);
    }
  },

  // Lock timer is managed by useAppInitializer via useEffect — this is a no-op kept for interface compat.
  startLockTimer: () => {},

  setLocked: async (locked) => {
    if (!locked) {
      set({ isLocked: false, lastActivityTime: Date.now() });
      return;
    }

    // Wipe both query cache layers (in-memory + chrome.storage.session) so
    // cached balances do not survive a lock.
    invalidateQueryCache();
    resetAssetsCacheLatch();
    set({
      isLocked: true,
      masterMnemonic: null,
      nostrPrivateKey: null,
      currentView: "lock-screen",
      assets: [],
      assetInventory: [],
      assetInventoryLoading: false,
      assetInventoryLoadedProtocols: [],
      assetInventoryError: null,
      balance: 0,
      payments: [],
      nodeInfo: null,
      address: "",
    });

    // Tell the background to drop its session mnemonic + disconnect adapters.
    // Awaited (with one retry) so a transient failure doesn't leave the popup
    // showing locked while the background still holds the unlocked wallet —
    // an in-flight dApp confirmation could otherwise sign with a "locked"
    // wallet. Hard failure is still logged loud; the popup stays locked.
    try {
      await backgroundApi.lockWallet();
    } catch (err) {
      log.warn("[Auth] Background lock failed, retrying:", err);
      try {
        await backgroundApi.lockWallet();
      } catch (retryErr) {
        log.error(
          "[Auth] Background lock failed twice — background may still hold session",
          retryErr,
        );
      }
    }
  },

  setLockTimeout: (timeout) => {
    set({ lockTimeout: timeout });
    // The background owns the auto-lock deadline and reads it from storage.
    void chromeStorage.set({ [STORAGE_KEYS.LOCK_TIMEOUT]: timeout });
  },

  resetWallet: async () =>
    withWalletSetupLock(async () => {
      // Clear both query cache layers before wiping local storage so the next
      // wallet boot starts with no carryover from the previous one.
      invalidateQueryCache();
      resetAssetsCacheLatch();
      try {
        await backgroundApi.resetWalletRuntime();
      } catch (error) {
        // The popup still owns the persisted wallet data. If the background is
        // unavailable, continue the local wipe so Reset Wallet never becomes a
        // silent no-op. A normal lock is a second best-effort chance to clear an
        // in-memory session before the persisted wallet is removed.
        log.error("[Auth] Background wallet reset failed; continuing local reset", error);
        try {
          await backgroundApi.lockWallet();
        } catch (lockError) {
          log.error(
            "[Auth] Background fallback lock also failed; continuing local reset",
            lockError,
          );
        }
      }
      await clearPersistedPopupUiState();
      await clearWalletStorage();
      const accounts = deriveWalletAccounts({
        protocols: { spark: "unconfigured", arkade: "unconfigured", rgb: "unconfigured" },
        rgbConfigured: false,
      });
      set({
        protocols: { ...DEFAULT_PROTOCOL_STATUSES },
        accountNetworks: DEFAULT_ACCOUNT_NETWORKS,
        accounts,
        connectedAccounts: [],
        primaryAccount: "SPARK",
        walletReadiness: "uninitialized",

        isLocked: false,
        isFirstTime: true,
        masterMnemonic: null,

        passwordHash: null,
        passkeyEnabled: false,
        passkeyWallet: false,
        passkeyWalletId: null,
        passkeyWalletPending: false,
        nostrPublicKey: null,
        nostrPrivateKey: null,
        nostrAccountConfigured: false,
        onboardingStep: "welcome",
        importNetworkSet: "mainnet",
        // Storage was cleared: the next wallet asks for the terms again.
        betaAckAt: null,
        mainnetRiskAckAt: null,

        assets: [],
        assetInventory: [],
        assetInventoryLoading: false,
        assetInventoryError: null,
        balance: 0,
        payments: [],
        nodeInfo: null,
        selectedAssetId: null,
        selectedAsset: null,
        dashboardTab: "assets",
        depositPreSelectedAssetId: null,
        withdrawPreSelectedAssetId: null,

        currentView: "onboarding",
      });
    }),
});

// Re-export for backward compat (Onboarding.tsx imports validatePassword from lib/password)
export { validatePassword };
