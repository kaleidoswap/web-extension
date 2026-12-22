import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Icon, Switch } from "kaleido-ui";
import { chromeStorage } from "@/lib/runtime/chrome-storage";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { NetworkBadgeWrapper } from "../shared/NetworkBadgeWrapper";
import { Spinner } from "../shared/spinner";
import { OnboardingStepDots } from "./OnboardingStepDots";
import { OnboardingStepLayout } from "./OnboardingStepLayout";
import type { OnboardingAccountChoice } from "./account-choice";
import type { OnboardingProgress } from "./onboarding-progress";

const OPTIONAL_ACCOUNTS = [
  { key: "spark", badge: "Spark" },
  { key: "arkade", badge: "Arkade" },
  { key: "liquid", badge: "Liquid" },
] as const;

interface OnboardingAccountsProps {
  initial: OnboardingAccountChoice;
  progress: OnboardingProgress;
  onBack: () => void;
  onContinue: (choice: OnboardingAccountChoice, vssEnabled: boolean) => void | Promise<void>;
  /** Offered when creating a wallet; an import picks its networks on the phrase screen. */
  testNetworks?: { checked: boolean; onChange: (checked: boolean) => void };
}

/**
 * Bitcoin and USDT on Bitcoin are always on; the other accounts are opt-in.
 * RGB cloud backup is not asked here: it is on unless the user already turned it
 * off, and is managed in Settings.
 */
export function OnboardingAccounts({
  initial,
  progress,
  onBack,
  onContinue,
  testNetworks,
}: OnboardingAccountsProps) {
  const { t } = useTranslation();
  const [choice, setChoice] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [backupEnabled, setBackupEnabled] = useState<boolean | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(testNetworks?.checked === true);
  useEffect(() => {
    void chromeStorage
      .get<{ protocols?: { rgbL1?: { vssEnabled?: boolean } } }>(STORAGE_KEYS.PROTOCOLS)
      .then(({ protocols }) => {
        setBackupEnabled(protocols?.rgbL1?.vssEnabled !== false);
      })
      .catch(() => setBackupEnabled(false));
  }, []);

  const handleContinue = async () => {
    if (backupEnabled === null) return;
    setSaving(true);
    try {
      await onContinue(choice, backupEnabled);
    } finally {
      setSaving(false);
    }
  };

  return (
    <OnboardingStepLayout
      title={t("onboardingAccounts.title")}
      onBack={onBack}
      headerRight={<OnboardingStepDots {...progress} />}
      viewportClassName="flex flex-col px-6"
      footer={
        <Button
          variant="cta"
          size="cta-lg"
          disabled={saving || backupEnabled === null}
          onClick={() => void handleContinue()}
          data-testid="onboarding-accounts-continue"
        >
          {t("walletUx.continue")}
          {saving ? (
            <Spinner size="md" tone="current" />
          ) : (
            <Icon name="arrow_forward" className="font-bold text-icon-xl" />
          )}
        </Button>
      }
    >
      <div data-testid="onboarding-accounts" className="flex flex-1 flex-col gap-4 py-4">
        <div className="text-center">
          <h1 className="mb-1 text-lg font-bold text-white">{t("onboardingAccounts.heading")}</h1>
          <p className="px-2 text-xs text-muted-foreground">{t("onboardingAccounts.hint")}</p>
        </div>

        <div
          data-testid="onboarding-account-bitcoin"
          className="flex items-center gap-3 rounded-2xl border border-primary/30 bg-primary/[0.06] p-4"
        >
          <NetworkBadgeWrapper network="RGB-L1" size="md" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold text-foreground">
              {t("onboardingAccounts.bitcoinTitle")}
            </p>
            <p className="text-xs text-white/75">{t("onboardingAccounts.bitcoinDescription")}</p>
          </div>
          <span className="shrink-0 rounded-full bg-primary/15 px-2 py-0.5 text-xxs font-bold uppercase tracking-wider text-primary">
            {t("onboardingAccounts.alwaysOn")}
          </span>
        </div>

        <div className="flex flex-col gap-2">
          {OPTIONAL_ACCOUNTS.map(({ key, badge }) => {
            const label = t(`onboardingAccounts.${key}Title`);
            return (
              <div
                key={key}
                data-testid={`onboarding-account-${key}`}
                className="flex items-center gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.04] p-4"
              >
                <NetworkBadgeWrapper network={badge} size="md" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold text-foreground">{label}</p>
                  <p className="text-xs text-white/75">
                    {t(`onboardingAccounts.${key}Description`)}
                  </p>
                </div>
                <Switch
                  aria-label={label}
                  checked={choice[key]}
                  onCheckedChange={(checked) => setChoice((prev) => ({ ...prev, [key]: checked }))}
                />
              </div>
            );
          })}
        </div>

        <p className="text-center text-xs text-white/70">{t("onboardingAccounts.later")}</p>

        {testNetworks && (
          <div className="flex flex-col gap-2">
            <button
              type="button"
              aria-expanded={advancedOpen}
              aria-controls="onboarding-advanced"
              onClick={() => setAdvancedOpen((open) => !open)}
              data-testid="onboarding-advanced-toggle"
              className="mx-auto flex items-center gap-1 text-xs font-bold text-white/70 hover:text-white"
            >
              {t("onboardingAccounts.advanced")}
              <Icon name={advancedOpen ? "expand_less" : "expand_more"} className="text-icon-md" />
            </button>
            {advancedOpen && (
              <div
                id="onboarding-advanced"
                data-testid="onboarding-test-networks"
                className="flex items-center gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.04] p-4"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold text-foreground">
                    {t("onboardingAccounts.testNetworksTitle")}
                  </p>
                  <p className="text-xs text-white/75">
                    {t("onboardingAccounts.testNetworksDescription")}
                  </p>
                </div>
                <Switch
                  aria-label={t("onboardingAccounts.testNetworksTitle")}
                  checked={testNetworks.checked}
                  onCheckedChange={testNetworks.onChange}
                />
              </div>
            )}
          </div>
        )}
      </div>
    </OnboardingStepLayout>
  );
}
