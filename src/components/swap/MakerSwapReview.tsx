import { useEffect, useState } from "react";
import { Spinner } from "@/components/shared/spinner";
import type { ArkadeMakerQuote } from "./arkade-maker-swap";
import { useTranslation } from "react-i18next";
import { Button, Icon, cn } from "kaleido-ui";

import { makerAssetArtwork } from "./swap-asset-logo";
import { SwapAssetIcon } from "./SwapAssetIcon";
import { formatSats, formatUsdt } from "./btc-lightning-model";
import {
  makerAssetOf,
  makerEndpointNetwork,
  partnerFeeText,
  usesLiquidFees,
  type MakerEstimate,
  type MakerRoute,
} from "./maker-routes";
import { routeEtaMinutes } from "./swap-eta";

interface MakerSwapReviewProps {
  route: MakerRoute;
  estimate: MakerEstimate;
  /** The swap environment, for the chain's block interval. */
  network: string;
  fromLabel: string;
  toLabel: string;
  isExecuting: boolean;
  error?: string | null;
  intentsQuote?: ArkadeMakerQuote | null;
  /** The maker's lockup carries the claim's L-BTC fee, priced in the quote. */
  lbtcFromLockup?: boolean;
  onConfirm: () => void;
}

/**
 * Unified review for maker-rs v2 & Arkade Intents routes, visually aligned
 * with SwapReview.
 */
export function MakerSwapReview({
  route,
  estimate,
  network,
  fromLabel,
  toLabel,
  isExecuting,
  error,
  intentsQuote,
  lbtcFromLockup = false,
  onConfirm,
}: MakerSwapReviewProps) {
  const { t } = useTranslation();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!intentsQuote) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [intentsQuote]);
  const intents = route.kind === "intents";
  const secondsLeft = Math.max(0, Math.floor((intentsQuote?.expiresAt ?? 0) - now / 1000));
  const quoteUnavailable = intents && (!intentsQuote || secondsLeft === 0);
  const intentsUrgent = intents && secondsLeft > 0 && secondsLeft <= 10;
  const usdt = route.to.ticker === "USDT";
  const receiveDecimals = estimate.receiveDecimals ?? 6;
  const sourceDecimals = estimate.sourceDecimals;
  const receiveText = usdt
    ? formatUsdt(estimate.receive, receiveDecimals)
    : formatSats(estimate.receive);
  const debitText =
    sourceDecimals !== undefined
      ? formatUsdt(estimate.debitSat, sourceDecimals)
      : formatSats(estimate.debitSat);
  const feeText = usdt
    ? estimate.feeSat > 0
      ? `${formatUsdt(estimate.feeUsdtUnits, receiveDecimals)} + ${formatSats(estimate.feeSat)}`
      : formatUsdt(estimate.feeUsdtUnits, receiveDecimals)
    : sourceDecimals !== undefined
      ? `≈ ${formatSats(estimate.feeSat)}`
      : `${formatSats(estimate.feeSat)} · ${((estimate.feeSat / estimate.debitSat) * 100).toFixed(2)}%`;
  const partnerFee = partnerFeeText(estimate);
  const etaMinutes = intents ? null : routeEtaMinutes(route, network);
  const lbtcFees = usesLiquidFees(route);
  const footnote =
    route.kind === "submarine"
      ? route.from.account === "LIQUID"
        ? t("makerSwap.liquidRecoveryNotice")
        : route.from.ticker === "USDT"
          ? "If the swap fails, your USDT is refunded."
          : "If the swap fails, your bitcoin is refunded after the timeout."
      : "Keep the wallet unlocked until the swap is claimed.";
  const networkFeeText = intents
    ? route.from.account === "ARKADE"
      ? t("makerSwap.feeIncluded")
      : t("makerSwap.lightningRoutingFee")
    : lbtcFromLockup
      ? t("makerSwap.feeIncluded")
      : lbtcFees
        ? "Paid in L-BTC"
        : route.kind === "submarine"
          ? "Extra, paid in BTC"
          : "Taken from amount received";

  return (
    <div
      className="animate-in fade-in zoom-in-95 space-y-3 duration-300"
      data-testid="swap-review"
      data-swap-venue="maker"
      data-swap-kind={route.kind}
    >
      <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-card/80">
        {intents && intentsQuote && (
          <div className="h-1 w-full bg-white/[0.06]">
            <div
              className={cn(
                "h-full transition-all duration-700",
                intentsUrgent ? "bg-warning" : "bg-primary",
              )}
              style={{
                width: `${Math.max(0, Math.min(100, Math.round((secondsLeft / 45) * 100)))}%`,
              }}
            />
          </div>
        )}

        <div className="space-y-1.5 p-4">
          <div className="flex items-center justify-between rounded-xl bg-background/50 px-3.5 py-2.5">
            <div className="flex items-center gap-3">
              <SwapAssetIcon
                ticker={route.from.ticker}
                network={makerEndpointNetwork(route.from)}
                {...makerAssetArtwork(makerAssetOf(route.from), network)}
                size={40}
              />
              <div className="flex flex-col leading-tight">
                <span className="text-xxs font-bold uppercase tracking-wider text-muted-foreground">
                  You Pay
                </span>
                <span className="text-xs font-medium text-foreground/80">{fromLabel}</span>
              </div>
            </div>
            <span className="max-w-full truncate text-lg font-bold tabular-nums text-foreground">
              {debitText}
            </span>
          </div>

          <div className="relative z-10 -my-2 flex justify-center">
            <div className="flex size-6 items-center justify-center rounded-full border-2 border-card bg-accent">
              <Icon name="arrow_downward" className="text-icon-sm text-primary" />
            </div>
          </div>

          <div className="flex items-center justify-between rounded-xl border border-primary/25 bg-primary/[0.08] px-3.5 py-2.5">
            <div className="flex items-center gap-3">
              <SwapAssetIcon
                ticker={route.to.ticker}
                network={makerEndpointNetwork(route.to)}
                {...makerAssetArtwork(makerAssetOf(route.to), network)}
                size={40}
              />
              <div className="flex flex-col leading-tight">
                <span className="text-xxs font-bold uppercase tracking-wider text-primary">
                  You Receive
                </span>
                <span className="text-xs font-medium text-primary/80">{toLabel}</span>
              </div>
            </div>
            <span className="max-w-full truncate text-lg font-bold tabular-nums text-primary">
              {(route.kind === "submarine" && !usdt) || intents ? receiveText : `≈ ${receiveText}`}
            </span>
          </div>
        </div>

        <div className="space-y-2.5 border-t border-white/[0.06] bg-background/40 px-4 py-3.5 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">Provider</span>
            <span className="inline-flex items-center gap-1.5 font-semibold text-foreground/85">
              <span
                className={cn("size-1.5 rounded-full", intents ? "bg-info" : "bg-primary")}
                aria-hidden
              />
              {intents ? (intentsQuote?.provider ?? "Arkade Intents") : "KaleidoSwap maker"}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">Swap fee</span>
            <span className="font-medium tabular-nums text-foreground/85">{feeText}</span>
          </div>
          {partnerFee && (
            <div
              className="flex items-center justify-between"
              data-testid="maker-review-partner-fee"
            >
              <span className="text-muted-foreground">{t("makerSwap.partnerFee")}</span>
              <span className="font-medium tabular-nums text-foreground/85">{partnerFee}</span>
            </div>
          )}
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">{t("makerSwap.etaLabel")}</span>
            <span
              className="font-medium tabular-nums text-foreground/85"
              data-testid="maker-review-eta"
            >
              {etaMinutes === null
                ? t("makerSwap.solverSettlement")
                : t("makerSwap.etaMinutes", { count: etaMinutes })}
            </span>
          </div>
          <div className="flex items-center justify-between" data-testid="maker-review-lbtc">
            <span className="text-muted-foreground">Network fee</span>
            <span className="font-medium text-foreground/85">{networkFeeText}</span>
          </div>
          {intents && (
            <div className="flex items-center justify-between" role="status">
              <span className="text-muted-foreground">Status</span>
              <span
                className={cn(
                  "font-mono font-semibold tabular-nums",
                  intentsUrgent || quoteUnavailable ? "text-warning" : "text-foreground/85",
                )}
              >
                {intentsQuote
                  ? secondsLeft > 0
                    ? t("makerSwap.quoteCountdown", { seconds: secondsLeft })
                    : t("makerSwap.quoteExpired")
                  : t(error ? "makerSwap.quoteUnavailable" : "makerSwap.requestingQuote")}
              </span>
            </div>
          )}
        </div>
      </div>

      <div className="flex items-start gap-2 px-1 text-xs leading-relaxed text-muted-foreground">
        <Icon name="shield" size="sm" className="mt-0.5 shrink-0 text-foreground/60" />
        <p>{intents ? t("makerSwap.backgroundNotice") : footnote}</p>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-xl border border-warning/25 bg-warning/10 p-3 text-xs text-warning"
        >
          {error}
        </p>
      )}

      <Button
        variant="cta"
        size="cta"
        className="w-full"
        onClick={onConfirm}
        disabled={isExecuting || quoteUnavailable}
      >
        <span className="inline-flex items-center justify-center gap-2">
          {isExecuting ? (
            <>
              <Spinner size="md" tone="current" />
              <span>Processing…</span>
            </>
          ) : (
            <>
              <Icon name="check_circle" className="text-icon-lg" />
              <span>Confirm Swap</span>
            </>
          )}
        </span>
      </Button>
    </div>
  );
}
