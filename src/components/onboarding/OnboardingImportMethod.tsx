import { useTranslation } from "react-i18next";
import { AlertBanner, Icon, PageHeader, ScrollArea } from "kaleido-ui";

interface Props {
  passkeyAvailable: boolean;
  onRecoveryPhrase: () => void;
  onPasskey: () => void;
  onConnectPhone: () => void;
  onBack: () => void;
}

function MethodCard({
  icon,
  title,
  description,
  disabled,
  onClick,
  testId,
}: {
  icon: "key" | "fingerprint" | "qr_code_2";
  title: string;
  description: string;
  disabled?: boolean;
  onClick: () => void;
  testId: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
      className="flex w-full items-center gap-4 rounded-2xl border border-white/[0.08] bg-card p-5 text-left transition-colors hover:bg-accent disabled:opacity-50"
    >
      <Icon name={icon} className="text-primary text-icon-3xl" />
      <span className="min-w-0 flex-1">
        <span className="block text-base font-bold text-foreground">{title}</span>
        <span className="mt-1 block text-sm text-muted-foreground">{description}</span>
      </span>
      <Icon name="chevron_right" className="text-muted-foreground" />
    </button>
  );
}

/** Import entry point: a recovery phrase, a passkey, or the wallet on your phone. */
export function OnboardingImportMethod({
  passkeyAvailable,
  onRecoveryPhrase,
  onPasskey,
  onConnectPhone,
  onBack,
}: Props) {
  const { t } = useTranslation();
  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
      <PageHeader title="Import Existing Wallet" onBack={onBack} />
      <ScrollArea className="flex-1" viewportClassName="flex flex-col gap-3 px-5 py-6">
        <MethodCard
          testId="import-method-phrase"
          icon="key"
          title="Recovery phrase"
          description="Enter your 12 or 24-word recovery phrase"
          onClick={onRecoveryPhrase}
        />
        <MethodCard
          testId="import-method-passkey"
          icon="fingerprint"
          title="Existing passkey"
          description="Open the wallet you created with a passkey in this extension."
          disabled={!passkeyAvailable}
          onClick={onPasskey}
        />
        <MethodCard
          testId="import-method-phone"
          icon="qr_code_2"
          title={t("phoneWallet.connect")}
          description={t("phoneWallet.pairIntro")}
          onClick={onConnectPhone}
        />
        {!passkeyAvailable && (
          <AlertBanner variant="warning" className="bg-warning/10">
            {"Passkeys are unavailable here. Use a recovery phrase instead."}
          </AlertBanner>
        )}
      </ScrollArea>
    </div>
  );
}
