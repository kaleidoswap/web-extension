import { useTranslation } from "react-i18next";
import {
  Icon,
  type AssetSelectorCategory,
  type AssetSelectorNetworkOption,
  type AssetSelectorOption,
  type AssetSelectorQuickAsset,
} from "kaleido-ui";

import { SwapFormCard, type SwapFormDetailRow } from "./SwapFormCard";
import {
  formatSats,
  formatUsdt,
  LIQUID_FEE_RESERVE_SAT,
  type AmountLimitProblem,
} from "./btc-lightning-model";
import {
  partnerFeeText,
  usesLiquidFees,
  type MakerEstimate,
  type MakerRoute,
} from "./maker-routes";

type Translate = (key: string, options?: Record<string, unknown>) => string;

interface MakerSwapInputProps {
  route: MakerRoute;
  estimate: MakerEstimate | null;
  /** Why the amount cannot be swapped: a limit, or the balance. */
  problem: string | AmountLimitProblem | null;
  /** In the source's unit: sats, or USDT units from a USDT source. */
  balanceSat: number | null;
  /** Set for a USDT source: the decimals `balanceSat` and the amount use. */
  sourceDecimals?: number | null;
  /** The maker's live limits and fee terms for an asset route, as text. */
  limitsText?: string | null;
  feeTermsText?: string | null;
  /** Confirmed L-BTC in the Liquid account, for routes that pay fees in it. */
  lbtcSat?: number | null;
  /** The maker's lockup carries the claim's L-BTC fee: no L-BTC notice. */
  lbtcFromLockup?: boolean;
  /** The wallet engine cannot run this route yet. */
  engineMissing?: boolean;
  fromSelectedId?: string;
  toSelectedId?: string;
  fromInput: string;
  fromOptions: AssetSelectorOption[];
  toOptions: AssetSelectorOption[];
  fromNetworks: AssetSelectorNetworkOption[];
  fromQuickAssets: AssetSelectorQuickAsset[];
  fromCategories: AssetSelectorCategory[];
  defaultActiveCategories: string[];
  selectedPercentage: number | null;
  onFromTickerChange: (optionId: string) => void;
  onToTickerChange: (optionId: string) => void;
  onFromInputChange: (raw: string) => void;
  onPercentageClick: (percent: number) => void;
  onFlip: () => void;
  onSubmit: () => void;
}

/**
 * The swap card for a maker-rs v2 / Arkade Intents route: uses the unified
 * SwapFormCard so provider, fees, limits, and L-BTC notices always sit above
 * the primary CTA rather than buried beneath it.
 */
export function MakerSwapInput({
  route,
  estimate,
  problem,
  balanceSat,
  sourceDecimals = null,
  limitsText = null,
  feeTermsText = null,
  lbtcSat = null,
  lbtcFromLockup = false,
  engineMissing = false,
  fromSelectedId,
  toSelectedId,
  fromInput,
  fromOptions,
  toOptions,
  fromNetworks,
  fromQuickAssets,
  fromCategories,
  defaultActiveCategories,
  selectedPercentage,
  onFromTickerChange,
  onToTickerChange,
  onFromInputChange,
  onPercentageClick,
  onFlip,
  onSubmit,
}: MakerSwapInputProps) {
  const { t } = useTranslation();
  const tr = t as unknown as Translate;
  const usdt = route.to.ticker === "USDT";
  const usdtSource = sourceDecimals !== null;
  const receiveDecimals = estimate?.receiveDecimals ?? 6;
  const hasAmount = Boolean(estimate && estimate.sendSat > 0);
  const receiveAmount =
    estimate && hasAmount
      ? usdt
        ? (estimate.receive / 10 ** receiveDecimals).toFixed(2)
        : estimate.receive.toLocaleString("en-US")
      : null;
  const feeText =
    estimate && hasAmount
      ? usdt
        ? estimate.feeSat > 0
          ? `${formatUsdt(estimate.feeUsdtUnits, receiveDecimals)} + ${formatSats(estimate.feeSat)}`
          : formatUsdt(estimate.feeUsdtUnits, receiveDecimals)
        : formatSats(estimate.feeSat)
      : null;
  const partnerFee = estimate && hasAmount ? partnerFeeText(estimate) : null;
  const availableText =
    balanceSat === null
      ? "—"
      : usdtSource
        ? formatUsdt(balanceSat, sourceDecimals)
        : formatSats(balanceSat);
  const lbtcFees =
    usesLiquidFees(route) &&
    !lbtcFromLockup &&
    !(route.kind === "reverse" && route.to.ticker === "BTC");
  const lbtcShort = lbtcFees && lbtcSat !== null && lbtcSat < LIQUID_FEE_RESERVE_SAT;

  const providerLabel =
    route.kind === "intents" ? t("makerSwap.intentsEstimate") : "KaleidoSwap maker";

  const limit = problem && typeof problem === "object" ? problem : null;
  const limitMin = limit?.kind === "min";
  const problemLabel = limit
    ? t(limitMin ? "makerSwap.amountTooLow" : "makerSwap.amountTooHigh")
    : (problem as string | null);
  const limitReachable = limit !== null && balanceSat !== null && limit.limitSat <= balanceSat;

  const quoteDetails: SwapFormDetailRow[] = hasAmount
    ? [
        { label: "Provider", value: providerLabel },
        { label: "Swap fee", value: feeText },
        ...(partnerFee ? [{ label: t("makerSwap.partnerFee"), value: partnerFee }] : []),
      ]
    : [];

  const routeNotice =
    limitsText || lbtcFees || engineMissing ? (
      <div
        className="space-y-1 rounded-xl border border-white/[0.06] bg-card/60 px-3 py-2.5 text-xs leading-relaxed text-foreground/75"
        data-testid="maker-asset-route-terms"
      >
        {limitsText && (
          <p>
            {tr("makerSwap.limits", { limits: limitsText })}
            {feeTermsText ? ` · ${tr("makerSwap.feeTerms", { fee: feeTermsText })}` : ""}
          </p>
        )}
        {lbtcFees && (
          <p className={lbtcShort ? "font-semibold text-warning" : undefined}>
            {tr("makerSwap.lbtcFeeNotice", { amount: formatSats(LIQUID_FEE_RESERVE_SAT) })}
            {lbtcSat !== null
              ? ` ${tr("makerSwap.lbtcHeld", { amount: formatSats(lbtcSat) })}`
              : ""}
          </p>
        )}
        {engineMissing && (
          <p className="font-semibold text-warning" data-testid="maker-asset-route-blocked">
            {tr(lbtcFees ? "makerSwap.engineMissingLiquid" : "makerSwap.engineMissingRgb")}
          </p>
        )}
      </div>
    ) : null;

  return (
    <div
      className="space-y-2.5"
      data-testid="swap-input-step"
      data-swap-venue="maker"
      data-swap-kind={route.kind}
    >
      <SwapFormCard
        fromTicker={route.from.ticker}
        toTicker={route.to.ticker}
        fromSelectedId={fromSelectedId}
        toSelectedId={toSelectedId}
        fromInput={fromInput}
        fromOptions={fromOptions}
        toOptions={toOptions}
        fromNetworks={fromNetworks}
        fromQuickAssets={fromQuickAssets}
        categories={fromCategories}
        defaultActiveCategories={defaultActiveCategories}
        availableText={availableText}
        selectedPercentage={selectedPercentage}
        percentageDisabled={!balanceSat}
        fromUnitLabel={usdtSource ? "USDT" : "sats"}
        receiveAmount={receiveAmount}
        receiveUnitLabel={usdt ? "USDT" : "sats"}
        receivePrefix={
          receiveAmount && !(route.kind === "submarine" && !usdt) && route.kind !== "intents"
            ? "≈ "
            : ""
        }
        hasErrorState={Boolean(problem && hasAmount)}
        quoteSummaryTone={route.kind === "intents" ? "info" : "primary"}
        quoteSummaryLeft={hasAmount ? providerLabel : null}
        quoteSummaryRight={
          hasAmount && feeText ? (
            <span className="font-medium tabular-nums text-foreground/75">Fee: {feeText}</span>
          ) : null
        }
        quoteDetails={quoteDetails}
        routeNotice={routeNotice}
        warning={
          limit
            ? tr(limitMin ? "makerSwap.minimumIs" : "makerSwap.maximumIs", {
                limit: formatSats(limit.limitSat),
              })
            : null
        }
        warningActionLabel={
          limitReachable ? t(limitMin ? "makerSwap.useMinimum" : "makerSwap.useMaximum") : undefined
        }
        onWarningAction={
          limitReachable ? () => onFromInputChange(String(limit.limitSat)) : undefined
        }
        submitLabel={problemLabel ?? "Review"}
        submitIcon={<Icon name="receipt_long" className="text-icon-lg" />}
        submitVariant={!hasAmount ? "default" : problem ? "cta-gradient" : "cta"}
        submitDisabled={!hasAmount || Boolean(problem)}
        onFromTickerChange={onFromTickerChange}
        onToTickerChange={onToTickerChange}
        onFromInputChange={onFromInputChange}
        onPercentageClick={onPercentageClick}
        onFlip={onFlip}
        onSubmit={onSubmit}
      />
    </div>
  );
}
