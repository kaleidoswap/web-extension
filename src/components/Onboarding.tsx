import { OnboardingPasskeyWallet } from "./onboarding/OnboardingPasskeyWallet";
import { PasskeyPrfUnsupportedError, isPasskeyNotAllowed } from "@/lib/wallet/passkey-wallet";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  PageHeader,
  ScrollArea,
  Card,
  Input,
  Label,
  AlertBanner,
  useToast,
  Icon,
  NostrNetworkIcon,
  RgbNetworkIcon,
  SelectableCard,
} from "kaleido-ui";
import { useBackupAcknowledgement } from "@/hooks/use-backup-acknowledgement";
import { LiquidIcon } from "./shared/LiquidIcon";
import { log } from "@/lib/log";
import { useWalletStore } from "@/store/wallet-store";
import { validatePassword } from "@/lib/wallet/password";
import { chromeStorage } from "@/lib/runtime/chrome-storage";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { getOnboardingAccountNetworks } from "@/lib/wallet/networks";
import { formatPasskeyDiagnostic, isPasskeyApiAvailable } from "@/lib/wallet/passkeys";
import { OnboardingImportMethod } from "./onboarding/OnboardingImportMethod";
import { OnboardingWelcome } from "./onboarding/OnboardingWelcome";
import { OnboardingPassword } from "./onboarding/OnboardingPassword";
import { OnboardingPasskey } from "./onboarding/OnboardingPasskey";
import { OnboardingStepDots } from "./onboarding/OnboardingStepDots";
import { OnboardingAccounts } from "./onboarding/OnboardingAccounts";
import { defaultAccountChoice, type OnboardingAccountChoice } from "./onboarding/account-choice";
import { RgbCloudRestoreStep } from "./onboarding/RgbCloudRestoreStep";
import { getOnboardingProgress } from "./onboarding/onboarding-progress";
import { clearCopiedRecoveryPhrase } from "./settings/backup-wallet-helpers";

/** Stands in for the phrase until Reveal, so the DOM never holds it hidden. */
const HIDDEN_PHRASE = Array(12).fill("••••").join(" ");

export function Onboarding() {
  const { t } = useTranslation();
  const onboardingStep = useWalletStore((state) => state.onboardingStep);
  const setOnboardingStep = useWalletStore((state) => state.setOnboardingStep);
  const setPassword = useWalletStore((state) => state.setPassword);
  const enablePasskey = useWalletStore((state) => state.enablePasskey);
  const passkeyWallet = useWalletStore((state) => state.passkeyWallet);
  const setupPasskeyWallet = useWalletStore((state) => state.setupPasskeyWallet);
  const passkeyWalletId = useWalletStore((state) => state.passkeyWalletId);
  const passkeyWalletPending = useWalletStore((state) => state.passkeyWalletPending);
  const discardPendingPasskeyWallet = useWalletStore((state) => state.discardPendingPasskeyWallet);
  const rejectRestoredPasskeyWallet = useWalletStore((state) => state.rejectRestoredPasskeyWallet);
  const passkeyEnabled = useWalletStore((state) => state.passkeyEnabled);
  const generateMasterMnemonic = useWalletStore((state) => state.generateMasterMnemonic);
  const masterMnemonic = useWalletStore((state) => state.masterMnemonic);
  const completeOnboarding = useWalletStore((state) => state.completeOnboarding);
  const importMasterMnemonic = useWalletStore((state) => state.importMasterMnemonic);
  const setNodeUrl = useWalletStore((state) => state.setNodeUrl);
  const setJwt = useWalletStore((state) => state.setJwt);
  const handleWalletStateChanged = useWalletStore((state) => state.handleWalletStateChanged);
  const setExperimentalRgbEnabled = useWalletStore((state) => state.setExperimentalRgbEnabled);

  const { toast } = useToast();

  const [password, setPasswordInput] = useState("");
  const [confirmPassword, setConfirmPasswordInput] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [passkeyError, setPasskeyError] = useState("");
  const [isAddingPasskey, setIsAddingPasskey] = useState(false);
  const [leftoverPasskey, setLeftoverPasskey] = useState(false);

  const [importMnemonicInput, setImportMnemonicInput] = useState("");
  const [importMnemonicError, setImportMnemonicError] = useState("");
  const clearClipboardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copiedPhrase = useRef<string | null>(null);
  const clipboardGeneration = useRef(0);

  const isImportFlow = useWalletStore((state) => state.onboardingFlow === "import");
  const startOnboarding = useWalletStore((state) => state.startOnboarding);
  const { confirmed, setConfirmed, phraseRevealed, setPhraseRevealed } =
    useBackupAcknowledgement(masterMnemonic);
  const importNetworkSet = useWalletStore((state) => state.importNetworkSet);
  const setImportNetworkSet = useWalletStore((state) => state.setImportNetworkSet);

  const clearOwnedClipboard = useCallback(() => {
    clipboardGeneration.current += 1;
    const phrase = copiedPhrase.current;
    copiedPhrase.current = null;
    if (clearClipboardTimerRef.current) clearTimeout(clearClipboardTimerRef.current);
    clearClipboardTimerRef.current = null;
    if (phrase) void clearCopiedRecoveryPhrase(navigator.clipboard, phrase);
  }, []);

  const copyRecoveryPhrase = useCallback(async () => {
    if (!masterMnemonic) return;
    const clipboard = navigator.clipboard;
    const generation = clipboardGeneration.current;
    try {
      await clipboard.writeText(masterMnemonic);
      if (generation !== clipboardGeneration.current) {
        await clearCopiedRecoveryPhrase(clipboard, masterMnemonic);
        return;
      }
      copiedPhrase.current = masterMnemonic;
      toast({ title: "Copied", description: "Recovery phrase copied to clipboard" });

      if (clearClipboardTimerRef.current) clearTimeout(clearClipboardTimerRef.current);
      clearClipboardTimerRef.current = setTimeout(clearOwnedClipboard, 30_000);
    } catch {
      toast({ title: "Failed to copy", variant: "destructive" });
    }
  }, [clearOwnedClipboard, masterMnemonic, toast]);

  useEffect(() => {
    const unsubscribe = useWalletStore.subscribe((state, previous) => {
      if (
        state.onboardingStep !== previous.onboardingStep ||
        state.currentView !== previous.currentView ||
        state.isLocked !== previous.isLocked ||
        state.masterMnemonic !== previous.masterMnemonic
      ) {
        clearOwnedClipboard();
      }
    });
    return () => {
      unsubscribe();
      clearOwnedClipboard();
    };
  }, [clearOwnedClipboard]);

  const completeAndUnlock = async () => {
    // Capture the secret BEFORE completeOnboarding (which routes to the lock
    // screen). When it's in memory the user just typed their password during
    // onboarding — land on the dashboard immediately and let the background
    // unlock (slow: it connects protocols) proceed behind it. Awaiting first
    // left the user staring at a password prompt they had just satisfied.
    const walletSecret = useWalletStore.getState().masterMnemonic;
    await completeOnboarding();
    if (walletSecret) {
      useWalletStore.setState({
        isLocked: false,
        lastActivityTime: Date.now(),
        currentView: "dashboard",
      });
      try {
        const result = await backgroundApi.unlockWalletWithMnemonic(walletSecret);
        if (result.success && result.state) {
          handleWalletStateChanged(result.state);
        }
      } catch (err) {
        log.warn("[Onboarding] Background unlock after onboarding failed:", err);
      }
    }
  };

  const persistDefaultNetworks = async (choice: OnboardingAccountChoice, vssEnabled: boolean) => {
    // Mainnet unless the user picked test networks (phrase screen on import, Advanced on create).
    const networks = getOnboardingAccountNetworks(importNetworkSet);
    const result = await chromeStorage.get<Record<string, unknown>>(STORAGE_KEYS.PROTOCOLS);
    const protocols =
      (result[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>> | undefined) ?? {};

    await chromeStorage.set({
      [STORAGE_KEYS.PROTOCOLS]: {
        ...protocols,
        rgb: {
          ...protocols.rgb,
          network: networks.RGB.network,
          connected: false,
        },
        rgbL1: {
          ...protocols.rgbL1,
          network: networks.RGB_L1.network,
          vssEnabled,
        },
        spark: {
          ...protocols.spark,
          network: networks.SPARK.network,
          connected: false,
          enabled: choice.spark,
        },
        arkade: {
          ...protocols.arkade,
          network: networks.ARKADE.network,
          connected: false,
          enabled: choice.arkade,
        },
        // The unlock connect chain reads `connected` to auto-connect Liquid.
        liquid: {
          ...protocols.liquid,
          network: networks.LIQUID.network,
          connected: choice.liquid,
        },
      },
    });
    await useWalletStore.getState().loadAccountNetworks();
  };

  const prepareFreshWallet = async () => {
    try {
      const result = await backgroundApi.clearRlnConfig().catch(() => null);
      setNodeUrl("");
      setJwt("");
      if (result?.state) {
        handleWalletStateChanged(result.state);
      }
    } catch (error) {
      log.warn("Failed to clear inherited RLN config before onboarding:", error);
    }
  };

  if (onboardingStep === "welcome") {
    const handleStartOnboarding = async (flow: "create" | "import") => {
      try {
        await startOnboarding(flow);
        if (useWalletStore.getState().currentView === "onboarding") await prepareFreshWallet();
      } catch (error) {
        log.error(`[Onboarding] Failed to start ${flow} flow:`, error);
        toast({
          title: flow === "import" ? "Unable to import wallet" : "Unable to create wallet",
          description: error instanceof Error ? error.message : "Please try again in a moment.",
          variant: "destructive",
        });
      }
    };

    return (
      <OnboardingWelcome
        onCreateNew={() => void handleStartOnboarding("create")}
        onImport={() => void handleStartOnboarding("import")}
      />
    );
  }

  if (onboardingStep === "import-method") {
    return (
      <OnboardingImportMethod
        passkeyAvailable={isPasskeyApiAvailable()}
        onRecoveryPhrase={() => setOnboardingStep("import")}
        onPasskey={() => setOnboardingStep("passkey-wallet")}
        onConnectPhone={() => useWalletStore.getState().setCurrentView("phone-companion")}
        onBack={() => setOnboardingStep("welcome")}
      />
    );
  }

  if (onboardingStep === "passkey-wallet") {
    const run = async (task: () => Promise<void>) => {
      setIsAddingPasskey(true);
      setPasskeyError("");
      setLeftoverPasskey(false);
      try {
        await task();
      } catch (error) {
        setLeftoverPasskey(error instanceof PasskeyPrfUnsupportedError && error.leftoverPasskey);
        setPasskeyError(
          error instanceof Error
            ? error.message
            : "Passkey setup failed. Try again or sign in with your existing passkey.",
        );
      } finally {
        setIsAddingPasskey(false);
      }
    };
    const setup = (restore: boolean) => run(() => setupPasskeyWallet(restore));
    return (
      <OnboardingPasskeyWallet
        mode={isImportFlow ? "restore" : "create"}
        available={isPasskeyApiAvailable()}
        busy={isAddingPasskey}
        error={passkeyError}
        configured={passkeyWallet}
        walletId={passkeyWalletId}
        restored={isImportFlow}
        pending={passkeyWalletPending}
        leftoverPasskey={leftoverPasskey}
        onDiscardPending={() => void run(discardPendingPasskeyWallet)}
        onRejectRestore={() => void run(rejectRestoredPasskeyWallet)}
        onCreate={() => void setup(false)}
        onRestore={() => void setup(true)}
        onPassword={() => setOnboardingStep(isImportFlow ? "import" : "password")}
        onBack={() => {
          if (isAddingPasskey) return;
          if (passkeyWallet) setOnboardingStep("accounts");
          else setOnboardingStep(isImportFlow ? "import-method" : "welcome");
        }}
        onContinue={() => setOnboardingStep("accounts")}
      />
    );
  }

  if (onboardingStep === "password") {
    const handleContinue = async (event?: FormEvent<HTMLFormElement>) => {
      event?.preventDefault();

      const validation = validatePassword(password);
      const passwordsMatch = password === confirmPassword && password.length > 0;

      if (!validation.isValid) {
        setPasswordError(validation.errors[0]);
        return;
      }
      if (!passwordsMatch) {
        setPasswordError("Passwords do not match");
        return;
      }

      // The flow is chosen on the welcome screen: a mnemonic that already
      // exists (after Back from the backup step) must not make this an import.
      // generateMasterMnemonic keeps an existing phrase.
      if (isImportFlow && !useWalletStore.getState().masterMnemonic) {
        setOnboardingStep("import");
        return;
      }
      if (!isImportFlow) await generateMasterMnemonic();
      await setPassword(password);
      if (useWalletStore.getState().currentView === "phone-companion") return;
      // Create flow shows the recovery phrase first, THEN the passkey step;
      // import flow has no recovery-phrase step so it goes straight to passkey.
      setOnboardingStep(isImportFlow ? "passkey" : "backup");
    };

    return (
      <OnboardingPassword
        password={password}
        confirmPassword={confirmPassword}
        passwordError={passwordError}
        onPasswordChange={(value) => {
          setPasswordInput(value);
          setPasswordError("");
        }}
        onConfirmChange={(value) => {
          setConfirmPasswordInput(value);
          setPasswordError("");
        }}
        onSubmit={handleContinue}
        onBack={() => setOnboardingStep(isImportFlow ? "import" : "passkey-wallet")}
        progress={getOnboardingProgress(isImportFlow ? "import" : "create", "password")}
      />
    );
  }

  if (onboardingStep === "passkey") {
    const nextStep = "accounts";

    const handleAddPasskey = async () => {
      setIsAddingPasskey(true);
      setPasskeyError("");

      try {
        const enabled = await enablePasskey(password);
        if (!enabled) {
          setPasskeyError("Your wallet password could not be verified. Skip this step for now.");
          return;
        }
        toast({
          title: "Passkey enabled",
          description: "Passkey unlock is now the default for this wallet.",
        });
        setOnboardingStep(nextStep);
      } catch (error) {
        const diagnostic = formatPasskeyDiagnostic(error, window.location.origin);
        log.error("[Onboarding] Failed to add passkey:", diagnostic, error);
        setPasskeyError(
          isPasskeyNotAllowed(error)
            ? "Passkey creation was cancelled or timed out. Try again."
            : t("errors.passkeySkipHint", { diagnostic }),
        );
      } finally {
        setIsAddingPasskey(false);
      }
    };

    return (
      <OnboardingPasskey
        passkeyEnabled={passkeyEnabled}
        passkeyApiAvailable={isPasskeyApiAvailable()}
        passkeyError={passkeyError}
        isAddingPasskey={isAddingPasskey}
        onAddPasskey={handleAddPasskey}
        onBack={() => setOnboardingStep(isImportFlow ? "password" : "backup")}
        onContinue={() => setOnboardingStep(nextStep)}
        progress={getOnboardingProgress(isImportFlow ? "import" : "create", "passkey")}
      />
    );
  }

  // --- BACKUP / PRIVATE KEY (Create flow) ---
  if (onboardingStep === "backup") {
    return (
      <div className="h-screen bg-background text-foreground font-display flex flex-col overflow-hidden">
        <PageHeader
          title="Recovery Phrase"
          onBack={() => setOnboardingStep("password")}
          right={<OnboardingStepDots {...getOnboardingProgress("create", "backup")} />}
        />

        <ScrollArea className="min-h-0 flex-1" viewportClassName="flex flex-col px-6 pt-6 pr-8">
          {/* Warning */}
          <AlertBanner
            variant="warning"
            className="mb-4 items-start bg-warning/10 p-4 text-warning"
          >
            <p className="text-sm text-warning">
              These 12 words are enough to recover your wallet. Store them offline in a safe place
              and never share them with anyone.
            </p>
          </AlertBanner>

          <Card className="mb-4 p-4">
            <p className="mb-3 text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Recovery Phrase
            </p>
            <div data-testid="recovery-secret" className="relative rounded-xl bg-black/30 p-3">
              {phraseRevealed && masterMnemonic ? (
                <ol className="grid grid-cols-2 gap-x-4 gap-y-2 font-mono text-sm text-white">
                  {masterMnemonic
                    .trim()
                    .split(/\s+/)
                    .map((word, index) => (
                      <li key={`${index}-${word}`} className="flex items-baseline gap-2">
                        <span className="w-5 shrink-0 select-none text-right text-xs text-muted-foreground">
                          {index + 1}
                        </span>
                        <span>{word}</span>
                      </li>
                    ))}
                </ol>
              ) : (
                <p className="select-none break-all font-mono text-sm text-white blur-sm">
                  {HIDDEN_PHRASE}
                </p>
              )}
              {!phraseRevealed && (
                <div className="absolute inset-0 flex items-center justify-center">
                  <Button variant="surface" size="sm" onClick={() => setPhraseRevealed(true)}>
                    <Icon name="visibility" className="text-icon-md" />
                    Reveal
                  </Button>
                </div>
              )}
            </div>
            {phraseRevealed && (
              <Button
                variant="surface"
                className="mt-3 w-full"
                onClick={() => void copyRecoveryPhrase()}
              >
                <Icon name="content_copy" className="text-icon-lg" />
                Copy to clipboard
              </Button>
            )}
          </Card>

          {/* What this key controls */}
          <Card className="mb-4 p-4">
            <p className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">
              What this controls
            </p>
            <div
              data-testid="recovery-controls-list"
              className="space-y-1.5 text-xs text-muted-foreground"
            >
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <img
                  src="/icons/spark/Asterisk/Spark Asterisk White.svg"
                  alt=""
                  className="size-3.5 object-contain shrink-0"
                />
                <span>
                  <span className="text-white font-semibold">Spark</span> — Lightning & Bitcoin
                  payments
                </span>
              </div>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <img
                  src="/icons/arkade/arkade-icon.svg"
                  alt=""
                  className="size-3.5 object-contain rounded-sm shrink-0"
                />
                <span>
                  <span className="text-white font-semibold">Arkade</span> — Fast Bitcoin settlement
                </span>
              </div>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <RgbNetworkIcon className="size-3.5 shrink-0" />
                <span>
                  <span className="text-white font-semibold">RGB</span> —{" "}
                  <span>Asset on Bitcoin L1 and Lightning</span>
                </span>
              </div>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <LiquidIcon className="size-3.5 shrink-0 text-network-liquid" />
                <span>
                  <span className="text-white font-semibold">Liquid</span> — L-BTC & Liquid assets
                  (USDt)
                </span>
              </div>
              <div className="flex items-start gap-2 text-xs text-muted-foreground">
                <NostrNetworkIcon className="mt-0.5 size-3.5 shrink-0" alt="Nostr" />
                <span>
                  <span className="text-white font-semibold">Nostr</span> — dApp login & signing
                  plus encrypted backup access
                </span>
              </div>
            </div>
          </Card>

          {/* Confirmation checkbox */}
          <label className="mb-4 flex items-start gap-3 rounded-xl bg-card p-4 cursor-pointer">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              disabled={!phraseRevealed}
              className="mt-0.5 size-4 shrink-0 accent-black [color-scheme:dark]"
            />
            <span className="text-sm text-muted-foreground">
              I have saved my recovery phrase in a secure location
            </span>
          </label>
        </ScrollArea>

        <div className="px-6 pb-6 pt-4">
          <Button
            variant="cta"
            size="cta-lg"
            onClick={() => setOnboardingStep("passkey")}
            disabled={!confirmed}
            className={confirmed ? "shadow-glow-primary-soft" : ""}
          >
            Continue
            <Icon name="arrow_forward" className="font-bold text-icon-2xl" />
          </Button>
        </div>
      </div>
    );
  }

  if (onboardingStep === "import") {
    const handleImport = async () => {
      // Restore is a BIP39 recovery phrase (the master mnemonic that derives
      // Spark/Arkade/Nostr) — NOT a Nostr nsec. Normalize whitespace/case and
      // validate as a 12/24-word mnemonic before adopting it.
      const normalized = importMnemonicInput.trim().toLowerCase().replace(/\s+/g, " ");
      const words = normalized.length ? normalized.split(" ") : [];
      if (words.length !== 12 && words.length !== 24) {
        setImportMnemonicError("Enter your 12 or 24-word recovery phrase");
        return;
      }
      if (!validateMnemonic(normalized, wordlist)) {
        setImportMnemonicError("Invalid recovery phrase. Check the words and their order.");
        return;
      }
      setImportMnemonicError("");
      importMasterMnemonic(normalized);
      setImportMnemonicInput("");
      setOnboardingStep("password");
    };

    return (
      <div className="h-screen bg-background text-foreground font-display flex flex-col overflow-hidden">
        <PageHeader
          title="Import Existing Wallet"
          onBack={() => setOnboardingStep("import-method")}
          right={<OnboardingStepDots {...getOnboardingProgress("import", "import")} />}
        />

        <ScrollArea
          className="min-h-0 flex-1"
          viewportClassName="mx-auto flex w-full max-w-md flex-col px-6 pb-6 pt-8"
        >
          <AlertBanner variant="info" className="mb-6 items-start bg-info/10 p-4">
            <p className="text-sm text-info">
              Enter your 12 or 24-word recovery phrase. Your Spark, Arkade, and Nostr keys will be
              restored automatically.
            </p>
          </AlertBanner>

          <Label className="text-xs font-bold text-muted-foreground mb-2 block uppercase tracking-wider pl-1">
            Recovery Phrase
          </Label>
          <Input
            placeholder="word1 word2 word3 ..."
            value={importMnemonicInput}
            onChange={(e) => {
              setImportMnemonicInput(e.target.value);
              setImportMnemonicError("");
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleImport();
            }}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            className={
              importMnemonicInput.trim() ? "border-primary ring-1 ring-primary/40" : undefined
            }
          />

          {importMnemonicError && (
            <AlertBanner variant="error" className="mb-4 bg-danger/10">
              {importMnemonicError}
            </AlertBanner>
          )}

          <Label className="text-xs font-bold text-muted-foreground mt-6 mb-2 block uppercase tracking-wider pl-1">
            Networks
          </Label>
          <div className="space-y-3" data-testid="import-network-set">
            <SelectableCard
              indicator
              selected={importNetworkSet === "mainnet"}
              onClick={() => setImportNetworkSet("mainnet")}
              title="Mainnet"
              description="For a wallet that holds real bitcoin."
            />
            <SelectableCard
              indicator
              selected={importNetworkSet === "test"}
              onClick={() => setImportNetworkSet("test")}
              title="Test networks"
              description="Mutinynet, Signet, regtest and Liquid Testnet, for a wallet used for testing. You can change each account's network later in Settings."
            />
          </div>

          <Button
            variant="cta"
            size="cta-lg"
            onClick={handleImport}
            disabled={!importMnemonicInput.trim()}
            className="mt-6"
          >
            Continue
            <Icon name="arrow_forward" className="font-bold text-icon-2xl" />
          </Button>
        </ScrollArea>
      </div>
    );
  }

  // The Nostr identity step is gone (the seed-derived identity is the default);
  // a step persisted from an older build lands on the accounts step.
  if (onboardingStep === "accounts" || onboardingStep === "nostr") {
    const handleAccounts = async (choice: OnboardingAccountChoice, vssEnabled: boolean) => {
      // RGB runs on-chain on this device; a node can be connected later in Settings.
      await setExperimentalRgbEnabled(false);
      await persistDefaultNetworks(choice, vssEnabled);
      if (isImportFlow && vssEnabled) {
        // Restoring an existing wallet: unlock the background (valid
        // pre-completion — the fingerprint it verifies is stamped at
        // password set) so RGB-L1 connects, then show the cloud-restore
        // step, which is the sole consent point for restore (there is no
        // silent auto-restore). Onboarding completes in the step's
        // onDone: completeOnboarding() flips isFirstTime + currentView,
        // which unmounts <Onboarding> and would kill the step.
        const secret = useWalletStore.getState().masterMnemonic;
        if (secret) {
          try {
            const result = await backgroundApi.unlockWalletWithMnemonic(secret);
            if (result.success && result.state) handleWalletStateChanged(result.state);
            else if (!result.success) {
              log.warn("[Onboarding] pre-restore session unlock refused:", result.error);
            }
          } catch (err) {
            log.warn("[Onboarding] unlock before RGB cloud-restore check failed:", err);
          }
        }
        setOnboardingStep("rgb-cloud-restore");
        return;
      }

      await completeAndUnlock();
    };

    return (
      <OnboardingAccounts
        initial={defaultAccountChoice(isImportFlow)}
        progress={getOnboardingProgress(
          isImportFlow ? "import" : "create",
          "accounts",
          passkeyWallet,
        )}
        onBack={() => setOnboardingStep(passkeyWallet ? "passkey-wallet" : "passkey")}
        onContinue={handleAccounts}
        testNetworks={
          isImportFlow
            ? undefined
            : {
                checked: importNetworkSet === "test",
                onChange: (checked) => setImportNetworkSet(checked ? "test" : "mainnet"),
              }
        }
      />
    );
  }

  if (onboardingStep === "rgb-cloud-restore") {
    return (
      <RgbCloudRestoreStep
        onDone={async () => {
          // completeOnboarding() routes to the lock screen, but the background
          // is already unlocked — land on the dashboard instead.
          await completeOnboarding();
          useWalletStore.setState({
            isLocked: false,
            lastActivityTime: Date.now(),
            currentView: "dashboard",
          });
        }}
      />
    );
  }

  return null;
}
