/**
 * The real Activity detail for an Arkade Intents swap: the status timeline
 * with a countdown from `refund_locktime`, the Rimborsa CTA once refundable,
 * the refunded receipt, and readable errors — wired to the venue's records
 * instead of the gallery's demo data.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Icon, PageHeader, ToneBadge, useToast } from "kaleido-ui";

import {
  arkRecoverVtxos,
  listArkadeIntentsSwaps,
  reconcileArkadeIntents,
  refundArkadeIntentsSwap,
  type ArkadeIntentsSwapView,
} from "@/lib/runtime/background-api-protocol";
import { mapRefundError, type RefundErrorCopy } from "@/lib/intents/refund-error-mapping";
import {
  deriveIntentsSwapScreen,
  intentsSwapNeedsLiveReconcile,
  intentsSwapsNeedingAttention,
} from "@/lib/intents/swap-detail-state";
import { IntentsSwapStatus } from "./IntentsSwapStatus";
import { IntentsRefundError, IntentsRefundReady } from "./IntentsRefundScreens";
import { formatSats, formatDateTime } from "@/lib/intents/format-sats";
import { buildIntentsSwapDetailsText } from "@/lib/intents/swap-details-text";
import { IntentsSwapIdsCard } from "./IntentsSwapIdsCard";
import { shortId } from "@/lib/intents/swap-details-text";
import { useInlineCopy } from "@/hooks/use-inline-copy";

const formatTime = (unixSeconds?: number) =>
  unixSeconds ? formatDateTime(unixSeconds) : undefined;

function RefundedReceipt({
  swap,
  onBack,
  onCopy,
  copied,
}: {
  swap: ArkadeIntentsSwapView;
  onBack: () => void;
  onCopy: () => void;
  copied: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="flex h-screen flex-col overflow-hidden bg-background font-display text-foreground"
      data-testid="intents-refunded"
    >
      <PageHeader
        title={t("arkadeLive.swapRefundedTitle")}
        onBack={onBack}
        right={<ToneBadge tone="success">{t("arkadeLive.refundedBadge")}</ToneBadge>}
      />
      <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 pb-10 pt-6">
        <div className="flex flex-col items-center gap-2 text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-success/20">
            <Icon name="restore" className="text-icon-3xl text-success" />
          </div>
          <h2 className="text-base font-bold">
            {t("arkadeLive.refundedHeadline", { amount: formatSats(swap.fromAmountSats) })}
          </h2>
          <p className="text-xs text-muted-foreground">{t("arkadeLive.refundedDetail")}</p>
        </div>
        <IntentsSwapIdsCard swap={swap} />
      </div>
      <CopyDetailsFooter onCopy={onCopy} copied={copied} />
    </div>
  );
}

function CopyDetailsFooter({ onCopy, copied }: { onCopy: () => void; copied: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="border-t border-border/40 bg-background/95 px-5 py-4">
      <Button
        variant="secondary"
        className="w-full"
        onClick={onCopy}
        data-testid="intents-copy-details"
        data-copied={copied ? "true" : undefined}
      >
        <Icon name={copied ? "check" : "content_copy"} size="sm" />
        {copied ? t("arkadeLive.detailsCopied") : t("paymentsUx.copyDetails")}
      </Button>
    </div>
  );
}

function CancelledReceipt({
  swap,
  onBack,
  onCopy,
  copied,
}: {
  swap: ArkadeIntentsSwapView;
  onBack: () => void;
  onCopy: () => void;
  copied: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="flex h-screen flex-col overflow-hidden bg-background font-display text-foreground"
      data-testid="intents-cancelled"
    >
      <PageHeader title={t("arkadeLive.swapNotStartedTitle")} onBack={onBack} />
      <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 pb-10 pt-6">
        <div className="flex flex-col items-center gap-2 text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-muted/30">
            <Icon name="cancel" className="text-icon-3xl text-muted-foreground" />
          </div>
          <h2 className="text-base font-bold">{t("arkadeLive.swapNotStartedHeadline")}</h2>
          <p className="text-xs text-muted-foreground">{t("arkadeLive.swapNotStartedDetail")}</p>
        </div>
        <IntentsSwapIdsCard swap={swap} />
      </div>
      <CopyDetailsFooter onCopy={onCopy} copied={copied} />
    </div>
  );
}

/**
 * Full-screen detail for one swap. Renders whichever state the record is in
 * and refreshes after a refund press, so the CTA turns into the receipt (or a
 * readable error) without leaving the screen.
 */
export function ArkadeIntentsSwapDetail({
  swapId,
  initialSwap,
  onBack,
}: {
  swapId: string;
  /** Optional preloaded record (screenshots, tests); refreshed from storage. */
  initialSwap?: ArkadeIntentsSwapView;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { copiedKey, copy } = useInlineCopy();
  const [swap, setSwap] = useState<ArkadeIntentsSwapView | null>(initialSwap ?? null);
  const [loaded, setLoaded] = useState(Boolean(initialSwap));
  const [busy, setBusy] = useState(false);
  const [refundError, setRefundError] = useState<RefundErrorCopy | null>(null);

  const swapRef = useRef(swap);
  swapRef.current = swap;

  const reload = useCallback(async () => {
    try {
      const { swaps } = await listArkadeIntentsSwaps();
      const found = swaps.find((s) => s.id === swapId);
      if (found) {
        swapRef.current = found;
        setSwap(found);
      }
    } catch {
      // Keep what we have; the background may be restarting.
    } finally {
      setLoaded(true);
    }
  }, [swapId]);

  const refresh = useCallback(async () => {
    await reload();
    if (!intentsSwapNeedsLiveReconcile(swapRef.current)) return;
    await reconcileArkadeIntents().catch(() => undefined);
    await reload();
  }, [reload]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 5_000);
    return () => clearInterval(timer);
  }, [refresh]);

  const refund = useCallback(async () => {
    if (!swap) return;
    setBusy(true);
    try {
      const { outcome } = await refundArkadeIntentsSwap(swap.id);
      if (outcome.kind === "refunded") {
        toast({
          title: t("intentsRefund.pushed"),
          description: outcome.txid
            ? t("intentsRefund.pushedTxid", { txid: outcome.txid })
            : undefined,
        });
        setRefundError(null);
      } else if (outcome.kind === "settled") {
        toast({ title: t("intentsRefund.settled") });
        setRefundError(null);
      } else {
        setRefundError(
          mapRefundError({
            phase: swap.phase,
            outcomeKind: outcome.kind,
            reason: "reason" in outcome ? (outcome.reason ?? undefined) : undefined,
          }),
        );
      }
      await refresh();
    } catch (error) {
      setRefundError(
        mapRefundError({
          phase: swap.phase,
          message: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      setBusy(false);
    }
  }, [swap, refresh, toast, t]);

  /**
   * The refund press can flip a "Refundable" swap into `needs_recovery` (the
   * lockup's batch was swept), so the recovery the error copy asks for has to
   * be reachable from this screen — not only from Settings or the orphan
   * banner. Recovery brings the swept VTXOs home; the refund itself follows
   * once it confirms, via the reconcile alarm or another press.
   */
  const recover = useCallback(async () => {
    setBusy(true);
    try {
      await arkRecoverVtxos();
      toast({
        title: t("arkadeLive.recoveryBroadcast"),
        description: t("arkadeLive.recoveryBroadcastDetail"),
      });
      setRefundError(null);
    } catch (error) {
      toast({
        variant: "destructive",
        title: t("arkadeLive.recoveryFailed"),
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusy(false);
      await refresh();
    }
  }, [refresh, toast, t]);

  if (!swap) {
    return (
      <div className="flex h-screen flex-col overflow-hidden bg-background font-display text-foreground">
        <PageHeader title={t("arkadeLive.swapDetailTitle")} onBack={onBack} />
        <p className="px-5 pt-6 text-xs text-muted-foreground">
          {loaded ? t("arkadeLive.swapNotFound") : t("arkadeLive.loadingSwap")}
        </p>
      </div>
    );
  }

  const detailsText = buildIntentsSwapDetailsText(
    swap,
    t as (k: string, o?: Record<string, unknown>) => string,
  );
  const copyDetails = () => copy("details", detailsText);
  const detailsCopied = copiedKey === "details";

  if (refundError) {
    return (
      <IntentsRefundError
        copy={refundError}
        swapIdPreview={shortId(swap.id)}
        phaseTrail={swap.phase}
        lockedSats={swap.fromAmountSats}
        details={<IntentsSwapIdsCard swap={swap} />}
        onCopy={copyDetails}
        copied={detailsCopied}
        onRetry={() => {
          setRefundError(null);
          void refresh();
        }}
        onRecover={refundError.cause === "needs_recovery" ? () => void recover() : undefined}
        recoverBusy={busy}
        onBack={() => setRefundError(null)}
      />
    );
  }

  const screen = deriveIntentsSwapScreen(swap);
  const directionLabel =
    swap.direction === "send" ? t("paymentsUx.dirArkToLn") : t("paymentsUx.dirLnToArk");

  switch (screen.kind) {
    case "refunded":
      return (
        <RefundedReceipt swap={swap} onBack={onBack} onCopy={copyDetails} copied={detailsCopied} />
      );
    case "cancelled":
      return (
        <CancelledReceipt swap={swap} onBack={onBack} onCopy={copyDetails} copied={detailsCopied} />
      );
    case "error":
      return (
        <IntentsRefundError
          copy={screen.copy}
          swapIdPreview={shortId(swap.id)}
          phaseTrail={swap.phase}
          lockedSats={swap.direction === "send" ? swap.fromAmountSats : undefined}
          details={<IntentsSwapIdsCard swap={swap} />}
          onCopy={copyDetails}
          copied={detailsCopied}
          onRetry={swap.stuck ? () => void refund() : () => void refresh()}
          onRecover={screen.copy.cause === "needs_recovery" ? () => void recover() : undefined}
          recoverBusy={busy}
          onBack={onBack}
        />
      );
    case "refund_ready":
      return (
        <IntentsRefundReady
          lockedSats={swap.fromAmountSats}
          feeSats={swap.feeSats}
          solverExpiryLabel={formatTime(swap.refundLocktime)}
          onRefund={() => void refund()}
          busy={busy}
          onBack={onBack}
        />
      );
    case "status":
      return (
        <IntentsSwapStatus
          title={
            screen.phase === "paid"
              ? t("arkadeLive.swapCompletedTitle")
              : t("paymentsUx.swapInProgress")
          }
          model={{
            fromSats: swap.fromAmountSats,
            toSats: swap.toAmountSats,
            directionLabel,
            direction: swap.direction,
            phase: screen.phase,
            quotedAtLabel: formatTime(swap.createdAt),
            refundLocktime: swap.direction === "send" ? swap.refundLocktime : undefined,
            fundAmountSats: swap.fromAmountSats,
          }}
          onClose={onBack}
          footer={
            <details className="text-xs text-white/75">
              <summary className="cursor-pointer rounded-lg py-3 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
                {t("makerSwap.technicalDetails")}
              </summary>
              <IntentsSwapIdsCard swap={swap} detailsText={detailsText} />
            </details>
          }
        />
      );
  }
}

/** Home banner: a quiet nudge when a swap has money waiting on the user. */
export function ArkadeIntentsAttentionBanner({
  swaps,
  onOpen,
}: {
  swaps: ArkadeIntentsSwapView[];
  onOpen: (id: string | null) => void;
}) {
  const { t } = useTranslation();
  // Only what needs the user: a pending swap finishes or refunds on its own
  // and already shows in Activity.
  const refundable = intentsSwapsNeedingAttention(swaps).filter((s) => s.stuck === "refund");
  if (refundable.length === 0) return null;
  return (
    <button
      type="button"
      onClick={() => onOpen(refundable.length === 1 ? refundable[0].id : null)}
      className="flex w-full items-center gap-3 rounded-2xl border border-warning/40 bg-warning/10 px-4 py-3 text-left"
      data-testid="intents-attention-banner"
    >
      <Icon name="restore" className="text-warning" />
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold text-foreground">
          {t("arkadeLive.bannerRefundable", { count: refundable.length })}
        </p>
        <p className="text-xxs text-muted-foreground">{t("arkadeLive.bannerHint")}</p>
      </div>
      <Icon name="chevron_right" size="sm" className="text-muted-foreground" />
    </button>
  );
}
