import { usePolling } from "@/hooks/use-polling";
import { listNodeTransfers } from "@/lib/runtime/background-api-protocol";
import { rgbReceiveStateFromStatus } from "@/lib/transfers/rgb-receive-tracking";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  RgbNetworkIcon,
  Icon,
  PageHeader,
  ScrollArea,
  SwapStepList,
  useToast,
} from "kaleido-ui";
import type { SwapStepItem } from "kaleido-ui";
import { BTC_ASSET_ID } from "@/types/wallet";
import { useWalletStore } from "@/store/wallet-store";
import type { WalletAccountNetwork } from "@/lib/wallet/networks";

function truncateMiddle(value: string, head = 12, tail = 10): string {
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

function explorerTxUrl(txid: string, network: WalletAccountNetwork): string | null {
  switch (network) {
    case "mainnet":
      return `https://mempool.space/tx/${txid}`;
    case "testnet":
      return `https://mempool.space/testnet/tx/${txid}`;
    case "signet":
      return `https://mempool.space/signet/tx/${txid}`;
    case "mutinynet":
      return `https://mutinynet.com/tx/${txid}`;
    case "regtest":
      return null;
  }
}

export interface RgbSendStatusProps {
  displayAmount: number;
  selectedAssetId: string;
  selectedAsset?: { ticker?: string };
  destination: string;
  networkLabel: string;
  /** Optional invoice expiration timestamp (unix seconds), shown while waiting for recipient acceptance. */
  expiresAt?: number | null;
  txResult: {
    paymentHash?: string;
    payment_hash?: string;
    txid?: string;
    batch_transfer_idx?: number | string;
  } | null;
  onClose: () => void;
  onGoToActivity: () => void;
}

/**
 * RGB send status timeline. Replaces the generic “Payment Sent!” success screen
 * so the user sees recipient acceptance → broadcast → confirmation progress.
 * Stages follow the matching wallet transfer; a batch index alone is not
 * evidence of broadcast or settlement.
 */
export function RgbSendStatus({
  displayAmount,
  selectedAssetId,
  selectedAsset,
  destination,
  networkLabel,
  expiresAt = null,
  txResult,
  onClose,
  onGoToActivity,
}: RgbSendStatusProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const rgbL1Network = useWalletStore((s) => s.accounts.RGB_L1.network);
  const ticker = selectedAsset?.ticker ?? (selectedAssetId === BTC_ASSET_ID ? "BTC" : "RGB");
  const amountLabel =
    selectedAssetId === BTC_ASSET_ID
      ? `${Math.round(displayAmount).toLocaleString()} sats`
      : `${displayAmount} ${ticker}`;

  const txid =
    txResult?.txid ||
    txResult?.paymentHash ||
    txResult?.payment_hash ||
    (txResult?.batch_transfer_idx != null ? String(txResult.batch_transfer_idx) : "");
  const [transferState, setTransferState] = useState<string | null>(null);
  const [statusError, setStatusError] = useState(false);
  const l1Connected = useWalletStore((s) => s.accounts.RGB_L1.connected);
  usePolling(
    async () => {
      try {
        const { transfers } = await listNodeTransfers(
          { asset_id: selectedAssetId },
          l1Connected ? "RGB_L1" : "RGB_LN",
        );
        const match = transfers?.find(
          (row) =>
            (txResult?.txid && row.txid === txResult.txid) ||
            (txResult?.batch_transfer_idx != null &&
              row.batch_transfer_idx != null &&
              String(row.batch_transfer_idx) === String(txResult.batch_transfer_idx)),
        );
        if (match) setTransferState(rgbReceiveStateFromStatus(match.status));
        setStatusError(false);
      } catch {
        setStatusError(true);
      }
    },
    5_000,
    transferState !== "received" && transferState !== "failed",
  );
  const settled = transferState === "received";
  const hasBroadcast = transferState === "incoming" || settled;
  const failed = transferState === "failed";
  const awaitingRecipient = transferState === "waiting";
  const explorer =
    hasBroadcast && txResult?.txid ? explorerTxUrl(txResult.txid, rgbL1Network) : null;

  const deadlineLabel = useMemo(() => {
    if (expiresAt == null || !Number.isFinite(expiresAt)) return null;
    return new Date(expiresAt * 1000).toLocaleString();
  }, [expiresAt]);

  const steps: SwapStepItem[] = useMemo(
    () => [
      {
        id: "recipient",
        label: t("rgbUx.stepWaitingRecipient"),
        description: hasBroadcast
          ? t("rgbUx.stepWaitingRecipientDone")
          : deadlineLabel
            ? `The receiver must open their wallet to accept this before ${deadlineLabel}.`
            : "The receiver must open their wallet to accept this.",
        status: hasBroadcast ? "done" : "active",
      },
      {
        id: "broadcast",
        label: t("rgbUx.stepBroadcast"),
        description: hasBroadcast
          ? t("rgbUx.stepBroadcastDone")
          : "Waiting for broadcast confirmation from the wallet.",
        status: hasBroadcast ? "done" : "pending",
      },
      {
        id: "confirmed",
        label: settled ? "Confirmed" : "Awaiting confirmation",
        description: settled ? "Transfer settled." : t("rgbUx.stepConfirmedWaiting"),
        status: settled ? "done" : hasBroadcast ? "active" : "pending",
      },
    ],
    [t, hasBroadcast, settled, deadlineLabel],
  );

  const copyTxid = async () => {
    if (!txid) return;
    try {
      await navigator.clipboard.writeText(txid);
      toast({ title: t("common.copied") });
    } catch {
      /* ignore */
    }
  };

  return (
    <div
      className="relative h-screen bg-background text-foreground font-display flex flex-col overflow-hidden"
      data-testid="rgb-send-status"
    >
      <PageHeader
        className="flex-wrap gap-y-2 [&_[data-slot=page-header-leading]]:min-w-[min(100%,15rem)] [&_.truncate]:whitespace-normal [&_.truncate]:break-words [&_.truncate]:overflow-visible"
        title={
          failed
            ? "Transfer failed"
            : settled
              ? "RGB sent"
              : awaitingRecipient
                ? t("rgbUx.waitingForRecipientTitle")
                : t("rgbUx.sendInProgress")
        }
        right={
          <span className="rounded-full bg-network-rgb/15 px-2 py-0.5 text-xs font-bold uppercase tracking-wider text-network-rgb">
            <RgbNetworkIcon className="inline-block size-3.5 mr-1" alt="" />
            RGB · {networkLabel || "—"}
          </span>
        }
      />

      <ScrollArea className="flex-1" viewportClassName="px-4 pt-4 pb-28">
        <div className="space-y-3">
          <div className="flex flex-col items-center gap-1.5 py-2">
            <div className="size-12 rounded-full bg-primary/15 flex items-center justify-center">
              <RgbNetworkIcon className="size-8" alt="" />
            </div>
            <p className="text-2xl font-bold">{amountLabel}</p>
            <p className="text-xs text-white/70 font-mono truncate max-w-full px-4">
              → {truncateMiddle(destination, 16, 8)}
            </p>
          </div>

          {failed ? (
            <p role="alert" className="text-sm text-danger">
              This transfer failed. Review its details in Activity before trying again.
            </p>
          ) : (
            <div className="rounded-xl bg-white/5 px-3.5 py-3">
              <SwapStepList steps={steps} />
            </div>
          )}
          {statusError && (
            <p role="alert" className="text-xs text-warning">
              Status refresh failed; the transfer is not necessarily failed. Check Activity.
            </p>
          )}

          {txid && (
            <div className="rounded-xl bg-white/5 px-3.5 py-2.5 space-y-2">
              <p className="text-xs font-bold uppercase tracking-widest text-white/70">
                {t("rgbUx.txid")}
              </p>
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs text-white/70 truncate flex-1">
                  {truncateMiddle(txid, 14, 12)}
                </span>
                <button
                  type="button"
                  onClick={() => void copyTxid()}
                  className="flex items-center gap-1 text-xs text-white/75 hover:text-white"
                >
                  <Icon name="content_copy" className="text-icon-sm" />
                  {t("common.copy")}
                </button>
              </div>
              {explorer && (
                <a
                  href={explorer}
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center justify-between text-xs text-info font-semibold"
                >
                  <span className="flex items-center gap-1.5">
                    <Icon name="open_in_new" className="text-icon-sm" />
                    {t("rgbUx.openInExplorer")}
                  </span>
                </a>
              )}
            </div>
          )}
        </div>
      </ScrollArea>

      <div className="absolute left-4 right-4 bottom-3 flex gap-2">
        <Button variant="outline" className="flex-1" onClick={onClose}>
          {t("common.close")}
        </Button>
        <Button variant="ghost" className="flex-1 text-primary" onClick={onGoToActivity}>
          {t("rgbUx.goToActivity")}
        </Button>
      </div>
    </div>
  );
}
