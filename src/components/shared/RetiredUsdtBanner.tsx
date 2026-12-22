import { useState } from "react";
import { AlertBanner, useToast } from "kaleido-ui";
import { useTranslation } from "react-i18next";
import { confirmAction } from "@/lib/confirm-action";
import { holdsRetiredUsdt } from "@/lib/assets/retired-usdt";
import { log } from "@/lib/log";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { useWalletStore } from "@/store/wallet-store";

/**
 * Tells a holder of the retired Mutinynet test USDT that it no longer moves,
 * and lets them start a new RGB wallet on the same seed.
 */
export function RetiredUsdtBanner() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const assets = useWalletStore((s) => s.assetInventory);
  const loadAssets = useWalletStore((s) => s.loadAssets);
  const [starting, setStarting] = useState(false);
  if (!holdsRetiredUsdt(assets)) return null;

  const startNewWallet = async () => {
    const confirmed = await confirmAction(t("rgbUx.retiredUsdtConfirmBody"), {
      title: t("rgbUx.retiredUsdtConfirmTitle"),
      confirmLabel: t("rgbUx.retiredUsdtStartNew"),
      keepLabel: t("common.cancel"),
    });
    if (!confirmed) return;
    setStarting(true);
    try {
      await backgroundApi.startNewRgbL1Wallet();
      await loadAssets({ force: true });
      toast({ title: t("rgbUx.retiredUsdtStarted") });
    } catch (error) {
      log.error("[RGB-L1] new wallet failed:", error);
      toast({
        title: t("rgbUx.retiredUsdtStartFailed"),
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="px-3 pt-1" role="status" aria-live="polite" data-testid="retired-usdt-banner">
      <AlertBanner variant="warning" icon="warning" className="items-start">
        <div className="min-w-0">
          <p className="text-xs font-bold">{t("rgbUx.retiredUsdtTitle")}</p>
          <p className="mt-0.5 text-xxs leading-snug text-white/70">{t("rgbUx.retiredUsdtHint")}</p>
          <button
            type="button"
            disabled={starting}
            onClick={() => void startNewWallet()}
            data-testid="retired-usdt-start-new"
            className="mt-2 rounded-full bg-white/10 px-3 py-1 text-xxs font-bold text-white hover:bg-white/15 disabled:opacity-50"
          >
            {t("rgbUx.retiredUsdtStartNew")}
          </button>
        </div>
      </AlertBanner>
    </div>
  );
}
