import { AlertBanner } from "kaleido-ui";
import { useTranslation } from "react-i18next";
import { useRgbL1Outdated } from "@/hooks/use-rgb-l1-outdated";
import { useWalletStore } from "@/store/wallet-store";

export function RgbL1OutdatedBanner({ connected }: { connected: boolean }) {
  const { t } = useTranslation();
  const outdated = useRgbL1Outdated();
  const setCurrentView = useWalletStore((s) => s.setCurrentView);
  if (connected || !outdated) return null;

  return (
    <div className="px-3 pt-1" role="status" aria-live="polite" data-testid="rgb-outdated-banner">
      <AlertBanner variant="warning" icon="warning" className="items-start">
        <div className="min-w-0">
          <p className="text-xs font-bold">{t("rgbUx.pausedTitle")}</p>
          <p className="mt-0.5 text-xxs leading-snug text-white/70">{t("rgbUx.pausedHint")}</p>
          <button
            type="button"
            onClick={() => setCurrentView("settings-rgb-backup")}
            className="mt-2 rounded-full bg-white/10 px-3 py-1 text-xxs font-bold text-white hover:bg-white/15"
          >
            {t("rgbUx.pausedOpen")}
          </button>
        </div>
      </AlertBanner>
    </div>
  );
}
