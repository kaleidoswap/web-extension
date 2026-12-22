import { AlertBanner, Button, Icon } from "kaleido-ui";
import { Spinner } from "@/components/shared/spinner";
import { OnboardingStepLayout } from "./OnboardingStepLayout";
import { OnboardingStepDots } from "./OnboardingStepDots";
import type { OnboardingProgress } from "./onboarding-progress";

interface OnboardingPasskeyProps {
  passkeyEnabled: boolean;
  passkeyApiAvailable: boolean;
  passkeyError: string;
  isAddingPasskey: boolean;
  onAddPasskey: () => void;
  onBack: () => void;
  onContinue: () => void;
  progress: OnboardingProgress;
}

export function OnboardingPasskey({
  passkeyEnabled,
  passkeyApiAvailable,
  passkeyError,
  isAddingPasskey,
  onAddPasskey,
  onBack,
  onContinue,
  progress,
}: OnboardingPasskeyProps) {
  return (
    <OnboardingStepLayout
      title="Add Passkey"
      onBack={onBack}
      headerRight={<OnboardingStepDots {...progress} />}
      viewportClassName="mx-auto flex w-full max-w-md flex-col px-6 pb-6 pt-8"
    >
      <main className="flex min-h-full flex-col">
        <div className="mb-6 rounded-2xl bg-card p-5 shadow-inner">
          <div className="mb-4 flex size-12 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Icon name="fingerprint" className="text-icon-3xl" />
          </div>
          <h1 className="text-xl font-bold text-white">Use a passkey by default</h1>
          <p className="mt-2 text-sm font-medium text-muted-foreground">
            {
              "Unlock with Touch ID, Windows Hello, or a security key to keep an encrypted copy of your recovery phrase on this browser. Your password stays available as a fallback."
            }
          </p>
        </div>

        <AlertBanner variant="warning" className="mb-4 items-start bg-warning/10">
          Keep your wallet password and recovery phrase. They are still needed for recovery.
        </AlertBanner>

        {passkeyEnabled && (
          <AlertBanner variant="success" className="mb-4 bg-success/10">
            Passkey unlock is enabled.
          </AlertBanner>
        )}

        {!passkeyApiAvailable && (
          <AlertBanner variant="warning" className="mb-4 bg-warning/10">
            Passkeys are not available in this browser context. You can continue with password
            unlock.
          </AlertBanner>
        )}

        {passkeyError && (
          <AlertBanner variant="error" className="mb-4 bg-danger/10">
            {passkeyError}
          </AlertBanner>
        )}

        <div className="mt-auto flex flex-col gap-3">
          <Button
            type="button"
            variant="cta"
            size="cta-lg"
            disabled={!passkeyApiAvailable || isAddingPasskey || passkeyEnabled}
            className={passkeyApiAvailable && !passkeyEnabled ? "shadow-glow-primary-soft" : ""}
            onClick={onAddPasskey}
          >
            {isAddingPasskey ? (
              <>
                <Spinner size="md" tone="current" />
                Adding Passkey...
              </>
            ) : (
              <>
                <Icon name="fingerprint" className="text-icon-xl" />
                Add Passkey
              </>
            )}
          </Button>
          <Button
            type="button"
            variant={passkeyEnabled ? "cta" : "link"}
            size="cta-lg"
            onClick={onContinue}
          >
            {passkeyEnabled ? "Continue" : "Skip for now"}
            <Icon name="arrow_forward" className="font-bold text-icon-xl" />
          </Button>
        </div>
      </main>
    </OnboardingStepLayout>
  );
}
