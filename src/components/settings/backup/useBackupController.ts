/**
 * State + side-effects for the Backup Wallet screen.
 *
 * The wallet secret is backed up by writing down the recovery phrase — this
 * hook just reveals/copies it. RGB Lightning node data is backed up separately
 * via the node's own encrypted archive endpoint. Nothing is uploaded to a
 * remote service by this screen.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { log } from "@/lib/log";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { chromeStorage } from "@/lib/runtime/chrome-storage";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { formatNostrPrivateKeyAsNsec } from "@/protocols/nostr/nostr";
import { useWalletStore } from "@/store/wallet-store";
import { useToast } from "kaleido-ui";

import { rgbNodeBackupTarget } from "@/lib/runtime/rgb-node-backup-target";
import { buildDefaultRgbBackupPath, clearCopiedRecoveryPhrase } from "../backup-wallet-helpers";

export function useBackupController() {
  const {
    nodeUrl,
    isLocked,
    passkeyWallet,
    authenticatePasskeyForBackup,
    authenticatePasswordForBackup,
  } = useWalletStore();
  // A successful check authorizes one reveal, until Hide, lock, or navigation.
  const [verifiedSecret, setVerifiedSecret] = useState<string | null>(null);
  const { toast } = useToast();
  const nodeBackup = useRgbNodeBackup(rgbNodeBackupTarget(nodeUrl), true);

  // --- Recovery phrase reveal / unlock ---------------------------------------
  const [recoveryPassword, setRecoveryPassword] = useState("");
  const [isDecryptingRecoveryPhrase, setIsDecryptingRecoveryPhrase] = useState(false);
  const verificationAttempt = useRef<symbol | null>(null);
  const clearClipboardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copiedPhrase = useRef<string | null>(null);
  const clipboardGeneration = useRef(0);

  const recoverySecret =
    isLocked || !verifiedSecret
      ? null
      : passkeyWallet
        ? verifiedSecret
        : (formatNostrPrivateKeyAsNsec(verifiedSecret) ?? verifiedSecret);
  const clearOwnedClipboard = useCallback(() => {
    clipboardGeneration.current += 1;
    const phrase = copiedPhrase.current;
    copiedPhrase.current = null;
    if (clearClipboardTimerRef.current) clearTimeout(clearClipboardTimerRef.current);
    clearClipboardTimerRef.current = null;
    if (phrase) void clearCopiedRecoveryPhrase(navigator.clipboard, phrase);
  }, []);
  const hideRecoveryPhrase = useCallback(() => {
    clearOwnedClipboard();
    verificationAttempt.current = null;
    setVerifiedSecret(null);
    setRecoveryPassword("");
    setIsDecryptingRecoveryPhrase(false);
  }, [clearOwnedClipboard]);

  useEffect(() => {
    const unsubscribe = useWalletStore.subscribe((state, previous) => {
      // A lock invalidates verification even if the wallet is unlocked again
      // before the original check returns or the screen renders.
      if (state.isLocked && !previous.isLocked) hideRecoveryPhrase();
    });
    return () => {
      unsubscribe();
      verificationAttempt.current = null;
      clearOwnedClipboard();
    };
  }, [hideRecoveryPhrase, clearOwnedClipboard]);

  // ===========================================================================
  // Recovery phrase: reveal / copy / unlock
  // ===========================================================================
  const copyPhrase = useCallback(async () => {
    if (!recoverySecret) return;
    const clipboard = navigator.clipboard;
    const generation = clipboardGeneration.current;
    try {
      await clipboard.writeText(recoverySecret);
      if (generation !== clipboardGeneration.current) {
        await clearCopiedRecoveryPhrase(clipboard, recoverySecret);
        return;
      }
      copiedPhrase.current = recoverySecret;
      toast({
        title: "Copied",
        description:
          "Recovery phrase copied. Paste it now. The wallet attempts to clear it when you hide it, leave Backup, or after 30 seconds.",
      });

      if (clearClipboardTimerRef.current) {
        clearTimeout(clearClipboardTimerRef.current);
      }

      clearClipboardTimerRef.current = setTimeout(clearOwnedClipboard, 30_000);
    } catch {
      toast({ title: "Failed to copy", variant: "destructive" });
    }
  }, [recoverySecret, toast, clearOwnedClipboard]);

  const unlockRecoveryPhrase = useCallback(async () => {
    if (useWalletStore.getState().isLocked || verificationAttempt.current) return;
    if (!passkeyWallet && !recoveryPassword) {
      toast({
        title: "Password required",
        description: "Enter your wallet password to view your recovery phrase.",
        variant: "destructive",
      });
      return;
    }

    const attempt = Symbol();
    verificationAttempt.current = attempt;
    setIsDecryptingRecoveryPhrase(true);
    try {
      const secret = passkeyWallet
        ? await authenticatePasskeyForBackup()
        : await authenticatePasswordForBackup(recoveryPassword);
      if (verificationAttempt.current !== attempt || useWalletStore.getState().isLocked) return;
      if (!secret) {
        toast({
          title: "Incorrect password",
          description: "That password did not unlock your recovery phrase.",
          variant: "destructive",
        });
        return;
      }
      setRecoveryPassword("");
      setVerifiedSecret(secret);
    } catch (error) {
      if (verificationAttempt.current !== attempt) return;
      log.error("[BackupWallet] Failed to decrypt private key:", error);
      toast({
        title: "Could not show recovery phrase",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      if (verificationAttempt.current === attempt) {
        verificationAttempt.current = null;
        setIsDecryptingRecoveryPhrase(false);
      }
    }
  }, [
    recoveryPassword,
    toast,
    passkeyWallet,
    authenticatePasskeyForBackup,
    authenticatePasswordForBackup,
  ]);

  return {
    // session
    recoverySecret,
    passkeyWallet,
    isLocked,

    // seed reveal / unlock
    hideRecoveryPhrase,
    copyPhrase,
    recoveryPassword,
    setRecoveryPassword,
    unlockRecoveryPhrase,
    isDecryptingRecoveryPhrase,

    ...nodeBackup,
  };
}

export type BackupController = ReturnType<typeof useBackupController>;

export function useRgbNodeBackup(target: string | null, includeLegacy = false) {
  const { toast } = useToast();
  const { t } = useTranslation();
  // --- RGB node backup -------------------------------------------------------
  const [lastBackupPath, setLastBackupPath] = useState<string | null>(null);
  const [lastBackupAt, setLastBackupAt] = useState<string | null>(null);
  const [backupPath, setBackupPath] = useState(buildDefaultRgbBackupPath);
  const [nodePassword, setNodePassword] = useState("");
  const [lockNodeFirst, setLockNodeFirst] = useState(true);
  const [isCreatingNodeBackup, setIsCreatingNodeBackup] = useState(false);

  const rgbNodeConfigured = Boolean(target);

  useEffect(() => {
    let current = true;
    setLastBackupPath(null);
    setLastBackupAt(null);
    if (!target) return;
    void chromeStorage
      .get<Record<string, unknown>>([
        STORAGE_KEYS.RLN_LAST_BACKUP_TARGET,
        STORAGE_KEYS.RLN_LAST_BACKUP_PATH,
        STORAGE_KEYS.RLN_LAST_BACKUP_AT,
      ])
      .then((stored) => {
        const owner = stored[STORAGE_KEYS.RLN_LAST_BACKUP_TARGET];
        if (!current || (owner !== target && !(includeLegacy && owner == null))) return;
        const storedPath = stored[STORAGE_KEYS.RLN_LAST_BACKUP_PATH];
        const storedAt = stored[STORAGE_KEYS.RLN_LAST_BACKUP_AT];
        setLastBackupPath(typeof storedPath === "string" ? storedPath : null);
        setLastBackupAt(typeof storedAt === "string" ? storedAt : null);
      })
      .catch((error) => {
        log.error("[BackupWallet] Failed to load RGB backup metadata:", error);
      });
    return () => {
      current = false;
    };
  }, [target, includeLegacy]);

  // ===========================================================================
  // RGB node data backup (RGB Lightning node /backup archive)
  // ===========================================================================
  const createRgbNodeBackupFile = useCallback(async () => {
    if (!target) {
      toast({
        title: "RGB node not configured",
        description: "Connect an RGB Lightning node before creating a node backup file.",
        variant: "destructive",
      });
      return;
    }
    if (!backupPath.trim()) {
      toast({
        title: "Missing backup path",
        description:
          "Choose a filesystem path where the RGB node should write its encrypted backup file.",
        variant: "destructive",
      });
      return;
    }
    if (!nodePassword) {
      toast({
        title: "Password required",
        description: "Enter the RGB node password used by the node backup endpoint.",
        variant: "destructive",
      });
      return;
    }

    setIsCreatingNodeBackup(true);
    try {
      const result = await backgroundApi.backupRgbNodeToFile({
        backupPath: backupPath.trim(),
        password: nodePassword,
        lockBeforeBackup: lockNodeFirst,
        expectedTarget: target,
      });

      const createdAt = new Date().toISOString();
      setLastBackupPath(result.backupPath);
      setLastBackupAt(createdAt);
      setNodePassword("");

      await chromeStorage.set({
        [STORAGE_KEYS.RLN_LAST_BACKUP_TARGET]: target,
        [STORAGE_KEYS.RLN_LAST_BACKUP_PATH]: result.backupPath,
        [STORAGE_KEYS.RLN_LAST_BACKUP_AT]: createdAt,
      });

      toast({
        title: "RGB backup created",
        description: t("toasts.rgbBackupWrittenTo", { path: result.backupPath }),
      });
      return true;
    } catch (error) {
      log.error("[BackupWallet] Failed to create RGB node backup:", error);
      toast({
        title: "RGB backup failed",
        description:
          error instanceof Error
            ? error.message
            : "Could not create the RGB Lightning node backup file.",
        variant: "destructive",
      });
    } finally {
      setIsCreatingNodeBackup(false);
    }
  }, [backupPath, lockNodeFirst, nodePassword, target, toast, t]);

  return {
    rgbNodeConfigured,
    lastBackupPath,
    lastBackupAt,
    // rgb node backup
    backupPath,
    setBackupPath,
    nodePassword,
    setNodePassword,
    lockNodeFirst,
    setLockNodeFirst,
    createRgbNodeBackupFile,
    isCreatingNodeBackup,
  };
}
