import { useEffect, useState } from "react";
import { Spinner } from "@/components/shared/spinner";
import { Trans } from "react-i18next";
import { log } from "@/lib/log";
import { useWalletStore } from "@/store/wallet-store";
import {
  AlertBanner,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Icon,
  InfoPanel,
  Input,
  PageShell,
  useToast,
  KaleidoswapMark,
} from "kaleido-ui";
import { unlockWalletWithMnemonic } from "@/lib/runtime/background-api-protocol";
import { getVersionLabel } from "@/lib/diagnostics";
import { LEGACY_PASSKEY_MESSAGE, LEGACY_PASSKEY_WALLET_RP_ID } from "@/lib/wallet/passkey-wallet";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

const RESET_WARNING =
  "Your funds can only be recovered with your recovery phrase. RGB assets also need a backup of this wallet's data, which the recovery phrase alone can't restore.";

/** Swap claims the background watcher could not build while the wallet was locked. */
function useClaimsAwaitingUnlock(): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const key = STORAGE_KEYS.MAKER_V2_CLAIMS_AWAITING_UNLOCK;
    const read = (value: unknown) => setCount(typeof value === "number" ? value : 0);
    chrome.storage.local
      .get(key)
      .then((stored) => read(stored[key]))
      .catch(() => undefined);
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && key in changes) read(changes[key]?.newValue);
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }, []);
  return count;
}

export function LockScreen() {
  const unlock = useWalletStore((state) => state.unlock);
  const unlockWithPasskey = useWalletStore((state) => state.unlockWithPasskey);
  const passkeyWallet = useWalletStore((state) => state.passkeyWallet);
  const passkeyEnabled = useWalletStore((state) => state.passkeyEnabled);
  const setCurrentView = useWalletStore((state) => state.setCurrentView);
  const resetWallet = useWalletStore((state) => state.resetWallet);
  const isFirstTime = useWalletStore((state) => state.isFirstTime);
  const handleWalletStateChanged = useWalletStore((state) => state.handleWalletStateChanged);
  const { toast } = useToast();

  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [isUnlocking, setIsUnlocking] = useState(false);
  const [isPasskeyUnlocking, setIsPasskeyUnlocking] = useState(false);
  const [showPasswordFallback, setShowPasswordFallback] = useState(false);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [resetConfirmText, setResetConfirmText] = useState("");
  const showPasswordUnlock = !passkeyWallet && (!passkeyEnabled || showPasswordFallback);
  const claimsAwaitingUnlock = useClaimsAwaitingUnlock();

  const closeResetConfirm = () => {
    setShowResetConfirm(false);
    setResetConfirmText("");
  };

  const notifyBackgroundUnlocked = (mnemonic: string) => {
    unlockWalletWithMnemonic(mnemonic)
      .then((result) => {
        if (result.state) {
          handleWalletStateChanged(result.state);
        }
      })
      .catch((err) => log.warn("[LockScreen] Background session unlock failed (non-fatal):", err));
  };

  const handleUnlock = async () => {
    if (!password) {
      setError("Please enter your password");
      return;
    }

    setIsUnlocking(true);
    setError("");

    try {
      // Verify password and decrypt mnemonic in the popup process.
      // hash-wasm (Argon2id) works reliably here; the service worker
      // cannot run WASM in all environments (WASM hangs in some Chrome builds).
      const success = await unlock(password);

      if (success) {
        // Popup state (isLocked, currentView, masterMnemonic) is already
        // updated by unlock().  Now notify the background so it can store
        // the mnemonic in session storage and connect SPARK/ARKADE/RGB.
        const mnemonic = useWalletStore.getState().masterMnemonic;
        if (mnemonic && !useWalletStore.getState().isFirstTime) {
          notifyBackgroundUnlocked(mnemonic);
        }
        // View is already 'dashboard' — nothing else needed here.
      } else {
        setError("Incorrect password");
        setPassword("");
      }
    } catch (err) {
      setError("Couldn't unlock the wallet. Close and reopen the extension, then try again.");
      log.error("Unlock error:", err);
    } finally {
      setIsUnlocking(false);
    }
  };

  const handlePasskeyUnlock = async () => {
    setIsPasskeyUnlocking(true);
    setError("");

    try {
      if (passkeyWallet) {
        const stored = await chrome.storage.local.get(STORAGE_KEYS.PASSKEY_CREDENTIAL);
        if (stored[STORAGE_KEYS.PASSKEY_CREDENTIAL]?.rpId === LEGACY_PASSKEY_WALLET_RP_ID) {
          setError(LEGACY_PASSKEY_MESSAGE);
          return;
        }
      }
      const success = await unlockWithPasskey();
      if (success) {
        const mnemonic = useWalletStore.getState().masterMnemonic;
        if (mnemonic && !useWalletStore.getState().isFirstTime) {
          notifyBackgroundUnlocked(mnemonic);
        }
      } else {
        setError("Passkey unlock failed");
        toast({
          title: "Passkey unlock failed",
          description: passkeyWallet
            ? "Use the same passkey that created this wallet, or restore your recovery phrase."
            : "Try again or use your password",
          variant: "destructive",
        });
      }
    } finally {
      setIsPasskeyUnlocking(false);
    }
  };

  return (
    <PageShell fullHeight={false} centered={false}>
      <div className="mx-auto flex h-full w-full max-w-md flex-col justify-center gap-8 px-5 py-5">
        <div className="flex flex-col items-center text-center animate-in fade-in zoom-in duration-700">
          <div className="relative mb-7">
            <div className="logo-glow-pulse pointer-events-none absolute left-1/2 top-1/2 size-32 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary/30 blur-3xl" />
            <div className="relative size-20 rounded-3xl bg-card shadow-sm flex items-center justify-center overflow-hidden">
              <KaleidoswapMark className="size-12" />
            </div>
          </div>

          <h1 className="mb-1 text-3xl font-extrabold tracking-tight text-foreground">
            {isFirstTime ? "Welcome" : "Welcome Back"}
          </h1>
        </div>

        <div className="w-full space-y-5 pb-1">
          {claimsAwaitingUnlock > 0 && (
            <InfoPanel tone="warning" icon="hourglass_top">
              Unlock the wallet to receive the funds from your swap.
            </InfoPanel>
          )}
          <div className="w-full bg-card rounded-3xl shadow-inner p-5 animate-in fade-in slide-in-from-bottom-12 duration-700 delay-300">
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                void handleUnlock();
              }}
            >
              {passkeyEnabled && (
                <Button
                  type="button"
                  variant="cta"
                  size="cta"
                  disabled={isUnlocking || isPasskeyUnlocking}
                  className="w-full"
                  onClick={handlePasskeyUnlock}
                >
                  {isPasskeyUnlocking ? (
                    <div className="flex items-center justify-center gap-2">
                      <Spinner size="sm" tone="inverse" />
                      <span>Checking passkey...</span>
                    </div>
                  ) : (
                    <div className="flex items-center justify-center gap-2">
                      <Icon name="fingerprint" className="text-icon-xl" />
                      <span>Unlock with Passkey</span>
                    </div>
                  )}
                </Button>
              )}

              {showPasswordUnlock ? (
                <>
                  <div className="relative">
                    <Input
                      type={showPassword ? "text" : "password"}
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        setError("");
                      }}
                      placeholder="Password"
                      className="pr-12"
                      autoFocus={!passkeyEnabled}
                      autoComplete="current-password"
                      aria-invalid={Boolean(error)}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-lg"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-2 top-1/2 -translate-y-1/2"
                      aria-label={showPassword ? "Hide password" : "Show password"}
                    >
                      {showPassword ? (
                        <Icon name="visibility_off" className="text-icon-xl" />
                      ) : (
                        <Icon name="visibility" className="text-icon-xl" />
                      )}
                    </Button>
                  </div>

                  <Button
                    type="submit"
                    variant={passkeyEnabled ? "surface" : "cta"}
                    size={passkeyEnabled ? "lg" : "cta"}
                    disabled={isUnlocking || isPasskeyUnlocking || !password}
                    className="w-full"
                  >
                    {isUnlocking ? (
                      <div className="flex items-center justify-center gap-2">
                        <Spinner size="sm" tone="inverse" />
                        <span>Unlocking...</span>
                      </div>
                    ) : (
                      <div className="flex items-center justify-center gap-2">
                        <Icon name="lock_open" className="text-icon-xl" />
                        <span>Unlock Wallet</span>
                      </div>
                    )}
                  </Button>
                </>
              ) : !passkeyWallet ? (
                <div className="flex w-full justify-center">
                  <Button
                    type="button"
                    variant="h3"
                    size="sm"
                    onClick={() => {
                      setShowPasswordFallback(true);
                      setError("");
                    }}
                  >
                    Unlock with password
                  </Button>
                </div>
              ) : null}

              {error && (
                <AlertBanner variant="error" className="bg-danger/10">
                  {error}
                </AlertBanner>
              )}
            </form>

            <div className="mt-2 flex items-center justify-center">
              <Button
                type="button"
                variant="link"
                size="sm"
                onClick={() => setShowResetConfirm(true)}
                className="text-muted-foreground hover:text-primary"
              >
                {passkeyWallet
                  ? "Recovery options / reset wallet"
                  : "Forgot password? Reset wallet"}
              </Button>
            </div>
          </div>

          <div className="flex flex-col items-center gap-2">
            <p className="text-icon-xxs text-muted-foreground">Version {getVersionLabel()}</p>
            <p className="text-icon-xxs text-muted-foreground">
              <Trans
                i18nKey="common.madeWithLoveBy"
                components={{
                  heart: <span className="text-danger/70" />,
                  brandLink: (
                    <a
                      href="https://kaleidoswap.com"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary/60 hover:text-primary transition-colors underline underline-offset-2"
                    />
                  ),
                }}
              />
            </p>
          </div>
        </div>
      </div>

      <Dialog
        open={showResetConfirm}
        onOpenChange={(open) => {
          if (open) {
            setShowResetConfirm(true);
          } else {
            closeResetConfirm();
          }
        }}
      >
        <DialogContent className="w-[calc(100%-2rem)] max-w-sm">
          <DialogHeader className="text-center">
            <DialogTitle>Reset Wallet?</DialogTitle>
            <DialogDescription>
              <Trans
                i18nKey="lockScreen.resetDescription"
                components={{
                  reset: <span className="font-mono font-bold text-warning" />,
                }}
              />
            </DialogDescription>
          </DialogHeader>

          <form
            className="space-y-4"
            onSubmit={async (event) => {
              event.preventDefault();
              if (resetConfirmText !== "RESET") return;
              await resetWallet();
              setCurrentView("onboarding");
            }}
          >
            <InfoPanel tone="warning" icon="warning">
              {passkeyWallet
                ? "Restore with the SAME passkey or your recovery phrase. Creating a new passkey will create a different wallet. Reset deletes local data, including RGB data that requires a separate backup."
                : RESET_WARNING}
            </InfoPanel>
            <Input
              type="text"
              value={resetConfirmText}
              onChange={(e) => setResetConfirmText(e.target.value)}
              placeholder="RESET"
              className="text-center font-mono"
              autoFocus
            />
            <DialogFooter className="grid grid-cols-2 gap-2 sm:grid-cols-2">
              <Button type="button" variant="h2" size="lg" onClick={closeResetConfirm}>
                Cancel
              </Button>
              <Button type="submit" variant="h1" size="lg" disabled={resetConfirmText !== "RESET"}>
                Reset Wallet
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
