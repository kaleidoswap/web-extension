/**
 * Refund-ready CTA + readable refund error screens.
 */

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button, Icon, PageHeader, SummaryRows, ToneBadge } from "kaleido-ui";
import type { RefundErrorCopy } from "@/lib/intents/refund-error-mapping";
import { formatSats } from "@/lib/intents/format-sats";

export function IntentsRefundReady({
  lockedSats,
  feeSats,
  solverExpiryLabel,
  onRefund,
  busy,
  onBack,
}: {
  /** Gross lockup: the refund returns all of it, fee included. */
  lockedSats: number;
  feeSats: number;
  solverExpiryLabel?: string;
  onRefund: () => void;
  busy?: boolean;
  onBack?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="flex h-screen flex-col overflow-hidden bg-background font-display text-foreground"
      data-testid="intents-refund-ready"
    >
      <PageHeader
        title={t("paymentsUx.swapExpired")}
        onBack={onBack}
        right={<ToneBadge tone="warning">{t("paymentsUx.refundable")}</ToneBadge>}
      />
      <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 pb-28 pt-6">
        <div className="flex flex-col items-center gap-2 text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-warning/20">
            <Icon name="schedule" className="text-icon-3xl text-warning" />
          </div>
          <h2 className="text-base font-bold">{t("paymentsUx.solverDidNotPay")}</h2>
          <p className="text-xs text-muted-foreground">{t("paymentsUx.refundWindowOpen")}</p>
        </div>

        <div className="rounded-2xl bg-card/70 p-4">
          <SummaryRows
            rows={[
              {
                label: t("paymentsUx.lockedAmount"),
                value: `${formatSats(lockedSats)} sat`,
              },
              {
                label: t("paymentsUx.feeIncluded"),
                value: `${formatSats(feeSats)} sat`,
              },
              {
                label: t("paymentsUx.refundableTotal"),
                value: `${formatSats(lockedSats)} sat`,
                tone: "warning",
              },
              ...(solverExpiryLabel
                ? [{ label: t("paymentsUx.solverExpiry"), value: solverExpiryLabel }]
                : []),
            ]}
          />
        </div>

        <div className="space-y-1.5 rounded-2xl bg-card/40 p-4 text-xxs text-muted-foreground">
          <p>{t("paymentsUx.refundPressHint")}</p>
          <p>{t("paymentsUx.refundAutoHint")}</p>
        </div>
      </div>

      <div className="absolute inset-x-0 bottom-0 border-t border-border/40 bg-background/95 px-5 py-4">
        <Button
          className="w-full bg-warning text-background hover:bg-warning/90"
          disabled={busy}
          onClick={onRefund}
          data-testid="intents-refund-cta"
        >
          <Icon name="arrow_back" size="sm" />
          {t("paymentsUx.refundAmount", { amount: formatSats(lockedSats) })}
        </Button>
      </div>
    </div>
  );
}

export function IntentsRefundError({
  copy,
  swapIdPreview,
  details,
  phaseTrail,
  lockedSats,
  onCopy,
  copied,
  onRetry,
  onRecover,
  recoverBusy,
  onBack,
}: {
  copy: RefundErrorCopy;
  swapIdPreview?: string;
  /** Full, tap-to-copy ids; replaces the short preview when given. */
  details?: ReactNode;
  phaseTrail?: string;
  lockedSats?: number;
  onCopy?: () => void;
  /** The details were just copied: the button says so in place. */
  copied?: boolean;
  onRetry?: () => void;
  /**
   * VTXO recovery, offered only for `needs_recovery` — without it the screen
   * says "recover first" but the only action retries the refund, which the
   * swept batch refuses again.
   */
  onRecover?: () => void;
  recoverBusy?: boolean;
  onBack?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="flex h-screen flex-col overflow-hidden bg-background font-display text-foreground"
      data-testid="intents-refund-error"
    >
      <PageHeader
        title={t("paymentsUx.refundFailedTitle")}
        onBack={onBack}
        right={<ToneBadge tone="danger">{t("paymentsUx.errorBadge")}</ToneBadge>}
      />
      <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 pb-28 pt-6">
        <div className="flex flex-col items-center gap-2 text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-destructive/20">
            <Icon name="close" className="text-icon-3xl text-destructive" />
          </div>
          <h2 className="text-base font-bold">
            {copy.cause === "still_funded"
              ? t("paymentsUx.unableToRefund")
              : t(`arkadeLive.refundError.${copy.cause}.headline`)}
          </h2>
        </div>

        <div className="space-y-3 rounded-2xl border border-dashed border-primary/40 bg-card/40 p-4">
          <div>
            <p className="text-xxs font-bold uppercase tracking-wider text-muted-foreground">
              {t("paymentsUx.cause")}
            </p>
            <p className="text-xs font-semibold">
              {copy.cause === "still_funded"
                ? t("paymentsUx.causeStillFunded")
                : t(`arkadeLive.refundError.${copy.cause}.cause`)}
            </p>
            {copy.cause === "still_funded" && (
              <p className="mt-1 text-xxs text-muted-foreground">
                {t("paymentsUx.causeStillFundedDetail")}
              </p>
            )}
          </div>
          <div>
            <p className="text-xxs font-bold uppercase tracking-wider text-muted-foreground">
              {t("paymentsUx.whatToDo")}
            </p>
            <p className="text-xxs text-muted-foreground">
              {copy.cause === "still_funded"
                ? t("paymentsUx.whatToDoStillFunded")
                : t(`arkadeLive.refundError.${copy.cause}.whatToDo`)}
            </p>
          </div>
        </div>

        {copy.fundsSafe && (
          <div className="flex items-center gap-2 rounded-xl bg-primary/10 px-3 py-2.5 text-xxs font-medium text-primary">
            <Icon name="shield" size="sm" />
            {lockedSats != null
              ? t("paymentsUx.fundsSafeLockup", { amount: formatSats(lockedSats) })
              : t("paymentsUx.fundsSafeLockupGeneric")}
          </div>
        )}

        {details}
        {!details && (swapIdPreview || phaseTrail) && (
          <div className="rounded-2xl bg-card/70 p-4 font-mono text-xxs">
            {swapIdPreview && (
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">{t("paymentsUx.swapId")}</span>
                <span>{swapIdPreview}</span>
              </div>
            )}
            {phaseTrail && (
              <div className="mt-2 flex justify-between gap-2">
                <span className="text-muted-foreground">{t("paymentsUx.phase")}</span>
                <span>{phaseTrail}</span>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="absolute inset-x-0 bottom-0 flex gap-2 border-t border-border/40 bg-background/95 px-5 py-4">
        {onCopy && (
          <Button
            variant="secondary"
            className="flex-1"
            onClick={onCopy}
            data-copied={copied ? "true" : undefined}
          >
            <Icon name={copied ? "check" : "content_copy"} size="sm" />
            {copied ? t("arkadeLive.detailsCopied") : t("paymentsUx.copyDetails")}
          </Button>
        )}
        {onRecover ? (
          <Button
            className="flex-1 bg-warning text-background hover:bg-warning/90"
            disabled={recoverBusy}
            onClick={onRecover}
            data-testid="intents-recover-cta"
          >
            <Icon name="restore" size="sm" />
            {t("arkadeLive.recoverVtxos")}
          </Button>
        ) : (
          onRetry && (
            <Button className="flex-1" onClick={onRetry}>
              <Icon name="refresh" size="sm" />
              {t("paymentsUx.retry")}
            </Button>
          )
        )}
      </div>
    </div>
  );
}
