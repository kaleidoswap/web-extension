/**
 * Friendly NoRoute / routing-failure screen.
 */

import { useTranslation } from "react-i18next";
import { Button, Icon, PageHeader, ToneBadge } from "kaleido-ui";
import type { PaymentErrorCopy } from "@/lib/transfers/payment-error-mapping";
import { ActiveLayerPill, type SendLayer } from "./ActiveLayerBar";

export function PaymentNoRouteError({
  copy,
  layer = "LIGHTNING",
  networkLabel,
  suggestedAmountSats,
  failedAmountSats,
  onClose,
  onRetry,
  onBack,
}: {
  copy: PaymentErrorCopy;
  layer?: SendLayer;
  networkLabel?: string;
  suggestedAmountSats?: number;
  failedAmountSats?: number;
  onClose: () => void;
  onRetry?: () => void;
  onBack?: () => void;
}) {
  const { t } = useTranslation();
  const suggestions =
    copy.kind === "no_route"
      ? [
          {
            icon: "refresh" as const,
            title: t("paymentsUx.noRouteTrySmaller"),
            detail:
              suggestedAmountSats && failedAmountSats
                ? t("paymentsUx.noRouteTrySmallerDetail", {
                    smaller: suggestedAmountSats.toLocaleString(),
                    amount: failedAmountSats.toLocaleString(),
                  })
                : t("paymentsUx.noRouteTrySmallerDetailGeneric"),
          },
          {
            icon: "layers" as const,
            title: t("paymentsUx.noRouteOtherLayer"),
            detail: t("paymentsUx.noRouteOtherLayerDetail"),
          },
          {
            icon: "schedule" as const,
            title: t("paymentsUx.noRouteLater"),
            detail: t("paymentsUx.noRouteLaterDetail"),
          },
        ]
      : copy.suggestions.map((s, i) => ({
          icon: "info" as const,
          title: s,
          detail: "",
          key: i,
        }));

  return (
    <div
      className="flex h-screen flex-col overflow-hidden bg-background font-display text-foreground"
      data-testid="payment-no-route-error"
    >
      <PageHeader
        title={t("paymentsUx.paymentFailed")}
        onBack={onBack ?? onClose}
        right={<ActiveLayerPill layer={layer} networkLabel={networkLabel} />}
      />
      <div className="flex flex-1 flex-col items-center gap-4 overflow-y-auto px-5 pb-28 pt-6">
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-destructive/20">
          <Icon name="close" className="text-icon-3xl text-destructive" />
        </div>
        <div className="space-y-2 text-center">
          <h2 className="text-base font-bold">
            {copy.kind === "no_route" ? t("paymentsUx.noRouteTitle") : copy.headline}
          </h2>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {copy.kind === "no_route" ? t("paymentsUx.noRouteDetail") : copy.detail}
          </p>
        </div>

        {copy.kind === "no_route" && (
          <div className="w-full space-y-3 rounded-2xl border border-dashed border-primary/40 bg-card/40 p-4">
            <p className="text-xxs font-bold uppercase tracking-wider text-muted-foreground">
              {t("paymentsUx.whatYouCanDo")}
            </p>
            {suggestions.map((s) => (
              <div key={s.title} className="flex gap-3">
                <Icon name={s.icon} className="mt-0.5 text-icon-sm text-primary" />
                <div>
                  <p className="text-xs font-semibold">{s.title}</p>
                  {"detail" in s && s.detail ? (
                    <p className="text-xxs text-muted-foreground">{s.detail}</p>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        )}

        {copy.fundsSafe && (
          <div className="flex w-full items-center gap-2 rounded-xl bg-primary/10 px-3 py-2.5 text-xxs font-medium text-primary">
            <Icon name="shield" size="sm" />
            {t("paymentsUx.fundsSafe")}
          </div>
        )}
      </div>

      <div className="absolute inset-x-0 bottom-0 flex gap-2 border-t border-border/40 bg-background/95 px-5 py-4">
        <Button variant="secondary" className="flex-1" onClick={onClose}>
          {t("common.close")}
        </Button>
        {onRetry && (
          <Button className="flex-1" onClick={onRetry}>
            {t("paymentsUx.retry")}
          </Button>
        )}
      </div>
    </div>
  );
}

// Silence unused ToneBadge if tree-shaken oddly
void ToneBadge;
