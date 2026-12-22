/**
 * An Arkade Intents swap on screen, in the same shape as a maker swap: the
 * route as coins on a rail, a log of its steps and the refund safety net.
 */

import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button, Icon, PageHeader, ToneBadge, type SwapStepItem } from "kaleido-ui";
import { computeRefundCountdown, formatRefundCountdown } from "@/lib/transfers/refund-countdown";
import { formatSats } from "@/lib/intents/format-sats";
import { EventLog, RouteRail, SuccessCard } from "@/components/swap/progress/ProgressParts";
import type { AssetMark, LegState, ProgressEvent } from "@/components/swap/progress/progress-model";

export type IntentsSwapPhase =
  "quoted" | "funded" | "waiting_solver" | "paid" | "refund_ready" | "failed";

export interface IntentsSwapStatusModel {
  fromSats: number;
  toSats: number;
  directionLabel: string;
  /** Send: Arkade pays Lightning. Receive: Lightning lands on Arkade. */
  direction?: "send" | "receive";
  phase: IntentsSwapPhase;
  quotedAtLabel?: string;
  fundedAtLabel?: string;
  refundLocktime?: number;
  fundAmountSats?: number;
  /** Fallback banner (pre-funding only). */
  fallbackFrom?: string;
  fallbackTo?: string;
}

function buildSteps(
  phase: IntentsSwapPhase,
  t: (k: string, o?: Record<string, unknown>) => string,
  model: IntentsSwapStatusModel,
): SwapStepItem[] {
  const order: IntentsSwapPhase[] = ["quoted", "funded", "waiting_solver", "paid"];
  const idx = order.indexOf(
    phase === "refund_ready" || phase === "failed" ? "waiting_solver" : phase,
  );

  const statusAt = (i: number): SwapStepItem["status"] => {
    if (phase === "paid") return "done";
    if (phase === "failed" && i === 1) return "failed";
    if (i < idx) return "done";
    if (i === idx) return "active";
    return "pending";
  };

  return [
    {
      id: "quoted",
      label: t("paymentsUx.stepQuoted"),
      description: model.quotedAtLabel
        ? t("paymentsUx.stepQuotedDetail", { time: model.quotedAtLabel })
        : t("paymentsUx.stepQuotedDetailGeneric"),
      status: statusAt(0),
    },
    {
      id: "funded",
      label: t("paymentsUx.stepFunded"),
      description: model.fundedAtLabel
        ? t("paymentsUx.stepFundedDetail", { time: model.fundedAtLabel })
        : t("paymentsUx.stepFundedDetailGeneric"),
      status: statusAt(1),
    },
    {
      id: "waiting",
      label: t("paymentsUx.stepWaitingSolver"),
      description: t("paymentsUx.stepWaitingSolverDetail"),
      status: statusAt(2),
    },
    {
      id: "paid",
      label: t("paymentsUx.stepPaid"),
      description: t("paymentsUx.stepPaidDetail"),
      status: statusAt(3),
    },
  ];
}

function stepLegState(status: SwapStepItem["status"]): LegState {
  return status === "done" ? "done" : status === "active" ? "live" : "pending";
}

export function IntentsSwapStatus({
  model,
  onClose,
  onDetails,
  onBack,
  title,
  footer,
}: {
  model: IntentsSwapStatusModel;
  onClose: () => void;
  onDetails?: () => void;
  onBack?: () => void;
  /** Header title; defaults to "Swap in progress". */
  title?: string;
  /** Extra content under the timeline (e.g. a settled receipt). */
  footer?: ReactNode;
}) {
  const { t } = useTranslation();
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 30_000);
    return () => clearInterval(id);
  }, []);
  const countdown = computeRefundCountdown(model.refundLocktime, now);
  const steps = buildSteps(
    model.phase,
    t as (k: string, o?: Record<string, unknown>) => string,
    model,
  );
  const receive = model.direction === "receive";
  const fromMark: AssetMark = { ticker: "BTC", network: receive ? "LN" : "Arkade" };
  const toMark: AssetMark = { ticker: "BTC", network: receive ? "Arkade" : "LN" };
  const events: ProgressEvent[] = steps.map((step) => ({
    id: step.id,
    title: String(step.label),
    detail: typeof step.description === "string" ? step.description : undefined,
    state: stepLegState(step.status),
    asset: step.id === "paid" ? toMark : fromMark,
  }));
  const railLeg: LegState =
    model.phase === "paid" ? "done" : model.phase === "quoted" ? "pending" : "live";

  return (
    <div
      className="flex h-screen flex-col overflow-hidden bg-background font-display text-foreground"
      data-testid="intents-swap-status"
    >
      <span role="status" className="sr-only">
        {title ?? t("paymentsUx.swapInProgress")}
      </span>
      <PageHeader
        className="[&_.truncate]:whitespace-normal [&_.truncate]:overflow-visible [&_.truncate]:break-words"
        title={title ?? t("paymentsUx.swapInProgress")}
        onBack={onBack ?? onClose}
        right={
          <ToneBadge tone={model.fallbackFrom ? "warning" : "info"}>
            {model.fallbackFrom ? t("paymentsUx.fallback") : t("paymentsUx.intents")}
          </ToneBadge>
        }
      />
      <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 pb-28 pt-4 [&>*]:shrink-0">
        {model.fallbackFrom && model.fallbackTo && (
          <div
            className="space-y-1 rounded-2xl border border-dashed border-primary/40 bg-card/40 p-4"
            data-testid="intents-fallback-banner"
          >
            <div className="flex items-center gap-2">
              <Icon name="sync" className="text-warning" />
              <p className="text-xs font-semibold">
                {t("paymentsUx.fallbackHeading", {
                  from: model.fallbackFrom,
                  to: model.fallbackTo,
                })}
              </p>
            </div>
            <p className="text-xxs text-muted-foreground">{t("paymentsUx.fallbackDetail")}</p>
          </div>
        )}

        {model.phase === "paid" ? (
          <SuccessCard
            eyebrow={t("paymentsUx.stepPaid")}
            amount={formatSats(model.toSats)}
            unit="sat"
            detail={model.directionLabel}
            asset={toMark}
            fromAsset={fromMark}
          />
        ) : (
          <>
            <RouteRail
              nodes={[
                {
                  ticker: "BTC",
                  network: receive ? "LN" : "Arkade",
                  label: receive ? "Lightning" : "Arkade",
                  sub: `${formatSats(model.fromSats)} sat`,
                },
                {
                  ticker: "BTC",
                  network: receive ? "Arkade" : "LN",
                  label: receive ? "Arkade" : "Lightning",
                  sub: `${formatSats(model.toSats)} sat`,
                },
              ]}
              legs={[railLeg]}
            />
            <div className="flex flex-col items-center gap-0.5 text-center">
              <span className="text-3xl font-extrabold tabular-nums tracking-tight">
                {formatSats(model.toSats)}
                <span className="ml-1.5 text-base font-bold text-muted-foreground">sat</span>
              </span>
              <span className="text-xs text-muted-foreground">{model.directionLabel}</span>
            </div>
          </>
        )}

        <EventLog events={events} />

        {countdown && !countdown.ready && model.phase !== "paid" && (
          // Informational while the swap runs: the refund is a safety net, not
          // something the user needs to act on yet.
          <div
            className="space-y-1 rounded-2xl bg-card/70 p-4"
            data-testid="intents-refund-countdown"
          >
            <p className="flex items-center gap-2 text-xs font-semibold">
              <Icon name="schedule" size="sm" className="text-muted-foreground" />
              {t("paymentsUx.refundAvailableIn", {
                time: formatRefundCountdown(countdown),
              })}
            </p>
            <p className="text-xxs text-muted-foreground">
              {t("paymentsUx.refundAvailableDetail", {
                amount: formatSats(model.fundAmountSats ?? model.fromSats),
              })}
            </p>
          </div>
        )}

        {footer}

        {model.fallbackFrom && (
          <div className="flex items-center gap-2 rounded-xl bg-primary/10 px-3 py-2.5 text-xxs font-medium text-primary">
            <Icon name="shield" size="sm" />
            {t("paymentsUx.fallbackFundsSafe")}
          </div>
        )}
      </div>

      <div className="absolute inset-x-0 bottom-0 flex gap-2 border-t border-border/40 bg-background/95 px-5 py-4">
        {model.fallbackFrom ? (
          <>
            <Button variant="outline" className="flex-1" onClick={onClose}>
              {t("common.cancel", { defaultValue: "Cancel" })}
            </Button>
            {onDetails && (
              <Button className="flex-1" onClick={onDetails}>
                {t("paymentsUx.continue")}
              </Button>
            )}
          </>
        ) : (
          // Nothing to decide while the swap runs: one way out. Copying the
          // details lives with the identifiers, where the user sees them.
          <Button
            variant={model.phase === "paid" ? "default" : "surface"}
            className="flex-1"
            onClick={onClose}
          >
            {t("arkadeLive.done")}
          </Button>
        )}
      </div>
    </div>
  );
}
