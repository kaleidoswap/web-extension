import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ArkadeNetworkIcon,
  AssetIcon,
  Button,
  Icon,
  LightningNetworkIcon,
  LiquidNetworkIcon,
  OnchainNetworkIcon,
  RgbNetworkIcon,
  ScrollArea,
  SparkNetworkIcon,
  type IconName,
} from "kaleido-ui";

import { sendReviewAmounts, type SendReviewFee } from "@/lib/transfers/send-review-fee";
import { BTC_ASSET_ID } from "@/types/wallet";
import { Spinner } from "@/components/shared/spinner";

export interface SendReviewProps {
  isConfirming: boolean;
  isPollingStatus: boolean;
  onBack: () => void;
  /** What the amount field shows: the recipient's amount unless the fee is taken from it. */
  displayAmount: number;
  /** The amount in the asset's raw unit (sats for BTC). */
  amount: string;
  selectedAssetId: string;
  selectedAsset?: { ticker?: string; icon?: string };
  destination: string;
  networkLabel: string;
  networkIcon?: ReactNode;
  /** The paying account, shown beside the network when it differs from it. */
  routeAccount?: string;
  fee: SendReviewFee;
  /** The fee level, e.g. a Bitcoin preset, shown beside the fee. */
  feeRate: string;
  /** Shown as its own row, e.g. a token send's identifier. */
  tokenId?: string;
  reviewLabels: {
    recipientReceives: string;
    estimatedNetworkFee: string;
    totalDeducted: string;
  };
  onConfirm: () => void;
}

function ReviewRow({
  label,
  icon,
  children,
  testId,
}: {
  label: string;
  icon?: IconName;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <div
      className="flex min-h-11 items-center justify-between gap-3 px-3 py-2"
      data-testid={testId}
    >
      <span className="flex shrink-0 items-center gap-2 text-sm text-muted-foreground">
        {icon && <Icon name={icon} className="text-icon-md opacity-70" />}
        {label}
      </span>
      <span className="flex min-w-0 justify-end">{children}</span>
    </div>
  );
}

/** The paying account's own mark, so "from Spark" shows Spark rather than only naming it. */
function accountIcon(account: string): ReactNode {
  const name = account.toLowerCase();
  const className = "size-3.5";
  if (name.includes("spark")) return <SparkNetworkIcon className={className} />;
  if (name.includes("ark")) return <ArkadeNetworkIcon className={`${className} rounded-sm`} />;
  if (name.includes("liquid")) return <LiquidNetworkIcon className={className} />;
  if (name.includes("rgb")) return <RgbNetworkIcon className={className} />;
  if (name.includes("light") || name === "ln")
    return <LightningNetworkIcon className={className} />;
  if (name.includes("bitcoin") || name.includes("on-chain") || name.includes("onchain")) {
    return <OnchainNetworkIcon className={className} />;
  }
  return null;
}

function shorten(value: string): string {
  return value.length > 24 ? `${value.slice(0, 12)}…${value.slice(-8)}` : value;
}

/**
 * The payment review: what the recipient receives, the route, and the fee the
 * route really charges — none, an estimate on top, or one taken from the amount.
 */
export function SendReview({
  isConfirming,
  isPollingStatus,
  onBack,
  displayAmount,
  amount,
  selectedAssetId,
  selectedAsset,
  destination,
  networkLabel,
  networkIcon,
  routeAccount,
  fee,
  feeRate,
  tokenId,
  reviewLabels,
  onConfirm,
}: SendReviewProps) {
  const { t } = useTranslation();
  const btc = selectedAssetId === BTC_ASSET_ID;
  const ticker = selectedAsset?.ticker ?? selectedAssetId;
  const unit = btc ? "sats" : (selectedAsset?.ticker ?? "units");
  const busy = isConfirming || isPollingStatus;
  const fromAccount =
    routeAccount && routeAccount.toLowerCase() !== networkLabel.toLowerCase() ? routeAccount : null;
  // The catalogue decides where the account name sits ("from X" or "X から").
  const fromAccountParts = t("walletUx.fromAccount", { account: "\u0001" }).split("\u0001");
  const baseAmount = Math.round(parseFloat(amount.replace(/,/g, "")) || 0);
  const amounts = sendReviewAmounts({ amount: baseAmount, fee, btc });
  const heroAmount =
    fee.kind === "amount" && fee.deducted && btc ? amounts.recipientReceives : displayAmount;

  return (
    <div
      className="relative flex h-screen flex-col overflow-hidden bg-background font-display text-foreground"
      data-testid="send-review"
    >
      <div className="absolute left-4 top-4 z-30">
        <Button
          type="button"
          variant="ghost"
          size="icon-xl"
          onClick={() => {
            if (!busy) onBack();
          }}
          aria-label="Go back"
          className={busy ? "pointer-events-none opacity-70" : undefined}
        >
          <Icon name="arrow_back" size="xl" />
        </Button>
      </div>
      <ScrollArea className="flex-1" viewportClassName="px-5 pt-14 pb-6">
        <main className="space-y-4">
          <div data-slot="payment-review-hero" className="flex flex-col items-center pt-2">
            <div className="relative mb-3">
              <AssetIcon ticker={ticker} logoUri={selectedAsset?.icon} size={48} />
              {networkIcon && (
                <span
                  data-slot="payment-review-network-badge"
                  aria-hidden="true"
                  className="absolute -bottom-1 -right-1 flex size-6 items-center justify-center rounded-full bg-card ring-2 ring-background"
                >
                  {networkIcon}
                </span>
              )}
            </div>
            <p className="text-sm uppercase tracking-wide text-muted-foreground">
              {reviewLabels.recipientReceives}
            </p>
            <p className="mt-1 flex items-baseline gap-2">
              <span className="text-4xl font-bold tabular-nums">
                {heroAmount.toLocaleString("en-US")}
              </span>
              <span className="text-base text-muted-foreground">{unit}</span>
            </p>
            {fee.kind === "unknown" && fee.deducted && (
              <p className="mt-1 text-xs text-muted-foreground">
                {t("walletUx.lessArkadeExitFee")}
              </p>
            )}
          </div>
          <div className="space-y-1 rounded-2xl bg-card/90 p-2 shadow-inner backdrop-blur-2xl">
            <ReviewRow label="To" icon="person">
              <span className="min-w-0 truncate font-mono text-sm text-white" title={destination}>
                {shorten(destination)}
              </span>
            </ReviewRow>
            <ReviewRow label="Network" icon="hub" testId="payment-review-network">
              <span className="flex min-w-0 flex-col items-end gap-0.5">
                <span className="flex min-w-0 items-center gap-1.5">
                  {networkIcon && (
                    <span aria-hidden="true" className="flex shrink-0 items-center">
                      {networkIcon}
                    </span>
                  )}
                  <span className="truncate text-sm font-bold text-white">{networkLabel}</span>
                </span>
                {fromAccount && (
                  <span
                    data-testid="payment-review-from-account"
                    className="flex items-center gap-1 text-xs text-muted-foreground"
                  >
                    {fromAccountParts[0]}
                    <span aria-hidden="true" className="flex shrink-0 items-center">
                      {accountIcon(fromAccount)}
                    </span>
                    <span className="font-medium text-foreground/80">{fromAccount}</span>
                    {fromAccountParts[1]}
                  </span>
                )}
              </span>
            </ReviewRow>
            {tokenId && (
              <ReviewRow
                label={t("walletUx.tokenId")}
                icon="token"
                testId="payment-review-token-id"
              >
                <span className="min-w-0 truncate font-mono text-sm text-white" title={tokenId}>
                  {shorten(tokenId)}
                </span>
              </ReviewRow>
            )}
            {fee.kind !== "hidden" && (
              <ReviewRow
                label={reviewLabels.estimatedNetworkFee}
                icon="receipt_long"
                testId="payment-review-fee"
              >
                {fee.kind === "amount" ? (
                  <span className="flex flex-col items-end">
                    <span className="flex items-baseline gap-1.5">
                      <span className="text-sm tabular-nums text-white">
                        {`${fee.exact ? "" : "~"}${fee.feeSat.toLocaleString("en-US")} sats`}
                      </span>
                      {feeRate && (
                        <span className="text-xxs font-bold capitalize tracking-wider text-primary">
                          {feeRate}
                        </span>
                      )}
                    </span>
                    {fee.partnerFeeSat !== undefined && fee.partnerFeeSat > 0 && (
                      <span
                        className="text-xxs text-muted-foreground"
                        data-testid="payment-review-partner-fee"
                      >
                        {`${t("makerSwap.partnerFee")}: ~${fee.partnerFeeSat.toLocaleString("en-US")} sats`}
                      </span>
                    )}
                    {fee.deducted && (
                      <span className="text-xxs text-muted-foreground">
                        {t("walletUx.feeTakenFromAmount")}
                      </span>
                    )}
                  </span>
                ) : fee.kind === "none" ? (
                  <span className="text-sm text-white">{t("walletUx.noNetworkFee")}</span>
                ) : (
                  <span className="text-right text-sm text-white">
                    {t("walletUx.feeSetByOperator")}
                  </span>
                )}
              </ReviewRow>
            )}
            {amounts.totalDeducted !== null && (
              <div
                data-testid="payment-review-total"
                className="flex items-center justify-between gap-3 rounded-xl bg-primary/10 px-3 py-2.5"
              >
                <span className="text-xs font-bold uppercase tracking-wider text-primary">
                  {reviewLabels.totalDeducted}
                </span>
                <span className="text-lg font-bold tabular-nums text-white">
                  {amounts.totalDeducted.toLocaleString("en-US")}{" "}
                  <span className="text-sm text-primary/70">sats</span>
                </span>
              </div>
            )}
          </div>
          {isPollingStatus && (
            <div className="flex items-center gap-3 rounded-xl bg-primary/10 p-4">
              <Spinner size="sm" />
              <div>
                <p className="text-sm font-medium text-white">{t("walletUx.processingPayment")}</p>
                <p className="text-xs text-muted-foreground">
                  {t("walletUx.waitingForConfirmation")}
                </p>
              </div>
            </div>
          )}
          <Button
            variant="cta"
            size="cta-lg"
            onClick={onConfirm}
            disabled={busy}
            className="w-full"
          >
            {busy ? (
              <>
                <Spinner size="sm" />
                {isPollingStatus ? "Waiting for confirmation..." : "Sending..."}
              </>
            ) : (
              <>
                <Icon name="fingerprint" className="text-icon-2xl font-bold" />
                Confirm & Send
              </>
            )}
          </Button>
        </main>
      </ScrollArea>
    </div>
  );
}
