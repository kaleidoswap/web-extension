/**
 * Intents quote review — direction, min, fee bps, net, refund locktime.
 */

import { useTranslation } from "react-i18next";
import { Button, Icon, InfoPanel, SummaryRows, ToneBadge } from "kaleido-ui";
import { computeRefundCountdown, formatRefundCountdown } from "@/lib/transfers/refund-countdown";
import { formatSats } from "@/lib/intents/format-sats";

export type IntentsDirection = "ark_to_ln" | "ln_to_ark";

export interface IntentsQuoteViewModel {
  direction: IntentsDirection;
  amountSats: number;
  minAmountSats?: number;
  balanceSats?: number;
  feeSats: number;
  feeBps?: number;
  netSats: number;
  solverName: string;
  refundLocktime?: number;
  /** Liquidity sats when known — hide when undefined. */
  liquiditySats?: number;
  canPay?: boolean;
}

export function IntentsDirectionToggle({
  value,
  onChange,
}: {
  value: IntentsDirection;
  onChange: (d: IntentsDirection) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex gap-2 rounded-xl bg-card/60 p-1" data-testid="intents-direction-toggle">
      {(
        [
          ["ark_to_ln", t("paymentsUx.dirArkToLn")],
          ["ln_to_ark", t("paymentsUx.dirLnToArk")],
        ] as const
      ).map(([id, label]) => (
        <button
          key={id}
          type="button"
          onClick={() => onChange(id)}
          className={`flex-1 rounded-lg px-3 py-2 text-xs font-semibold transition ${
            value === id
              ? "border border-primary bg-primary/10 text-primary"
              : "text-muted-foreground"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function IntentsQuoteCard({
  quote,
  onConfirm,
  confirmLabel,
}: {
  quote: IntentsQuoteViewModel;
  onConfirm?: () => void;
  confirmLabel?: string;
}) {
  const { t } = useTranslation();
  const countdown = computeRefundCountdown(quote.refundLocktime);
  const feeLabel =
    quote.feeBps != null
      ? `${(quote.feeBps / 100).toFixed(quote.feeBps % 100 === 0 ? 0 : 1)}% · ${quote.feeBps} bps · ${formatSats(quote.feeSats)} sat`
      : `${formatSats(quote.feeSats)} sat`;

  return (
    <div className="space-y-4" data-testid="intents-quote-card">
      <div className="space-y-1 rounded-2xl bg-card/70 p-4">
        <p className="text-xxs font-bold uppercase tracking-wider text-muted-foreground">
          {t("paymentsUx.amountToSwap")}
        </p>
        <p className="text-xl font-bold">{formatSats(quote.amountSats)} sat</p>
        <p className="text-xxs text-muted-foreground">
          {quote.minAmountSats != null
            ? t("paymentsUx.minAndBalance", {
                min: formatSats(quote.minAmountSats),
                balance: formatSats(quote.balanceSats ?? 0),
              })
            : null}
        </p>
      </div>

      <div className="rounded-2xl bg-card/70 p-4">
        <SummaryRows
          rows={[
            { label: t("paymentsUx.solverFee"), value: feeLabel },
            {
              label:
                quote.direction === "ark_to_ln"
                  ? t("paymentsUx.netReceivedLn")
                  : t("paymentsUx.netOnArkade"),
              value: `${formatSats(quote.netSats)} sat`,
              tone: "success",
            },
            { label: t("paymentsUx.solver"), value: quote.solverName },
          ]}
        />
        {countdown && !countdown.ready && (
          <p className="mt-3 flex items-start gap-2 text-xxs text-warning">
            <Icon name="warning" size="sm" />
            {t("paymentsUx.refundableAfter", {
              time: formatRefundCountdown(countdown),
            })}
          </p>
        )}
      </div>

      {quote.canPay !== false && (
        <div className="flex items-start gap-3 rounded-2xl border border-dashed border-primary/40 bg-card/40 p-4">
          <div className="flex h-8 w-8 items-center justify-center rounded-full bg-primary/20">
            <Icon name="check" className="text-primary" size="sm" />
          </div>
          <div>
            <p className="text-xs font-semibold text-primary">{t("paymentsUx.makerCanPay")}</p>
            <p className="text-xxs text-muted-foreground">
              {quote.liquiditySats != null
                ? t("paymentsUx.liquidityVerified", {
                    amount: formatSats(quote.liquiditySats),
                  })
                : t("paymentsUx.liquidityVerifiedGeneric")}
            </p>
          </div>
        </div>
      )}

      {onConfirm && (
        <Button className="w-full" onClick={onConfirm} data-testid="intents-confirm-swap">
          <Icon name="swap_horiz" size="sm" />
          {confirmLabel ?? t("paymentsUx.confirmSwap")}
        </Button>
      )}
    </div>
  );
}

void ToneBadge;
void InfoPanel;
