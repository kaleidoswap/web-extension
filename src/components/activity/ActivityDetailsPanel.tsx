import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { ActivityDetailRow, Icon, StatusBadge, ToneBadge } from "kaleido-ui";
import { explorerAccountForLayer, explorerTxUrl } from "@/lib/explorer";
import { useWalletStore } from "@/store/wallet-store";
import { NetworkBadgeWrapper } from "../shared/NetworkBadgeWrapper";
import {
  confirmationCount,
  useRgbConfirmationProgress,
  type RgbConfirmationProgress,
} from "./use-rgb-confirmations";
import type { ActivityItem } from "./types";
import { getCarrierInfo } from "./carrier";
import {
  REFUNDED_STATUS,
  formatCarrierValue,
  formatFullDate,
  mapStatusToBadge,
  truncateId,
} from "./formatters";

interface ActivityDetailsPanelProps {
  item: ActivityItem;
  copiedField: string | null;
  onCopy: (text: string, fieldId: string) => void;
  formatBtcAmount: (sats: number | bigint) => string;
  /** Opens the carrier-value explainer for this item. */
  onCarrierInfo?: () => void;
  /**
   * Confirmations read by the list; leave undefined to let the panel read its
   * own, null when unknown.
   */
  confirmationProgress?: RgbConfirmationProgress | null;
}

/** rgb-lib's transfer kinds, as the user reads them. */
const RGB_TRANSFER_KIND_LABELS: Record<string, string> = {
  ReceiveBlind: "Blinded receive",
  ReceiveWitness: "Witness receive",
  Send: "Send",
  Issuance: "Issuance",
  Inflation: "Inflation",
};

/** Expanded detail rows for a single activity item (txid, fee, network, …). */
/** The details of one item, standalone: reads its own confirmations. */
function useOwnConfirmationProgress(item: ActivityItem, enabled: boolean) {
  const items = useMemo(() => (enabled ? [item] : []), [enabled, item]);
  return useRgbConfirmationProgress(items).get(item.id) ?? null;
}

export function ActivityDetailsPanel({
  item,
  copiedField,
  onCopy,
  formatBtcAmount,
  onCarrierInfo,
  confirmationProgress: confirmationProgressProp,
}: ActivityDetailsPanelProps) {
  const { t } = useTranslation();
  const ownProgress = useOwnConfirmationProgress(item, confirmationProgressProp === undefined);
  const confirmationProgress =
    confirmationProgressProp === undefined ? ownProgress : confirmationProgressProp;
  const carrierInfo = getCarrierInfo(item.layer);
  const explorerAccount = explorerAccountForLayer(item.layer);
  const explorerNetwork = useWalletStore((state) =>
    explorerAccount ? state.accounts?.[explorerAccount]?.network : undefined,
  );
  const explorerUrl =
    item.source === "payment" ||
    item.phase === "awaitingRecipient" ||
    item.phase === "preparing" ||
    item.phase === "waitingSafeHeight"
      ? null
      : explorerTxUrl(item.layer, explorerNetwork, item.txid);

  return (
    // Rows carry a uniform min-h-8 (kaleido-ui 0.1.99) so text-only and
    // badge rows share one rhythm; space-y-1 sets the gap between them.
    <div
      className="space-y-1"
      data-testid={item.type === "swap" ? "activity-swap-row" : undefined}
      data-payment-hash={item.type === "swap" ? item.paymentHash : undefined}
      data-from-ticker={item.type === "swap" ? item.from : undefined}
      data-to-ticker={item.type === "swap" ? item.to : undefined}
    >
      {item.txid && (
        <ActivityDetailRow
          // Arkade rows are source "payment" but their id is a VTXO txid,
          // not a payment hash — label it for what it is.
          label={
            item.source === "payment" && item.layer !== "Arkade" ? "Payment Hash" : "Transaction ID"
          }
          value={truncateId(item.txid)}
          fullValue={item.txid}
          onCopy={() => onCopy(item.txid, `txid-${item.id}`)}
          isCopied={copiedField === `txid-${item.id}`}
        />
      )}

      {explorerUrl && (
        <ActivityDetailRow
          label="Explorer"
          value={
            <a
              href={explorerUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(event) => event.stopPropagation()}
              className="inline-flex items-center gap-1 text-primary hover:underline"
            >
              View transaction
              <Icon name="open_in_new" className="text-icon-sm" />
            </a>
          }
        />
      )}

      {item.preimage && (
        <ActivityDetailRow
          label="Preimage"
          value={truncateId(item.preimage)}
          fullValue={item.preimage}
          onCopy={() => onCopy(item.preimage!, `preimage-${item.id}`)}
          isCopied={copiedField === `preimage-${item.id}`}
        />
      )}

      {item.type === "swap" && item.from && item.to && (
        <ActivityDetailRow label="Swap" value={`${item.from} → ${item.to}`} />
      )}

      {item.asset !== "BTC" && (
        <ActivityDetailRow
          label="Asset"
          value={item.assetName ? `${item.assetName} (${item.assetTicker})` : item.assetTicker}
        />
      )}

      {/* Carrier value (see carrier.ts) — rendered for any network with a
          registry entry once its items carry btcAmountMsat. The card's
          sub-line shows the same figure but stays non-interactive. */}
      {item.btcAmountMsat != null && carrierInfo && (
        <CarrierValueRow
          label={carrierInfo.rowLabel}
          value={formatCarrierValue(Math.floor(item.btcAmountMsat / 1000))}
          onInfo={onCarrierInfo}
        />
      )}

      {item.fee != null && item.fee > 0 && (
        <ActivityDetailRow label="Fee" value={formatBtcAmount(item.fee)} />
      )}
      {item.networkFee != null && item.networkFee > 0 && (
        <ActivityDetailRow label="Network fee" value={formatBtcAmount(item.networkFee)} />
      )}

      {item.timestamp && <ActivityDetailRow label="Date" value={formatFullDate(item.timestamp)} />}

      <ActivityDetailRow
        label="Network"
        value={<NetworkBadgeWrapper network={item.layer} showLabel />}
      />

      {/* What was actually traded. The headline amount only shows the asset that
          arrived, which on its own doesn't describe a swap at all. Stacked one
          leg per line — the row clamps its value to 65% width with truncation,
          so the single-line "A → B" form always got cut off. */}
      {item.type === "swap" && item.from && item.to && (
        <ActivityDetailRow
          label="Swapped"
          value={
            <span className="flex flex-col items-end gap-0.5 whitespace-normal break-words text-right leading-tight">
              <span>{item.from}</span>
              <span className="text-white/50">→ {item.to}</span>
            </span>
          }
        />
      )}

      {item.source === "transfer" && item.kind && (
        <ActivityDetailRow
          label="Transfer Kind"
          value={RGB_TRANSFER_KIND_LABELS[item.kind] ?? item.kind}
        />
      )}

      {item.recipientId && (
        <ActivityDetailRow
          label="Recipient ID"
          value={truncateId(item.recipientId, 6)}
          fullValue={item.recipientId}
          onCopy={() => onCopy(item.recipientId!, `recipient-${item.id}`)}
          isCopied={copiedField === `recipient-${item.id}`}
        />
      )}

      {item.origin && <ActivityDetailRow label="Connected App" value={item.origin} />}

      {item.zapRequestId && (
        <ActivityDetailRow
          label="Zap Request"
          value={truncateId(item.zapRequestId, 6)}
          fullValue={item.zapRequestId}
          onCopy={() => onCopy(item.zapRequestId!, `zap-${item.id}`)}
          isCopied={copiedField === `zap-${item.id}`}
        />
      )}

      {item.zapReceiptStatus && (
        <ActivityDetailRow label="NIP-57 Receipt" value={item.zapReceiptStatus} />
      )}

      {item.invoicePreview && <ActivityDetailRow label="Invoice" value={item.invoicePreview} />}

      {item.clientPubkey && (
        <ActivityDetailRow
          label="NWC Client"
          value={truncateId(item.clientPubkey, 6)}
          fullValue={item.clientPubkey}
          onCopy={() => onCopy(item.clientPubkey!, `nwc-client-${item.id}`)}
          isCopied={copiedField === `nwc-client-${item.id}`}
        />
      )}

      {item.relay && <ActivityDetailRow label="Relay" value={item.relay} />}

      {/* Same dotted leader + min-h-8 rhythm as ActivityDetailRow, so the
          Status row reads as part of the list. */}
      <div className="flex min-h-8 items-center gap-3 py-1 last:pb-0">
        <span className="shrink-0 text-xxs font-bold uppercase tracking-wider text-muted-foreground">
          Status
        </span>
        <span
          aria-hidden
          className="min-w-4 flex-1 self-center border-b border-dotted border-white/15"
        />
        {item.status === REFUNDED_STATUS ? (
          // StatusBadge has no "refunded" (and throws on unknown values).
          <span data-testid="activity-status-refunded">
            <ToneBadge tone="info">
              <Icon name="restore" className="text-icon-sm" />
              {item.label ?? "Refunded"}
            </ToneBadge>
          </span>
        ) : (
          <>
            {item.status === "pending" && item.phase && (
              <span data-testid="activity-rgb-phase" className="text-xs font-semibold text-warning">
                {confirmationCount(confirmationProgress)
                  ? t("rgbPhase.confirmingProgress", { ...confirmationCount(confirmationProgress) })
                  : t(`rgbPhase.${item.phase}`)}
              </span>
            )}
            <StatusBadge status={mapStatusToBadge(item.status)} />
          </>
        )}
      </div>
      {item.status === "failed" && item.failureReason && (
        <p
          data-testid="activity-rgb-failure-reason"
          className="pt-1 text-xs leading-relaxed text-white/70"
        >
          {t(`rgbFailureReason.${item.failureReason}`)}
        </p>
      )}
      {item.status === "pending" && item.phase && (
        <p
          data-testid="activity-rgb-phase-reason"
          className="pt-1 text-xs leading-relaxed text-white/70"
        >
          {confirmationCount(confirmationProgress)
            ? t("rgbPhaseReason.confirmingProgress", { ...confirmationCount(confirmationProgress) })
            : confirmationProgress?.notSeen && item.phase === "confirming"
              ? t("rgbPhaseReason.confirmingNotSeen")
              : item.phase === "awaitingPayment" && item.expiresAt
                ? t("rgbPhaseReason.awaitingPaymentUntil", {
                    date: new Date(item.expiresAt * 1000).toLocaleString(),
                  })
                : t(`rgbPhaseReason.${item.phase}`)}
        </p>
      )}
    </div>
  );
}

function CarrierValueRow({
  label,
  value,
  onInfo,
}: {
  label: string;
  value: string;
  onInfo?: () => void;
}) {
  return (
    <div className="flex min-h-8 items-center gap-3 py-1 last:pb-0">
      <span className="flex shrink-0 items-center gap-1 text-xxs font-bold uppercase tracking-wider text-muted-foreground">
        {label}
        {onInfo && (
          <button
            type="button"
            aria-label={`What is ${label.toLowerCase()}?`}
            title={`What is ${label.toLowerCase()}?`}
            onClick={(event) => {
              event.stopPropagation();
              onInfo();
            }}
            className="-my-1 rounded-md p-1 text-white/30 transition-colors hover:text-primary active:scale-95"
          >
            <Icon name="info" className="block text-icon-sm" />
          </button>
        )}
      </span>
      <span
        aria-hidden
        className="min-w-4 flex-1 self-center border-b border-dotted border-white/15"
      />
      <span className="truncate font-mono text-xs font-medium text-white/90">{value}</span>
    </div>
  );
}
