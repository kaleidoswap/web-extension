import { useTranslation } from "react-i18next";
import { Button, Icon, cn } from "kaleido-ui";
import { Spinner } from "@/components/shared/spinner";
import type { BitcoinUnit } from "@/lib/assets/bitcoin-units";
import { SwapAssetIcon } from "./SwapAssetIcon";
import {
  DEFAULT_FLASHNET_SLIPPAGE_BPS,
  formatFlashnetMinReceived,
  formatQuoteFee,
  formatQuoteFromAmount,
  formatQuoteId,
  formatQuotePrice,
  formatQuoteToAmount,
  formatSlippageBps,
  getQuoteVenueLabel,
  isBtcTicker,
  isFlashnetQuote,
  isQuoteValid,
  type SwapQuoteView,
} from "./swap-model";
import type { SwapSelectorNetwork } from "./swap-selector-options";

interface SwapReviewProps {
  reviewQuote: SwapQuoteView | null;
  quoteError?: string | null;
  fromTicker: string;
  toTicker: string;
  fromNetwork: SwapSelectorNetwork | null;
  toNetwork: SwapSelectorNetwork | null;
  fromAssetNetwork?: string;
  toAssetNetwork?: string;
  bitcoinUnit: BitcoinUnit;
  fromUnitLabel: string;
  isLoadingQuote: boolean;
  quoteSecsLeft: number | null;
  onBack: () => void;
  onConfirm: () => void;
  onRefreshQuote: () => void;
}

/** Unified swap review screen — consistent with MakerSwapReview across all venues. */
export function SwapReview({
  reviewQuote,
  quoteError,
  fromTicker,
  toTicker,
  fromNetwork,
  toNetwork,
  fromAssetNetwork,
  toAssetNetwork,
  bitcoinUnit,
  fromUnitLabel,
  isLoadingQuote,
  quoteSecsLeft,
  onBack,
  onConfirm,
  onRefreshQuote,
}: SwapReviewProps) {
  const { t } = useTranslation();
  const quoteValid = reviewQuote ? isQuoteValid(reviewQuote) : false;
  const quoteUrgent = quoteSecsLeft !== null && quoteSecsLeft <= 15;
  const quoteLifetimeSecs =
    reviewQuote && reviewQuote.expires_at > reviewQuote.timestamp
      ? reviewQuote.expires_at - reviewQuote.timestamp
      : 30;
  const quotePct =
    quoteSecsLeft !== null
      ? Math.max(0, Math.min(100, Math.round((quoteSecsLeft / quoteLifetimeSecs) * 100)))
      : 0;

  return (
    <div
      className="animate-in fade-in zoom-in-95 space-y-3 duration-300"
      data-testid="swap-review"
      data-quote-id={reviewQuote?.rfq_id ?? ""}
      data-from-ticker={fromTicker}
      data-to-ticker={toTicker}
    >
      {!reviewQuote ? (
        <div className="flex flex-col items-center gap-4 py-12">
          <Icon name="warning" className="text-4xl text-warning" />
          <p className="text-sm text-muted-foreground">
            Quote unavailable. Please go back and try again.
          </p>
          <button type="button" onClick={onBack} className="text-sm text-primary underline">
            Go back
          </button>
        </div>
      ) : (
        <>
          <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-card/80">
            {quoteSecsLeft !== null && (
              <div className="h-1 w-full bg-white/[0.06]">
                <div
                  className={cn(
                    "h-full transition-all duration-700",
                    quoteUrgent ? "bg-warning" : "bg-primary",
                  )}
                  style={{ width: `${quotePct}%` }}
                />
              </div>
            )}

            <div className="space-y-1.5 p-4">
              <div className="flex items-center justify-between rounded-xl bg-background/50 px-3.5 py-2.5">
                <div className="flex items-center gap-3">
                  <SwapAssetIcon
                    ticker={fromTicker}
                    network={fromNetwork}
                    assetNetwork={fromAssetNetwork}
                    assetId={reviewQuote.from_asset.asset_id}
                    size={40}
                  />
                  <div className="flex flex-col leading-tight">
                    <span className="text-xxs font-bold uppercase tracking-wider text-muted-foreground">
                      You Pay
                    </span>
                    <span className="text-xs font-medium text-foreground/80">
                      {isBtcTicker(fromTicker) ? fromUnitLabel : fromTicker}
                    </span>
                  </div>
                </div>
                <span className="max-w-full truncate text-lg font-bold tabular-nums text-foreground">
                  {formatQuoteFromAmount(reviewQuote, bitcoinUnit)}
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
                    ticker={reviewQuote.to_asset.ticker}
                    network={toNetwork}
                    assetNetwork={toAssetNetwork}
                    assetId={reviewQuote.to_asset.asset_id}
                    size={40}
                  />
                  <div className="flex flex-col leading-tight">
                    <span className="text-xxs font-bold uppercase tracking-wider text-primary">
                      You Receive
                    </span>
                    <span className="text-xs font-medium text-primary/80">
                      {isBtcTicker(reviewQuote.to_asset.ticker)
                        ? bitcoinUnit === "BTC"
                          ? "BTC"
                          : bitcoinUnit === "mBTC"
                            ? "mBTC"
                            : "sats"
                        : reviewQuote.to_asset.ticker}
                    </span>
                  </div>
                </div>
                <span className="max-w-full truncate text-lg font-bold tabular-nums text-primary">
                  {formatQuoteToAmount(reviewQuote, bitcoinUnit)}
                </span>
              </div>
            </div>

            <div className="space-y-2.5 border-t border-white/[0.06] bg-background/40 px-4 py-3.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Provider</span>
                <span className="inline-flex items-center gap-1.5 font-semibold text-foreground/85">
                  <span
                    className={cn(
                      "size-1.5 rounded-full",
                      isFlashnetQuote(reviewQuote) ? "bg-network-spark" : "bg-primary",
                    )}
                    aria-hidden
                  />
                  {getQuoteVenueLabel(reviewQuote)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Rate</span>
                <span className="font-medium tabular-nums text-foreground/85">
                  1 {fromTicker} ≈ {formatQuotePrice(reviewQuote)} {toTicker}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Fee</span>
                <span className="font-medium tabular-nums text-foreground/85">
                  {formatQuoteFee(reviewQuote)}
                </span>
              </div>
              {isFlashnetQuote(reviewQuote) && (
                <>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Max slippage</span>
                    <span className="font-medium tabular-nums text-foreground/85">
                      {formatSlippageBps(DEFAULT_FLASHNET_SLIPPAGE_BPS)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Minimum received</span>
                    <span className="font-medium tabular-nums text-foreground/85">
                      {formatFlashnetMinReceived(reviewQuote, bitcoinUnit)}
                    </span>
                  </div>
                </>
              )}
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Expires</span>
                <span
                  className={cn(
                    "font-mono font-semibold tabular-nums",
                    quoteUrgent ? "text-warning" : "text-foreground/85",
                  )}
                  title={new Date(reviewQuote.expires_at * 1000).toLocaleTimeString()}
                >
                  {quoteSecsLeft !== null
                    ? `${Math.floor(quoteSecsLeft / 60)}:${String(quoteSecsLeft % 60).padStart(2, "0")}`
                    : "—"}
                </span>
              </div>

              <details className="border-t border-white/[0.06] pt-2 text-xs text-muted-foreground">
                <summary className="cursor-pointer select-none">
                  {t("makerSwap.technicalDetails")}
                </summary>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <span>Quote ID</span>
                  <span className="font-mono text-foreground/75" title={reviewQuote.rfq_id}>
                    {formatQuoteId(reviewQuote.rfq_id)}
                  </span>
                </div>
              </details>
            </div>

            {!quoteValid && !isLoadingQuote && (
              <div className="mx-3.5 mb-3 flex items-center gap-1.5 rounded-xl border border-warning/25 bg-warning/10 p-2.5 text-xs text-warning">
                <Icon name="warning" className="text-icon-md shrink-0" />
                {quoteError ?? "Quote expired — refresh to get a new rate."}
              </div>
            )}
            {!quoteValid && isLoadingQuote && (
              <div className="mx-3.5 mb-3 flex items-center gap-1.5 rounded-xl bg-white/[0.04] p-2.5 text-xs text-foreground/75">
                <Spinner size="sm" tone="current" />
                Refreshing quote…
              </div>
            )}
          </div>

          <Button
            variant="cta"
            size="cta"
            className="w-full"
            onClick={quoteValid ? onConfirm : onRefreshQuote}
            disabled={isLoadingQuote}
          >
            <span className="inline-flex items-center justify-center gap-2">
              {isLoadingQuote ? (
                <>
                  <Spinner size="md" tone="current" />
                  <span>Refreshing quote…</span>
                </>
              ) : quoteValid ? (
                <>
                  <Icon name="check_circle" className="text-icon-lg" />
                  <span>Confirm Swap</span>
                </>
              ) : (
                <>
                  <Icon name="refresh" className="text-icon-lg" />
                  <span>Refresh Quote</span>
                </>
              )}
            </span>
          </Button>
        </>
      )}
    </div>
  );
}
