import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import {
  Icon,
  cn,
  type AssetSelectorCategory,
  type AssetSelectorNetworkOption,
  type AssetSelectorOption,
  type AssetSelectorQuickAsset,
} from "kaleido-ui";

import type { BitcoinUnit } from "@/lib/assets/bitcoin-units";

import { SwapFormCard, type SwapFormDetailRow } from "./SwapFormCard";
import {
  DEFAULT_FLASHNET_SLIPPAGE_BPS,
  formatFlashnetMinReceived,
  formatQuoteFee,
  formatQuotePrice,
  formatQuoteToAmount,
  formatSlippageBps,
  getQuoteVenueLabel,
  getSwapSubmitState,
  isBtcTicker,
  isFlashnetQuote,
  isQuoteValid,
  type SwapPairAsset,
  type SwapQuoteView,
  type SwapVenueFilter,
} from "./swap-model";

interface SwapVenueCounts {
  all: number;
  kaleidoswap: number;
  flashnet: number;
}

interface SwapInputStepProps {
  showVenueTabs: boolean;
  venueFilter: SwapVenueFilter;
  venueCounts: SwapVenueCounts;
  onVenueChange: (next: SwapVenueFilter) => void;
  /** Shown in place of the card: swaps are loading, or there are none. */
  placeholder: ReactNode;
  fromTicker: string;
  toTicker: string;
  fromSelectedId?: string;
  toSelectedId?: string;
  fromInput: string;
  fromOptions: AssetSelectorOption[];
  toOptions: AssetSelectorOption[];
  fromNetworks: AssetSelectorNetworkOption[];
  fromQuickAssets: AssetSelectorQuickAsset[];
  fromCategories: AssetSelectorCategory[];
  defaultActiveCategories: string[];
  availableFromText: string;
  swappableFromText: string;
  selectedPercentage: number | null;
  maxFromRawAmount: number;
  fromUnitLabel: string;
  selectedFromAsset: SwapPairAsset | null;
  flashnetSelectedPair: boolean;
  maxOutboundHtlcMsat: number;
  bitcoinUnit: BitcoinUnit;
  quote: SwapQuoteView | null;
  isLoadingQuote: boolean;
  quoteError: string | null;
  quoteSecsLeft: number | null;
  maxHtlcWarning: string | null;
  isAmountAboveMaxHtlc: boolean;
  isAmountAboveBalance: boolean;
  onFromTickerChange: (optionId: string) => void;
  onToTickerChange: (optionId: string) => void;
  onFromInputChange: (raw: string) => void;
  onPercentageClick: (percent: number) => void;
  onToggleFromUnit: () => void;
  onFlip: () => void;
  onSubmit: () => void;
}

function renderSubmitIcon(isLoadingQuote: boolean): ReactNode {
  return <Icon name={isLoadingQuote ? "hourglass_top" : "receipt_long"} className="text-icon-lg" />;
}

export function SwapInputStep({
  venueFilter,
  placeholder,
  fromTicker,
  toTicker,
  fromSelectedId,
  toSelectedId,
  fromInput,
  fromOptions,
  toOptions,
  fromNetworks,
  fromQuickAssets,
  fromCategories,
  defaultActiveCategories,
  availableFromText,
  swappableFromText,
  selectedPercentage,
  maxFromRawAmount,
  fromUnitLabel,
  selectedFromAsset,
  flashnetSelectedPair,
  maxOutboundHtlcMsat,
  bitcoinUnit,
  quote,
  isLoadingQuote,
  quoteError,
  quoteSecsLeft,
  maxHtlcWarning,
  isAmountAboveMaxHtlc,
  isAmountAboveBalance,
  onFromTickerChange,
  onToTickerChange,
  onFromInputChange,
  onPercentageClick,
  onToggleFromUnit,
  onFlip,
  onSubmit,
}: SwapInputStepProps) {
  const { t } = useTranslation();
  const selectedFromIsBtc = Boolean(selectedFromAsset && isBtcTicker(selectedFromAsset.ticker));
  const selectorFilterKey = [
    fromNetworks.map((network) => network.id).join(","),
    fromQuickAssets.map((asset) => asset.ticker).join(","),
    fromCategories.map((category) => category.id).join(","),
  ].join(":");
  const submitState = getSwapSubmitState({
    hasQuote: quote !== null,
    isLoadingQuote,
    isAmountAboveBalance,
    isAmountAboveMaxHtlc,
  });

  const isFlashnet = Boolean(quote && isFlashnetQuote(quote));
  const quoteDetails: SwapFormDetailRow[] = quote
    ? [
        {
          label: "Provider",
          value: (
            <span className="inline-flex items-center gap-1.5">
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  isFlashnet ? "bg-network-spark" : "bg-primary",
                )}
                aria-hidden
              />
              {getQuoteVenueLabel(quote)}
            </span>
          ),
        },
        {
          label: "Fee",
          value: formatQuoteFee(quote),
        },
        ...(isFlashnet
          ? [
              {
                label: "Max slippage",
                value: formatSlippageBps(DEFAULT_FLASHNET_SLIPPAGE_BPS),
              },
              {
                label: "Minimum received",
                value: formatFlashnetMinReceived(quote, bitcoinUnit),
              },
            ]
          : []),
      ]
    : [];

  const countdownUrgent = !flashnetSelectedPair && quoteSecsLeft !== null && quoteSecsLeft <= 5;
  const countdownText = isFlashnet
    ? "Estimate"
    : quoteSecsLeft !== null
      ? t("makerSwap.quoteCountdown", { seconds: quoteSecsLeft })
      : quote
        ? "—"
        : null;

  return (
    <div
      className="space-y-2.5"
      data-testid="swap-input-step"
      data-from-ticker={fromTicker}
      data-to-ticker={toTicker}
      data-venue={venueFilter}
    >
      {placeholder}

      {!placeholder && (
        <SwapFormCard
          key={selectorFilterKey}
          fromTicker={fromTicker}
          toTicker={toTicker}
          fromSelectedId={fromSelectedId}
          toSelectedId={toSelectedId}
          fromInput={fromInput}
          fromOptions={fromOptions}
          toOptions={toOptions}
          fromNetworks={fromNetworks}
          fromQuickAssets={fromQuickAssets}
          categories={fromCategories}
          defaultActiveCategories={defaultActiveCategories}
          availableText={availableFromText}
          showMaxText={selectedFromIsBtc && !flashnetSelectedPair && maxOutboundHtlcMsat > 0}
          maxText={swappableFromText}
          selectedPercentage={selectedPercentage}
          percentageDisabled={maxFromRawAmount <= 0}
          fromUnitLabel={fromUnitLabel}
          fromUnitIsToggle={selectedFromIsBtc}
          receiveAmount={quote ? formatQuoteToAmount(quote, bitcoinUnit) : null}
          receiveUnitLabel={toTicker || "—"}
          receiveEtaText={quote ? (isFlashnet ? "Instant (~2s)" : "Instant (~3s)") : null}
          isLoadingQuote={isLoadingQuote}
          hasErrorState={isAmountAboveBalance || isAmountAboveMaxHtlc}
          quoteError={quoteError}
          quoteSummaryTone={isFlashnet ? "spark" : "primary"}
          quoteSummaryLeft={
            quote ? `1 ${fromTicker} ≈ ${formatQuotePrice(quote)} ${toTicker}` : null
          }
          quoteSummaryRight={
            countdownText ? (
              <span
                className={cn(
                  "rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-xxs tabular-nums",
                  countdownUrgent ? "font-semibold text-warning" : "text-foreground/75",
                )}
              >
                {countdownText}
              </span>
            ) : null
          }
          quoteDetails={quoteDetails}
          warning={maxHtlcWarning}
          warningActionLabel={
            (isAmountAboveMaxHtlc || isAmountAboveBalance) && maxFromRawAmount > 0
              ? "Use max"
              : undefined
          }
          onWarningAction={
            (isAmountAboveMaxHtlc || isAmountAboveBalance) && maxFromRawAmount > 0
              ? () => onPercentageClick(100)
              : undefined
          }
          submitVariant={submitState.variant}
          submitDisabled={submitState.disabled}
          submitLabel={
            isLoadingQuote
              ? "Getting Quote…"
              : isAmountAboveBalance
                ? t("makerSwap.insufficientBalance")
                : isAmountAboveMaxHtlc
                  ? "Amount Exceeds Max Swap Size"
                  : !quote
                    ? fromInput.trim()
                      ? "Get quote"
                      : "Enter an amount"
                    : !isQuoteValid(quote)
                      ? "Refresh Quote"
                      : "Review"
          }
          submitIcon={renderSubmitIcon(isLoadingQuote)}
          onFromTickerChange={onFromTickerChange}
          onToTickerChange={onToTickerChange}
          onFromInputChange={onFromInputChange}
          onPercentageClick={onPercentageClick}
          onToggleFromUnit={onToggleFromUnit}
          onFlip={onFlip}
          onSubmit={onSubmit}
        />
      )}
    </div>
  );
}
