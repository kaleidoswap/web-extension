import {
  rgbInvoiceAssetMismatch,
  RGB_INVOICE_ASSET_MISMATCH,
} from "@/lib/transfers/invoice-decode";
import { RgbAssetIdentity } from "./RgbAssetIdentity";
import { Spinner } from "@/components/shared/spinner";
import { useWalletStore } from "@/store/wallet-store";
import { useEffect, useMemo, useState } from "react";
import { readRgbL1Endpoints, thirdPartyRgbProxies } from "@/lib/transfers/rgb-connection";
import { useTranslation } from "react-i18next";
import { Button, RgbNetworkIcon, Icon, PageHeader, ScrollArea, cn } from "kaleido-ui";
import type { WithdrawDecodedRgbInvoice } from "@/lib/transfers/withdraw-execution";
import type { RgbSendShortfallRemedy } from "@/lib/transfers/rgb-send-shortfall";
import { BTC_ASSET_ID } from "@/types/wallet";

function formatExpiresIn(
  expiresAt: number | undefined,
  nowSec: number,
  expiredLabel: string,
  expiresInLabel: (time: string) => string,
): { valid: boolean; label: string } | null {
  if (expiresAt == null || !Number.isFinite(expiresAt)) return null;
  const secondsLeft = expiresAt - nowSec;
  if (secondsLeft <= 0) {
    return { valid: false, label: expiredLabel };
  }
  const hours = Math.floor(secondsLeft / 3600);
  const mins = Math.floor((secondsLeft % 3600) / 60);
  const time =
    hours >= 1 ? `${hours} h` : mins >= 1 ? `${mins} min` : `${Math.max(secondsLeft, 1)} s`;
  return { valid: true, label: expiresInLabel(time) };
}

export interface RgbSendReviewProps {
  isConfirming: boolean;
  isPollingStatus: boolean;
  onBack: () => void;
  displayAmount: number;
  selectedAssetId: string;
  selectedAsset?: {
    ticker?: string;
    name?: string;
    precision?: number;
    collectibleSchema?: "Uda" | "Cfa";
  };
  destination: string;
  networkLabel: string;
  estimatedFee: number;
  feeIsExact?: boolean;
  feeRate: string;
  decodedRgbInvoice: WithdrawDecodedRgbInvoice | null;
  witnessAmountSat: number;
  reviewLabels: {
    recipientReceives: string;
    estimatedNetworkFee: string;
    totalDeducted: string;
  };
  /** The invoice refuses this transfer (from a dry run): shown, and Sign is disabled. */
  invoiceRefusal?: string | null;
  /** Fee or slot shortfall detected by the dry run: disables Sign and offers a working remedy. */
  shortfall?: RgbSendShortfallRemedy | null;
  /** Apply a dry-run-verified lower fee rate directly from the review screen. */
  onSelectFeeRate?: (feeRateSatPerVb: number) => void;
  /** Open the create-UTXOs dialog (optionally sized for a fee shortfall). */
  onCreateUtxo?: (recommendedSizeSat?: number) => void;
  /** Navigate to Deposit BTC when spendable BTC cannot fund the send fee. */
  onDepositBtc?: () => void;
  onConfirm: () => void;
}

/**
 * RGB-specific send review: asset, decoded invoice (blinded/witness + expiry),
 * fees, and a clear sign-and-send CTA. Replaces the generic WithdrawConfirmation
 * when the destination is an RGB invoice.
 */
export function RgbSendReview({
  isConfirming,
  isPollingStatus,
  onBack,
  displayAmount,
  selectedAssetId,
  selectedAsset,
  destination,
  networkLabel,
  estimatedFee,
  feeIsExact = false,
  feeRate,
  decodedRgbInvoice,
  witnessAmountSat,
  reviewLabels,
  invoiceRefusal = null,
  shortfall = null,
  onSelectFeeRate,
  onCreateUtxo,
  onDepositBtc,
  onConfirm,
}: RgbSendReviewProps) {
  const { t } = useTranslation();
  const network = useWalletStore((s) => s.accounts.RGB_L1.network);
  const ticker = selectedAsset?.ticker ?? (selectedAssetId === BTC_ASSET_ID ? "BTC" : "RGB");
  const amountLabel =
    selectedAssetId === BTC_ASSET_ID
      ? `${Math.round(displayAmount).toLocaleString()} sats`
      : `${displayAmount} ${ticker}`;

  const recipientType = decodedRgbInvoice?.recipient_type ?? "";
  const isBlinded = /blind/i.test(recipientType) || (!recipientType && !witnessAmountSat);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    if (decodedRgbInvoice?.expiration_timestamp == null) return;
    const id = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, [decodedRgbInvoice?.expiration_timestamp]);
  const expiry = useMemo(
    () =>
      formatExpiresIn(
        decodedRgbInvoice?.expiration_timestamp,
        nowSec,
        t("rgbUx.invoiceExpired"),
        (time) => t("rgbUx.invoiceExpiresIn", { time }),
      ),
    [decodedRgbInvoice?.expiration_timestamp, nowSec, t],
  );
  const expired = expiry != null && !expiry.valid;
  const mismatchedAsset = rgbInvoiceAssetMismatch(decodedRgbInvoice?.asset_id, selectedAssetId);
  const busy = isConfirming || isPollingStatus;
  const [ownProxy, setOwnProxy] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void readRgbL1Endpoints(network)
      .then(({ proxyUrl }) => live && setOwnProxy(proxyUrl))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [network]);
  const foreignProxies = thirdPartyRgbProxies(
    decodedRgbInvoice?.transport_endpoints ?? [],
    ownProxy,
  );
  const [proxyConsent, setProxyConsent] = useState(false);
  const needsProxyConsent = foreignProxies.length > 0 && !proxyConsent;

  return (
    <div
      className="relative h-screen bg-background text-foreground font-display flex flex-col overflow-hidden"
      data-testid="rgb-send-review"
    >
      <PageHeader
        className="flex-wrap gap-y-2 [&_[data-slot=page-header-leading]]:min-w-[min(100%,15rem)] [&_.truncate]:whitespace-normal [&_.truncate]:break-words [&_.truncate]:overflow-visible"
        title={t("rgbUx.reviewTitle")}
        onBack={onBack}
        right={
          <span className="rounded-full bg-network-rgb/15 px-2 py-0.5 text-xs font-bold uppercase tracking-wider text-network-rgb">
            <RgbNetworkIcon className="inline-block size-3.5 mr-1" alt="" />
            RGB · {networkLabel || "—"}
          </span>
        }
      />

      <ScrollArea className="flex-1" viewportClassName="px-4 pt-3 pb-28">
        <div className="space-y-2.5">
          <div className="rounded-xl bg-white/5 px-3.5 py-2.5 flex items-center gap-2.5">
            <div className="size-8 rounded-full bg-primary/15 flex items-center justify-center shrink-0">
              <RgbNetworkIcon className="size-6" alt="" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-bold uppercase tracking-widest text-white/70">
                {t("rgbUx.sending")}
              </p>
              <p className="text-xl font-bold leading-tight break-words">{amountLabel}</p>
            </div>
            <div className="text-right shrink-0">
              <p className="text-xs text-white/75 truncate max-w-[110px]">
                {selectedAsset?.name ?? ticker}
              </p>
              <p className="text-xs text-white/70">
                {selectedAsset?.collectibleSchema ? (
                  <>
                    {selectedAsset.collectibleSchema.toUpperCase()} ·{" "}
                    <span>
                      {selectedAsset.collectibleSchema === "Uda"
                        ? "Collectible"
                        : "Collectible series"}
                    </span>
                  </>
                ) : (
                  `RGB20${selectedAsset?.precision != null ? ` · ${selectedAsset.precision} dec` : ""}`
                )}
              </p>
            </div>
          </div>

          <RgbAssetIdentity assetId={selectedAssetId} network={network} />
          <div className="rounded-xl bg-white/5 px-3.5 py-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-bold uppercase tracking-widest text-white/70">
                {t("rgbUx.recipientInvoice")}
              </p>
              <span className="rounded-full bg-white/8 px-2 py-0.5 text-xs font-bold text-white/75">
                {isBlinded ? t("rgbUx.blinded") : t("rgbUx.witness")}
              </span>
            </div>
            <p className="font-mono text-xs text-white/75 break-all leading-snug">{destination}</p>
            {mismatchedAsset && (
              <p role="alert" className="text-sm text-danger">
                {RGB_INVOICE_ASSET_MISMATCH}
              </p>
            )}
            {invoiceRefusal && !mismatchedAsset && (
              <p role="alert" data-testid="rgb-invoice-refusal" className="text-sm text-danger">
                {invoiceRefusal}
              </p>
            )}
            {decodedRgbInvoice && !decodedRgbInvoice.asset_id && (
              <p className="text-xs text-white/75">Any RGB asset</p>
            )}
            {expiry && !mismatchedAsset && (
              <div
                className={cn(
                  "flex items-center gap-2 rounded-lg px-2 py-1.5",
                  expiry.valid ? "bg-primary/10" : "bg-danger/10",
                )}
              >
                <Icon
                  name={expiry.valid ? "check_circle" : "cancel"}
                  className={cn(
                    "text-icon-sm shrink-0",
                    expiry.valid ? "text-primary" : "text-danger",
                  )}
                />
                <span
                  className={cn(
                    "text-xs font-semibold",
                    expiry.valid ? "text-primary" : "text-danger",
                  )}
                >
                  {expiry.valid ? `${t("rgbUx.invoiceValid")}, ${expiry.label}` : expiry.label}
                </span>
                {!expiry.valid && (
                  <span className="ml-auto text-xs text-white/70">{t("rgbUx.sendBlocked")}</span>
                )}
              </div>
            )}
          </div>

          <div className="rounded-xl bg-white/5 px-3.5 py-2.5 space-y-1.5">
            <p className="text-xs font-bold uppercase tracking-widest text-white/70 mb-1">
              {t("rgbUx.costs")}
            </p>
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-white/75 flex items-center gap-1.5">
                {reviewLabels.estimatedNetworkFee}
                <span
                  className={cn(
                    "rounded-full px-1.5 py-0.5 text-xs font-bold uppercase",
                    feeIsExact ? "bg-primary/15 text-primary" : "bg-white/8 text-white/70",
                  )}
                >
                  {feeIsExact ? t("rgbUx.feeActual") : t("rgbUx.feeEstimated")}
                </span>
              </span>
              <span className="font-mono font-semibold text-white">
                {estimatedFee > 0 ? `${Math.round(estimatedFee).toLocaleString()} sats` : "—"}
                {feeRate ? ` · ${feeRate}` : ""}
              </span>
            </div>
            {witnessAmountSat > 0 && (
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-white/75">Recipient UTXO (witness)</span>
                <span className="font-mono text-white">
                  {witnessAmountSat.toLocaleString()} sats
                </span>
              </div>
            )}
            <div className="flex items-center justify-between gap-2 text-xs pt-1">
              <span className="text-white/75">{reviewLabels.recipientReceives}</span>
              <span className="font-mono font-semibold text-white">{amountLabel}</span>
            </div>
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-white/75">{reviewLabels.totalDeducted}</span>
              <span className="font-mono font-semibold text-white">
                {amountLabel}
                {selectedAssetId !== BTC_ASSET_ID && estimatedFee + witnessAmountSat > 0
                  ? ` + ${Math.round(estimatedFee + witnessAmountSat).toLocaleString()} sats`
                  : ""}
              </span>
            </div>
          </div>

          {shortfall && !mismatchedAsset && !invoiceRefusal && (
            <div
              role="alert"
              data-testid="rgb-send-shortfall"
              className="space-y-2.5 rounded-xl border border-warning/30 bg-warning/10 px-3.5 py-3 text-xs text-warning"
            >
              {shortfall.kind === "lower-fee-rate" && (
                <>
                  <p className="leading-relaxed">
                    Your RGB slots have {shortfall.colorableSats.toLocaleString()} sats, which is
                    not enough for {shortfall.currentFeeRate} sat/vB. Lowering the fee rate to{" "}
                    <span className="font-semibold text-white">
                      {shortfall.suggestedFeeRate} sat/vB
                    </span>{" "}
                    (~{shortfall.suggestedFeeSat.toLocaleString()} sats) works with your current
                    slots, though confirmation may take longer.
                  </p>
                  {onSelectFeeRate && (
                    <Button
                      size="sm"
                      variant="cta"
                      className="w-full"
                      data-testid="rgb-shortfall-lower-fee"
                      onClick={() => onSelectFeeRate(shortfall.suggestedFeeRate)}
                    >
                      Use {shortfall.suggestedFeeRate} sat/vB
                    </Button>
                  )}
                </>
              )}
              {shortfall.kind === "create-larger-utxo" && (
                <>
                  <p className="leading-relaxed">
                    Your RGB slots have {shortfall.colorableSats.toLocaleString()} sats, short by ~
                    {shortfall.shortfallSats.toLocaleString()} sats for the network fee. Create a{" "}
                    <span className="font-semibold text-white">
                      {shortfall.recommendedUtxoSize.toLocaleString()} sat
                    </span>{" "}
                    RGB slot from your spendable BTC to cover this send.
                  </p>
                  {onCreateUtxo && (
                    <Button
                      size="sm"
                      variant="cta"
                      className="w-full"
                      data-testid="rgb-shortfall-create-utxo"
                      onClick={() => onCreateUtxo(shortfall.recommendedUtxoSize)}
                    >
                      Create {shortfall.recommendedUtxoSize.toLocaleString()} sat slot
                    </Button>
                  )}
                </>
              )}
              {shortfall.kind === "deposit-btc" && (
                <>
                  <p className="leading-relaxed">
                    Not enough BTC to cover the network fee for this transfer. Add at least{" "}
                    <span className="font-semibold text-white">
                      {shortfall.neededBtcSats.toLocaleString()} sats
                    </span>{" "}
                    of BTC to continue.
                  </p>
                  {onDepositBtc && (
                    <Button
                      size="sm"
                      variant="cta"
                      className="w-full"
                      data-testid="rgb-shortfall-deposit-btc"
                      onClick={onDepositBtc}
                    >
                      Deposit BTC
                    </Button>
                  )}
                </>
              )}
              {shortfall.kind === "needs-slot" && (
                <>
                  <p className="leading-relaxed">
                    This RGB transfer needs a spare colorable UTXO to hold the change. Create one to
                    continue.
                  </p>
                  {onCreateUtxo && (
                    <Button
                      size="sm"
                      variant="cta"
                      className="w-full"
                      data-testid="rgb-shortfall-create-slot"
                      onClick={() => onCreateUtxo()}
                    >
                      Create RGB slot
                    </Button>
                  )}
                </>
              )}
            </div>
          )}

          {foreignProxies.length > 0 && (
            <div
              data-testid="rgb-send-foreign-proxy"
              className="space-y-2 rounded-xl bg-warning/10 px-3.5 py-2.5 text-xs text-warning"
            >
              <p className="leading-relaxed">{t("rgbUx.foreignProxy")}</p>
              <ul className="space-y-1">
                {foreignProxies.map((proxy) => (
                  <li key={proxy.host} data-testid="rgb-send-foreign-proxy-row">
                    <span className="font-semibold">
                      {proxy.operator ?? t("rgbUx.foreignProxyUnknownOperator")}
                    </span>
                    <span className="block break-all font-mono text-white/80">{proxy.host}</span>
                  </li>
                ))}
              </ul>
              <label className="flex items-start gap-2 text-white/85">
                <input
                  type="checkbox"
                  checked={proxyConsent}
                  onChange={(event) => setProxyConsent(event.target.checked)}
                  className="mt-0.5 accent-primary"
                  data-testid="rgb-send-foreign-proxy-consent"
                />
                <span>{t("rgbUx.foreignProxyConsent")}</span>
              </label>
            </div>
          )}
        </div>
      </ScrollArea>

      <div className="absolute left-4 right-4 bottom-3">
        <Button
          variant="cta"
          className="w-full"
          disabled={
            busy ||
            expired ||
            mismatchedAsset ||
            needsProxyConsent ||
            Boolean(invoiceRefusal) ||
            Boolean(shortfall)
          }
          onClick={onConfirm}
          data-testid="rgb-sign-and-send"
        >
          <span className="flex items-center justify-center gap-2">
            {busy ? (
              <Spinner size="sm" tone="current" />
            ) : (
              <Icon name="lock" className="text-icon-md" />
            )}
            {busy ? t("common.processing") : t("rgbUx.signAndSend")}
          </span>
        </Button>
      </div>
    </div>
  );
}
