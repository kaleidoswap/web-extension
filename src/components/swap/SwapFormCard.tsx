import { useState, type ReactNode } from "react";
import {
  AssetSelector,
  Button,
  Icon,
  cn,
  type AssetSelectorCategory,
  type AssetSelectorNetworkOption,
  type AssetSelectorOption,
  type AssetSelectorQuickAsset,
  type ButtonProps,
} from "kaleido-ui";

export interface SwapFormDetailRow {
  label: string;
  value: ReactNode;
}

export interface SwapFormCardProps {
  fromTicker: string;
  toTicker: string;
  fromSelectedId?: string;
  toSelectedId?: string;
  fromInput: string;
  fromOptions: AssetSelectorOption[];
  toOptions: AssetSelectorOption[];
  categories?: AssetSelectorCategory[];
  defaultActiveCategories?: string[];
  fromNetworks?: AssetSelectorNetworkOption[];
  fromQuickAssets?: AssetSelectorQuickAsset[];
  availableText: string;
  showMaxText?: boolean;
  maxText?: string;
  selectedPercentage?: number | null;
  percentageDisabled?: boolean;
  fromUnitLabel: string;
  fromUnitIsToggle?: boolean;
  receiveAmount?: string | null;
  receiveUnitLabel?: string;
  receivePrefix?: string;
  receiveEtaText?: string | null;
  isLoadingQuote?: boolean;
  hasErrorState?: boolean;
  /** Compact summary row for the collapsible quote/route drawer (always above CTA). */
  quoteSummaryLeft?: ReactNode;
  quoteSummaryRight?: ReactNode;
  quoteSummaryTone?: "primary" | "spark" | "info";
  quoteDetails?: SwapFormDetailRow[];
  quoteError?: string | null;
  /** Optional inline notice block inside or below the quote drawer (always above CTA). */
  routeNotice?: ReactNode;
  warning?: string | null;
  warningActionLabel?: string;
  onWarningAction?: () => void;
  submitLabel: string;
  submitIcon?: ReactNode;
  submitVariant?: ButtonProps["variant"];
  submitDisabled?: boolean;
  onFromTickerChange: (optionId: string) => void;
  onToTickerChange: (optionId: string) => void;
  onFromInputChange: (value: string) => void;
  onPercentageClick: (percent: number) => void;
  onToggleFromUnit?: () => void;
  onFlip: () => void;
  onSubmit: () => void;
}

const PERCENTAGES = [25, 50, 100] as const;
const FLIP_ASSETS_TITLE = "Flip assets";

/**
 * Extension-optimized dual-card swap form:
 * - Distinct Pay / Receive surfaces with a floating flip bridge
 * - Compact 25% / 50% / MAX shortcuts + tappable balance
 * - Collapsible 1-line quote/route drawer that keeps the primary CTA above the fold
 * - Unified hierarchy for RFQ, Flashnet, Maker v2, and Arkade Intents
 */
export function SwapFormCard({
  fromTicker,
  toTicker,
  fromSelectedId,
  toSelectedId,
  fromInput,
  fromOptions,
  toOptions,
  categories,
  defaultActiveCategories,
  fromNetworks,
  fromQuickAssets,
  availableText,
  showMaxText = false,
  maxText,
  selectedPercentage = null,
  percentageDisabled = false,
  fromUnitLabel,
  fromUnitIsToggle = false,
  receiveAmount,
  receiveUnitLabel,
  receivePrefix = "",
  receiveEtaText = null,
  isLoadingQuote = false,
  hasErrorState = false,
  quoteSummaryLeft,
  quoteSummaryRight,
  quoteSummaryTone = "primary",
  quoteDetails,
  quoteError,
  routeNotice,
  warning,
  warningActionLabel,
  onWarningAction,
  submitLabel,
  submitIcon,
  submitVariant = "cta",
  submitDisabled = false,
  onFromTickerChange,
  onToTickerChange,
  onFromInputChange,
  onPercentageClick,
  onToggleFromUnit,
  onFlip,
  onSubmit,
}: SwapFormCardProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [flipCount, setFlipCount] = useState(0);
  const hasSummary = Boolean(quoteSummaryLeft || quoteSummaryRight);
  const hasExpandableDetails = Boolean(quoteDetails && quoteDetails.length > 0);

  const handleFlipClick = () => {
    setFlipCount((count) => count + 1);
    onFlip();
  };

  return (
    <div className="space-y-2.5">
      {/* Dual-leg Pay / Receive stack */}
      <div className="relative space-y-1.5">
        {/* YOU PAY */}
        <div
          key={`pay-${flipCount}`}
          className={cn(
            "rounded-2xl border bg-card/80 p-3.5 transition-colors",
            hasErrorState ? "border-danger/60" : "border-white/[0.08]",
            flipCount > 0 && "fv-swap-nudge-down",
          )}
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-mini font-bold uppercase tracking-eyebrow text-muted-foreground">
              You Pay
            </span>
            <div className="flex items-center gap-1">
              {PERCENTAGES.map((percent) => {
                const active = selectedPercentage === percent && !hasErrorState;
                return (
                  <button
                    key={percent}
                    type="button"
                    disabled={percentageDisabled}
                    onClick={() => onPercentageClick(percent)}
                    className={cn(
                      "rounded-md border px-2 py-0.5 text-xxs font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-40",
                      active
                        ? "border-primary/40 bg-primary/15 text-primary"
                        : "border-transparent bg-white/[0.04] text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {percent}%
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <AssetSelector
              compact
              label="From"
              selectedTicker={fromTicker}
              selectedId={fromSelectedId}
              options={fromOptions}
              categories={categories}
              defaultActiveCategories={defaultActiveCategories}
              networks={fromNetworks}
              quickAssets={fromQuickAssets}
              disabledId={toSelectedId}
              onChange={onFromTickerChange}
            />
            <div className="min-w-0 flex-1 overflow-hidden text-right">
              <input
                type="text"
                inputMode="decimal"
                value={fromInput}
                maxLength={24}
                onChange={(event) => onFromInputChange(event.target.value)}
                placeholder="0"
                className={cn(
                  "w-full min-w-0 border-none bg-transparent text-right text-headline font-bold tabular-nums placeholder:text-white/15 focus:outline-none",
                  hasErrorState ? "text-danger" : "text-foreground",
                )}
              />
              {fromUnitIsToggle && onToggleFromUnit ? (
                <button
                  type="button"
                  onClick={onToggleFromUnit}
                  className="mt-0.5 text-right text-caption text-muted-foreground underline decoration-dotted transition-colors hover:text-primary"
                >
                  {fromUnitLabel}
                </button>
              ) : (
                <p className="mt-0.5 text-caption text-muted-foreground">{fromUnitLabel}</p>
              )}
            </div>
          </div>

          <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-2 text-xxs tabular-nums text-muted-foreground">
            <button
              type="button"
              disabled={percentageDisabled}
              onClick={() => onPercentageClick(100)}
              className="min-w-0 truncate text-left transition-colors hover:text-foreground disabled:cursor-default disabled:hover:text-muted-foreground"
              title={availableText}
            >
              <span className="font-semibold text-foreground/80">{availableText}</span>
            </button>
            {showMaxText && maxText && (
              <span className="shrink-0 truncate" title={maxText}>
                <span className="font-semibold text-foreground/80">{maxText}</span>
              </span>
            )}
          </div>
        </div>

        {/* FLOATING FLIP BRIDGE */}
        <div className="pointer-events-none relative z-10 -my-3.5 flex justify-center">
          <span className="pointer-events-auto flex size-9 items-center justify-center rounded-full border-2 border-background bg-accent shadow-md">
            <button
              type="button"
              onClick={handleFlipClick}
              title={FLIP_ASSETS_TITLE}
              aria-label={FLIP_ASSETS_TITLE}
              style={{ transform: `rotate(${flipCount * 180}deg)` }}
              className="flex size-9 items-center justify-center rounded-full text-primary transition-transform duration-300 ease-out active:scale-90"
            >
              <Icon name="sync_alt" size="sm" className="rotate-90" />
            </button>
          </span>
        </div>

        {/* YOU RECEIVE */}
        <div
          key={`receive-${flipCount}`}
          className={cn(
            "rounded-2xl border border-primary/25 bg-gradient-to-br from-card/85 via-card/80 to-primary/[0.07] p-3.5 transition-colors",
            flipCount > 0 && "fv-swap-nudge-up",
          )}
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-mini font-bold uppercase tracking-eyebrow text-primary">
              You Receive
            </span>
            {receiveEtaText && (
              <span className="text-xxs font-medium text-muted-foreground">{receiveEtaText}</span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <AssetSelector
              compact
              label="To"
              selectedTicker={toTicker}
              selectedId={toSelectedId}
              options={toOptions}
              categories={categories}
              defaultActiveCategories={defaultActiveCategories}
              disabledId={fromSelectedId}
              onChange={onToTickerChange}
            />
            <div className="min-w-0 flex-1 text-right">
              {isLoadingQuote && !receiveAmount ? (
                <div className="ml-auto h-7 w-28 animate-pulse rounded-lg bg-white/10" />
              ) : receiveAmount ? (
                <span
                  className="block max-w-full truncate text-headline font-bold tabular-nums text-primary"
                  title={receiveAmount}
                >
                  {receivePrefix}
                  {receiveAmount}
                </span>
              ) : (
                <span className="text-headline font-bold text-white/15">—</span>
              )}
              <p className="mt-0.5 text-caption text-muted-foreground">
                {receiveUnitLabel || toTicker || "—"}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* INLINE WARNING WITH OPTIONAL 1-CLICK FIX */}
      {warning && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-danger/25 bg-danger/10 px-3 py-2.5">
          <div className="flex min-w-0 items-start gap-2">
            <Icon name="warning" size="sm" className="mt-0.5 shrink-0 text-danger" />
            <p className="text-caption leading-snug text-danger">{warning}</p>
          </div>
          {warningActionLabel && onWarningAction && (
            <button
              type="button"
              onClick={onWarningAction}
              className="shrink-0 rounded-lg bg-danger px-2.5 py-1 text-xxs font-bold text-background transition-opacity hover:opacity-90"
            >
              {warningActionLabel}
            </button>
          )}
        </div>
      )}

      {/* COLLAPSIBLE QUOTE / ROUTE DRAWER (ALWAYS ABOVE CTA) */}
      {(quoteError || hasSummary) && (
        <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-card/70">
          {quoteError ? (
            <p className="px-3 py-2.5 text-center text-caption text-danger">{quoteError}</p>
          ) : (
            <>
              <button
                type="button"
                disabled={!hasExpandableDetails}
                onClick={() => hasExpandableDetails && setDetailsOpen((open) => !open)}
                aria-expanded={hasExpandableDetails ? detailsOpen : undefined}
                data-testid="swap-quote-summary"
                className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-caption disabled:cursor-default"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className={cn(
                      "size-2 shrink-0 rounded-full",
                      quoteSummaryTone === "spark" && "bg-network-spark",
                      quoteSummaryTone === "info" && "bg-info",
                      quoteSummaryTone === "primary" && "bg-primary",
                    )}
                    aria-hidden
                  />
                  <span className="truncate font-semibold text-foreground">{quoteSummaryLeft}</span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
                  {quoteSummaryRight}
                  {hasExpandableDetails && (
                    <Icon
                      name={detailsOpen ? "expand_less" : "expand_more"}
                      size="xs"
                      className="text-muted-foreground"
                    />
                  )}
                </span>
              </button>

              {detailsOpen && quoteDetails && quoteDetails.length > 0 && (
                <div className="space-y-1.5 border-t border-white/[0.06] bg-background/40 px-3 py-2.5 text-caption">
                  {quoteDetails.map((row) => (
                    <div key={row.label} className="flex items-center justify-between gap-3">
                      <span className="text-muted-foreground">{row.label}</span>
                      <span className="text-right font-medium text-foreground/85">{row.value}</span>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* ROUTE TERMS / L-BTC / ENGINE NOTICES (ALWAYS ABOVE CTA) */}
      {routeNotice}

      {/* PRIMARY CTA */}
      <Button
        variant={submitVariant}
        size="cta"
        // The library dims a green gradient under grey text: unreadable, and it holds the reason.
        className="w-full disabled:bg-accent disabled:bg-none disabled:text-foreground/80 disabled:opacity-100"
        onClick={onSubmit}
        disabled={submitDisabled}
      >
        <span className="inline-flex items-center justify-center gap-2">
          {submitIcon}
          <span>{submitLabel}</span>
        </span>
      </Button>
    </div>
  );
}
