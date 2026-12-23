import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Spinner } from "@/components/shared/spinner";
import { usePasswordBackoff } from "@/hooks/use-password-backoff";
import { log } from "@/lib/log";
import { formatPasskeyDiagnostic, isPasskeyApiAvailable } from "@/lib/wallet/passkeys";
import { isPasswordBackoffError } from "@/lib/wallet/password-throttle";
import { useWalletStore } from "@/store/wallet-store";
import { AlertBanner, Button, Icon, Input, PageHeader, ScrollArea, useToast } from "kaleido-ui";

export function PasskeyLogin() {
  const setCurrentView = useWalletStore((state) => state.setCurrentView);
  const goBack = useWalletStore((state) => state.goBack);
  const passkeyWallet = useWalletStore((state) => state.passkeyWallet);
  const passkeyWalletId = useWalletStore((state) => state.passkeyWalletId);
  const passkeyEnabled = useWalletStore((state) => state.passkeyEnabled);
  const enablePasskey = useWalletStore((state) => state.enablePasskey);
  const disablePasskey = useWalletStore((state) => state.disablePasskey);
  const { toast } = useToast();
  const { t } = useTranslation();
  const { isLockedOut: passwordLockedOut, remainingSeconds: passwordBackoffSeconds } =
    usePasswordBackoff();

  const [currentPassword, setCurrentPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const passkeyApiAvailable = isPasskeyApiAvailable();

  const handleEnable = async () => {
    if (passwordLockedOut) return;
    if (!currentPassword) {
      setError("Enter your password to add a passkey");
      return;
    }

    setLoading(true);
    setError("");
    try {
      const enabled = await enablePasskey(currentPassword);
      if (!enabled) {
        setError("Incorrect password");
        toast({
          title: "Incorrect password",
          description: "Passkey setup needs your current wallet password",
          variant: "destructive",
        });
        return;
      }
      setCurrentPassword("");
      toast({
        title: "Passkey enabled",
        description: "You can now unlock this wallet with your passkey",
      });
    } catch (err) {
      if (isPasswordBackoffError(err)) {
        const message = t("common.tryAgainIn", {
          seconds: Math.max(1, Math.ceil(err.retryAfterMs / 1000)),
        });
        setError(message);
        return;
      }
      const diagnostic = formatPasskeyDiagnostic(err, window.location.origin);
      log.error("[PasskeyLogin] Failed to enable passkey:", diagnostic, err);
      setError(diagnostic);
      toast({
        title: "Passkey setup failed",
        description: diagnostic,
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  const handleDisable = async () => {
    setLoading(true);
    setError("");
    try {
      await disablePasskey();
      toast({
        title: "Passkey disabled",
        description: "Password unlock is still available",
      });
    } finally {
      setLoading(false);
    }
  };

  if (passkeyWallet)
    return (
      <div className="flex h-screen flex-col bg-background text-foreground">
        <PageHeader title="Passkey Wallet" onBack={() => goBack("settings-security")} />
        <ScrollArea className="flex-1" viewportClassName="space-y-5 px-5 py-6">
          <AlertBanner variant="success">
            Your wallet is derived from your passkey. No wallet password is configured.
          </AlertBanner>
          {passkeyWalletId && (
            <div className="rounded-2xl bg-card p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Wallet ID
              </p>
              <p className="mt-1 text-lg font-bold tracking-widest" data-testid="passkey-wallet-id">
                {passkeyWalletId}
              </p>
            </div>
          )}
          <p className="text-sm text-muted-foreground">
            Keep the same passkey to sign in on another device. Creating or replacing it generates a
            different wallet. Sync and recovery depend on your passkey provider.
          </p>
          <AlertBanner variant="warning">
            Losing this passkey without a recovery phrase backup means losing access to your funds.
          </AlertBanner>
          <Button variant="cta" onClick={() => setCurrentView("settings-backup")}>
            Back up recovery phrase
          </Button>
        </ScrollArea>
      </div>
    );

  return (
    <div className="h-screen bg-background text-foreground font-display flex flex-col overflow-hidden">
      <PageHeader title="Passkey Login" onBack={() => goBack("settings-security")} />

      <ScrollArea className="flex-1" viewportClassName="px-5 py-6 pb-28">
        <main className="space-y-6">
          <div className="rounded-2xl bg-card p-5">
            <div className="flex items-start gap-4">
              <div className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-muted">
                <Icon name="fingerprint" className="text-icon-2xl text-primary" />
              </div>
              <div className="min-w-0 flex-1">
                <h1 className="text-base font-bold text-foreground">Unlock with Passkey</h1>
                <p className="mt-1 text-sm font-medium text-muted-foreground">
                  Use Touch ID, Windows Hello, or a security key to unlock this wallet on this
                  browser profile. Your browser opens a small window for the security prompt.
                </p>
              </div>
              <span
                className={`shrink-0 rounded-full px-2.5 py-1 text-xxs font-bold uppercase ${
                  passkeyEnabled ? "bg-success/15 text-success" : "bg-muted text-muted-foreground"
                }`}
              >
                {passkeyEnabled ? "On" : "Off"}
              </span>
            </div>
          </div>

          {!passkeyApiAvailable && (
            <AlertBanner variant="warning" className="bg-warning/10">
              Passkeys are not available in this browser context.
            </AlertBanner>
          )}

          {(passwordLockedOut || error) && (
            <AlertBanner variant="error" className="bg-danger/10">
              {passwordLockedOut
                ? t("common.tryAgainIn", { seconds: passwordBackoffSeconds })
                : error}
            </AlertBanner>
          )}

          {!passkeyEnabled ? (
            <section className="space-y-4">
              <div className="space-y-2">
                <label className="ml-1 text-sm font-semibold text-white">Current password</label>
                <div className="relative">
                  <Input
                    type={showPassword ? "text" : "password"}
                    value={currentPassword}
                    onChange={(event) => {
                      setCurrentPassword(event.target.value);
                      setError("");
                    }}
                    placeholder="Enter current password"
                    disabled={loading || !passkeyApiAvailable}
                    className="pr-12"
                    autoComplete="current-password"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-lg"
                    onClick={() => setShowPassword((current) => !current)}
                    className="absolute right-2 top-1/2 -translate-y-1/2"
                    aria-label={showPassword ? "Hide password" : "Show password"}
                  >
                    <Icon
                      name={showPassword ? "visibility_off" : "visibility"}
                      className="text-icon-xl"
                    />
                  </Button>
                </div>
              </div>

              <Button
                type="button"
                variant="cta"
                size="cta"
                className="w-full"
                disabled={loading || passwordLockedOut || !currentPassword || !passkeyApiAvailable}
                onClick={handleEnable}
              >
                {loading ? (
                  <div className="flex items-center justify-center gap-2">
                    <Spinner size="sm" tone="current" />
                    <span>Adding Passkey...</span>
                  </div>
                ) : passwordLockedOut ? (
                  <div className="flex items-center justify-center gap-2">
                    <Icon name="hourglass_top" className="text-icon-xl" />
                    <span>{t("common.tryAgainIn", { seconds: passwordBackoffSeconds })}</span>
                  </div>
                ) : (
                  <div className="flex items-center justify-center gap-2">
                    <Icon name="fingerprint" className="text-icon-xl" />
                    <span>Add Passkey</span>
                  </div>
                )}
              </Button>
            </section>
          ) : (
            <section className="space-y-4">
              <AlertBanner variant="success" className="bg-success/10">
                Passkey unlock is enabled for this wallet.
              </AlertBanner>
              <Button
                type="button"
                variant="danger-subtle"
                size="lg"
                className="w-full"
                disabled={loading}
                onClick={handleDisable}
              >
                <div className="flex items-center justify-center gap-2">
                  <Icon name="delete" className="text-icon-md" />
                  <span>Remove Passkey</span>
                </div>
              </Button>
            </section>
          )}
        </main>
      </ScrollArea>
    </div>
  );
}
