import { useState, type FormEvent } from "react";
import { AlertBanner, Button, Icon, Input, Label } from "kaleido-ui";
import { validatePassword } from "@/lib/wallet/password";
import { OnboardingStepLayout } from "./OnboardingStepLayout";
import { OnboardingStepDots } from "./OnboardingStepDots";
import type { OnboardingProgress } from "./onboarding-progress";

const PASSWORD_STRENGTH_STYLES = {
  weak: { activeSegments: 1, segmentClassName: "bg-danger/30", labelClassName: "text-danger" },
  medium: { activeSegments: 2, segmentClassName: "bg-warning/30", labelClassName: "text-warning" },
  strong: { activeSegments: 3, segmentClassName: "bg-success/30", labelClassName: "text-success" },
} as const;

interface OnboardingPasswordProps {
  password: string;
  confirmPassword: string;
  passwordError: string;
  onPasswordChange: (value: string) => void;
  onConfirmChange: (value: string) => void;
  onSubmit: (event?: FormEvent<HTMLFormElement>) => void;
  onBack: () => void;
  progress: OnboardingProgress;
}

export function OnboardingPassword({
  password,
  confirmPassword,
  passwordError,
  onPasswordChange,
  onConfirmChange,
  onSubmit,
  onBack,
  progress,
}: OnboardingPasswordProps) {
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmation, setShowConfirmation] = useState(false);
  const validation = validatePassword(password);
  const hasUppercase = /[A-Z]/.test(password);
  const isNotCommon = !validation.errors.includes(
    "Password must not be commonly used or easy to guess",
  );
  const passwordsMatch = password === confirmPassword && password.length > 0;
  const showMismatch = confirmPassword.length > 0 && password !== confirmPassword;
  const strengthStyle = PASSWORD_STRENGTH_STYLES[validation.strength];

  return (
    <OnboardingStepLayout
      title="Set Password"
      onBack={onBack}
      headerRight={<OnboardingStepDots {...progress} />}
      viewportClassName="mx-auto flex w-full max-w-md flex-col px-6 pb-6 pt-8"
    >
      <form onSubmit={onSubmit} className="flex min-h-full flex-col">
        {/* Password Input */}
        <div className="mb-4">
          <Label
            htmlFor="onboarding-password"
            className="text-xs font-bold text-muted-foreground mb-2 block uppercase tracking-wider pl-1"
          >
            Password
          </Label>
          <div className="relative">
            <Input
              id="onboarding-password"
              autoFocus
              type={showPassword ? "text" : "password"}
              value={password}
              onChange={(e) => onPasswordChange(e.target.value)}
              placeholder="Enter password"
              className="h-auto rounded-2xl bg-card px-5 py-4 pr-14 text-white placeholder:text-white/20 shadow-inner"
            />
            <button
              type="button"
              onClick={() => setShowPassword((current) => !current)}
              aria-label={showPassword ? "Hide password" : "Show password"}
              aria-pressed={showPassword}
              className="absolute inset-y-0 right-1 flex w-12 items-center justify-center text-muted-foreground transition-colors hover:text-primary"
            >
              <Icon
                name={showPassword ? "visibility_off" : "visibility"}
                className="text-icon-lg"
              />
            </button>
          </div>
        </div>

        {/* Confirm Password */}
        <div className="mb-6">
          <Label
            htmlFor="onboarding-password-confirmation"
            className="text-xs font-bold text-muted-foreground mb-2 block uppercase tracking-wider pl-1"
          >
            Confirm Password
          </Label>
          <div className="relative">
            <Input
              id="onboarding-password-confirmation"
              type={showConfirmation ? "text" : "password"}
              value={confirmPassword}
              onChange={(e) => onConfirmChange(e.target.value)}
              placeholder="Confirm password"
              className="h-auto rounded-2xl bg-card px-5 py-4 pr-14 text-white placeholder:text-white/20 shadow-inner"
            />
            <button
              type="button"
              onClick={() => setShowConfirmation((current) => !current)}
              aria-label={showConfirmation ? "Hide password" : "Show password"}
              aria-pressed={showConfirmation}
              className="absolute inset-y-0 right-1 flex w-12 items-center justify-center text-muted-foreground transition-colors hover:text-primary"
            >
              <Icon
                name={showConfirmation ? "visibility_off" : "visibility"}
                className="text-icon-lg"
              />
            </button>
          </div>
        </div>

        {/* Password Strength */}
        {password && (
          <div className="mb-6">
            <div
              data-testid="password-strength-meter"
              className="mb-2 flex items-center gap-2"
              aria-label={`Password strength: ${validation.strength}`}
            >
              {Array.from({ length: 3 }, (_, index) => (
                <div
                  key={index}
                  className={`h-1 flex-1 rounded-full transition-colors ${
                    index < strengthStyle.activeSegments
                      ? strengthStyle.segmentClassName
                      : "bg-white/10"
                  }`}
                />
              ))}
            </div>
            <p className={`text-xs ${strengthStyle.labelClassName}`}>
              Password strength: {validation.strength}
            </p>
          </div>
        )}

        {/* Requirements */}
        <div className="mb-6 px-1">
          <p className="text-xs text-muted-foreground mb-2">Requirements:</p>
          <div className="flex flex-col gap-1">
            <div
              className={`text-xs flex items-center gap-2 ${password.length >= 8 ? "text-success" : "text-muted-foreground"}`}
            >
              <Icon
                name={password.length >= 8 ? "check_circle" : "radio_button_unchecked"}
                className="text-sm"
              />
              At least 8 characters
            </div>
            <div
              className={`text-xs flex items-center gap-2 ${/[a-zA-Z]/.test(password) ? "text-success" : "text-muted-foreground"}`}
            >
              <Icon
                name={/[a-zA-Z]/.test(password) ? "check_circle" : "radio_button_unchecked"}
                className="text-sm"
              />
              Contains letters
            </div>
            <div
              className={`text-xs flex items-center gap-2 ${hasUppercase ? "text-success" : "text-muted-foreground"}`}
            >
              <Icon
                name={hasUppercase ? "check_circle" : "radio_button_unchecked"}
                className="text-sm"
              />
              At least one uppercase letter
            </div>
            <div
              className={`text-xs flex items-center gap-2 ${/[0-9]/.test(password) ? "text-success" : "text-muted-foreground"}`}
            >
              <Icon
                name={/[0-9]/.test(password) ? "check_circle" : "radio_button_unchecked"}
                className="text-sm"
              />
              Contains numbers
            </div>
            <div
              className={`text-xs flex items-center gap-2 ${password && isNotCommon ? "text-success" : "text-muted-foreground"}`}
            >
              <Icon
                name={password && isNotCommon ? "check_circle" : "radio_button_unchecked"}
                className="text-sm"
              />
              Not a commonly used password
            </div>
          </div>
        </div>

        {/* Error Message */}
        {(showMismatch || passwordError) && (
          <AlertBanner variant="error" className="mb-4 bg-danger/10">
            {showMismatch ? "Passwords do not match" : passwordError}
          </AlertBanner>
        )}

        {/* Continue Button */}
        <Button
          type="submit"
          variant="cta"
          size="cta-lg"
          disabled={!validation.isValid || !passwordsMatch}
          className={`mt-auto ${validation.isValid && passwordsMatch ? "shadow-glow-primary-soft" : ""}`}
        >
          Continue
          <Icon name="arrow_forward" className="font-bold text-icon-2xl" />
        </Button>
      </form>
    </OnboardingStepLayout>
  );
}
