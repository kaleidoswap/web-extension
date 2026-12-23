import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Spinner } from "@/components/shared/spinner";
import { usePasswordBackoff } from "@/hooks/use-password-backoff";
import { log } from "@/lib/log";
import { validatePassword } from "@/lib/wallet/password";
import { isPasswordBackoffError } from "@/lib/wallet/password-throttle";
import { useWalletStore } from "@/store/wallet-store";
import { Button, Icon, Input, Label, PageHeader, ScrollArea, useToast } from "kaleido-ui";

export function ChangePassword() {
  const { goBack, changePassword } = useWalletStore();
  const { toast } = useToast();
  const { t } = useTranslation();
  const { isLockedOut: passwordLockedOut, remainingSeconds: passwordBackoffSeconds } =
    usePasswordBackoff();

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const validation = validatePassword(newPassword);

  const handleChangePassword = async () => {
    if (passwordLockedOut) return;
    // Validation
    if (!currentPassword || !newPassword || !confirmPassword) {
      toast({
        title: "Missing fields",
        description: "Please fill in all password fields",
        variant: "destructive",
      });
      return;
    }

    if (!validation.isValid) {
      toast({
        title: "Choose a stronger password",
        description: validation.errors[0],
        variant: "destructive",
      });
      return;
    }

    if (newPassword !== confirmPassword) {
      toast({
        title: "Passwords don't match",
        description: "New password and confirmation don't match",
        variant: "destructive",
      });
      return;
    }

    setLoading(true);

    try {
      const changed = await changePassword(currentPassword, newPassword);
      if (!changed) {
        toast({
          title: "Incorrect password",
          description: "Current password is incorrect",
          variant: "destructive",
        });
        return;
      }

      toast({
        title: "Password changed",
        description: "Your password has been updated successfully",
      });

      // Clear form and go back
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");

      setTimeout(() => {
        goBack("settings-security");
      }, 1000);
    } catch (error) {
      if (isPasswordBackoffError(error)) {
        toast({
          title: t("common.tryAgainIn", {
            seconds: Math.max(1, Math.ceil(error.retryAfterMs / 1000)),
          }),
          variant: "destructive",
        });
        return;
      }
      log.error("Password change error:", error);
      toast({
        title: "Error",
        description: "Failed to change password. Please try again.",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="h-screen bg-background text-foreground font-display flex flex-col overflow-hidden">
      <PageHeader title="Change Password" onBack={() => goBack("settings-security")} />

      <ScrollArea className="flex-1" viewportClassName="px-5 py-6 pb-28">
        <main className="space-y-6">
          {/* Current Password */}
          <div className="space-y-2">
            <Label htmlFor="current-password" className="ml-1 text-sm font-semibold text-white">
              Current password
            </Label>
            <div className="relative">
              <Input
                id="current-password"
                type={showCurrentPassword ? "text" : "password"}
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Enter current password"
                disabled={loading}
                className="pr-12"
              />
              <button
                type="button"
                aria-label={showCurrentPassword ? "Hide password" : "Show password"}
                onClick={() => setShowCurrentPassword(!showCurrentPassword)}
                className="absolute right-2 top-1/2 flex size-8 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-white/5 hover:text-white"
              >
                <Icon
                  name={showCurrentPassword ? "visibility_off" : "visibility"}
                  className="text-icon-md"
                />
              </button>
            </div>
          </div>

          {/* New Password */}
          <div className="space-y-2">
            <Label htmlFor="new-password" className="ml-1 text-sm font-semibold text-white">
              New password
            </Label>
            <div className="relative">
              <Input
                id="new-password"
                type={showNewPassword ? "text" : "password"}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Enter new password (min 8 characters)"
                disabled={loading}
                className="pr-12"
              />
              <button
                type="button"
                aria-label={showNewPassword ? "Hide password" : "Show password"}
                onClick={() => setShowNewPassword(!showNewPassword)}
                className="absolute right-2 top-1/2 flex size-8 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-white/5 hover:text-white"
              >
                <Icon
                  name={showNewPassword ? "visibility_off" : "visibility"}
                  className="text-icon-md"
                />
              </button>
            </div>
            {newPassword && (
              <div className="ml-1">
                <div className="flex items-center gap-1.5">
                  <div
                    className={`h-1 flex-1 rounded-full transition-colors ${
                      validation.strength === "weak"
                        ? "bg-danger/30"
                        : validation.strength === "medium"
                          ? "bg-warning/30"
                          : "bg-primary/30"
                    }`}
                  ></div>
                  <div
                    className={`h-1 flex-1 rounded-full transition-colors ${
                      validation.strength === "weak" ? "bg-white/10" : "bg-primary/30"
                    }`}
                  ></div>
                  <div
                    className={`h-1 flex-1 rounded-full transition-colors ${
                      validation.strength === "strong" ? "bg-primary/30" : "bg-white/10"
                    }`}
                  ></div>
                </div>
                <p
                  className={`text-xxs mt-1 ${
                    validation.strength === "weak"
                      ? "text-danger"
                      : validation.strength === "medium"
                        ? "text-warning"
                        : "text-primary"
                  }`}
                >
                  {validation.strength === "weak"
                    ? "Weak"
                    : validation.strength === "medium"
                      ? "Medium"
                      : "Strong"}
                </p>
                {!validation.isValid && (
                  <p className="mt-1 text-xxs text-danger">{validation.errors[0]}</p>
                )}
              </div>
            )}
          </div>

          {/* Confirm Password */}
          <div className="space-y-2">
            <Label htmlFor="confirm-password" className="ml-1 text-sm font-semibold text-white">
              Confirm new password
            </Label>
            <div className="relative">
              <Input
                id="confirm-password"
                type={showConfirmPassword ? "text" : "password"}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter new password"
                disabled={loading}
                className="pr-12"
              />
              <button
                type="button"
                aria-label={showConfirmPassword ? "Hide password" : "Show password"}
                onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                className="absolute right-2 top-1/2 flex size-8 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-white/5 hover:text-white"
              >
                <Icon
                  name={showConfirmPassword ? "visibility_off" : "visibility"}
                  className="text-icon-md"
                />
              </button>
            </div>
            {confirmPassword && newPassword !== confirmPassword && (
              <p className="text-xxs text-danger ml-1">Passwords do not match</p>
            )}
          </div>

          {/* Submit Button */}
          <div className="pt-4 space-y-2">
            {passwordLockedOut && (
              <p
                className="text-xs text-danger text-center"
                data-testid="password-backoff-countdown"
              >
                {t("common.tryAgainIn", { seconds: passwordBackoffSeconds })}
              </p>
            )}
            <Button
              variant="cta"
              size="cta"
              onClick={handleChangePassword}
              disabled={
                loading ||
                passwordLockedOut ||
                !currentPassword ||
                !newPassword ||
                !confirmPassword ||
                !validation.isValid ||
                newPassword !== confirmPassword
              }
              className="w-full"
            >
              {loading ? (
                <>
                  <Spinner size="sm" tone="current" />
                  Changing Password...
                </>
              ) : passwordLockedOut ? (
                <>
                  <Icon name="hourglass_top" className="text-icon-md" />
                  {t("common.tryAgainIn", { seconds: passwordBackoffSeconds })}
                </>
              ) : (
                <>
                  <Icon name="lock" className="text-icon-md" />
                  Change Password
                </>
              )}
            </Button>
          </div>
        </main>
      </ScrollArea>
    </div>
  );
}
