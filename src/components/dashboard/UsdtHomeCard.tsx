import { useTranslation } from "react-i18next";
import { Icon } from "kaleido-ui";

interface UsdtHomeCardProps {
  onReceive: () => void;
  /** Set when the account that receives is not on mainnet. */
  testNetworkLabel?: string;
  /** Dismiss the card; it comes back once the wallet holds USDT as a regular asset. */
  onHide?: () => void;
}

/**
 * USDT on Bitcoin, offered until the wallet holds some over RGB: from then on
 * it is an ordinary RGB asset in the list.
 */
export function UsdtHomeCard({ onReceive, testNetworkLabel, onHide }: UsdtHomeCardProps) {
  const { t } = useTranslation();

  return (
    <section
      data-testid="usdt-home-card"
      aria-label={t("usdtHome.title")}
      className="rounded-2xl border border-white/[0.08] bg-white/[0.04] p-4"
    >
      <div className="flex items-center gap-3">
        <img src="/icons/crypto/usdt.png" alt="" className="size-10 shrink-0 rounded-full" />
        <div className="min-w-0 flex-1">
          <p className="text-base font-bold text-foreground">{t("usdtHome.title")}</p>
          <p className="text-xs text-white/75">{t("usdtHome.subtitle")}</p>
        </div>
        {testNetworkLabel && (
          <span
            data-testid="usdt-home-network"
            className="shrink-0 rounded-full bg-warning/15 px-2 py-0.5 text-xxs font-bold uppercase tracking-wider text-warning"
          >
            {testNetworkLabel}
          </span>
        )}
        {onHide && (
          <button
            type="button"
            data-testid="usdt-home-hide"
            aria-label={t("usdtHome.hide")}
            title={t("usdtHome.hide")}
            onClick={onHide}
            className="-mr-1 -mt-1 flex size-8 shrink-0 items-center justify-center self-start rounded-full text-white/55 transition-colors hover:bg-white/10 hover:text-white"
          >
            <Icon name="close" className="text-icon-md" />
          </button>
        )}
      </div>

      <p className="mt-3 text-sm text-white/70">{t("usdtHome.empty")}</p>

      <button
        type="button"
        data-testid="usdt-home-receive"
        onClick={onReceive}
        className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-xl bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90"
      >
        <Icon name="arrow_downward" className="text-icon-sm" />
        {t("usdtHome.receive")}
      </button>
    </section>
  );
}
