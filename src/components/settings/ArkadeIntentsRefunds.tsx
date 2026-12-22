/**
 * Swaps that need a person.
 *
 * The reconcile alarm settles and refunds on its own every two minutes, so a
 * healthy swap never appears here. What it cannot finish is what this section
 * is for: a funded send whose solver went quiet, and a lockup whose batch was
 * swept out from under it.
 *
 * Only sends can strand the user's money. On a receive the payer's hold
 * invoice is never captured unless we claim, so a failure costs them nothing
 * — listing those would be inventing an emergency to act on.
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Icon, InfoPanel, ToneBadge, useToast } from "kaleido-ui";

import {
  arkRecoverVtxos,
  listArkadeIntentsSwaps,
  refundArkadeIntentsSwap,
  type ArkadeIntentsSwapView,
} from "@/lib/runtime/background-api-protocol";
import { mapRefundError } from "@/lib/intents/refund-error-mapping";
import { computeRefundCountdown, formatRefundCountdown } from "@/lib/transfers/refund-countdown";
import { formatSats, formatDateTime } from "@/lib/intents/format-sats";

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** "in 12 min" / "3 h ago" — a locktime is only ever read as a distance. */
function relative(unixSeconds: number, t: Translate): string {
  const deltaMinutes = Math.round((unixSeconds - Date.now() / 1000) / 60);
  const ahead = deltaMinutes >= 0;
  const minutes = Math.abs(deltaMinutes);
  const text =
    minutes < 60
      ? t("arkadeLive.durationMinutes", { count: minutes })
      : t("arkadeLive.durationHours", { count: Math.round(minutes / 60) });
  return ahead ? t("arkadeLive.relativeIn", { text }) : t("arkadeLive.relativeAgo", { text });
}

function StuckSwap({ swap, onDone }: { swap: ArkadeIntentsSwapView; onDone: () => void }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);

  const refund = useCallback(async () => {
    setBusy(true);
    try {
      const { outcome } = await refundArkadeIntentsSwap(swap.id);
      switch (outcome.kind) {
        case "refunded":
          toast({
            title: t("intentsRefund.pushed"),
            description: outcome.txid
              ? t("intentsRefund.pushedTxid", { txid: outcome.txid })
              : undefined,
          });
          break;
        case "settled":
          toast({ title: t("intentsRefund.settled") });
          break;
        case "not_yet":
          toast({
            variant: "destructive",
            title: t("intentsRefund.notYet"),
            description: t("intentsRefund.notYetDescription", {
              time: formatDateTime(outcome.availableAt),
            }),
          });
          break;
        case "recover":
          toast({ variant: "destructive", title: t("intentsRefund.recover") });
          break;
        case "pending":
          toast({
            variant: "destructive",
            title: t("intentsRefund.pending"),
            description: outcome.reason ?? t("intentsRefund.pendingDescription"),
          });
          break;
        case "failed":
          toast({
            variant: "destructive",
            title: t("intentsRefund.failed"),
            description: outcome.reason ?? t("intentsRefund.failedUnknown"),
          });
          break;
      }
      onDone();
    } catch (error) {
      toast({
        variant: "destructive",
        title: t("intentsRefund.failed"),
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusy(false);
    }
  }, [swap.id, onDone, toast, t]);

  const recover = useCallback(async () => {
    setBusy(true);
    try {
      await arkRecoverVtxos();
      // Recovery only brings the swept VTXOs home; the refund still has to be
      // pushed afterwards, which the next reconcile pass will attempt.
      toast({
        title: t("arkadeLive.recoveryBroadcast"),
        description: t("arkadeLive.recoveryBroadcastDetail"),
      });
      onDone();
    } catch (error) {
      toast({
        variant: "destructive",
        title: t("arkadeLive.recoveryFailed"),
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusy(false);
    }
  }, [onDone, toast, t]);

  return (
    <div className="space-y-3 rounded-xl bg-white/[0.05] p-4" data-testid="intents-stuck-swap">
      <div className="flex items-center justify-between gap-2">
        <span className="text-icon-xs font-medium">
          {t("arkadeLive.satsLocked", { amount: formatSats(swap.fromAmountSats) })}
        </span>
        <ToneBadge tone={swap.stuck === "wait" ? "muted" : "warning"}>
          {swap.stuck === "recover"
            ? t("arkadeLive.needsRecovery")
            : swap.stuck === "wait"
              ? t("arkadeLive.waitingBadge")
              : t("arkadeLive.refundableBadge")}
        </ToneBadge>
      </div>

      <p className="text-xxs leading-snug text-muted-foreground">
        {swap.stuck === "recover"
          ? t("arkadeLive.stuckRecoverHint")
          : swap.stuck === "wait"
            ? swap.refundLocktime
              ? t("arkadeLive.stuckWaitHint", {
                  when: relative(swap.refundLocktime, t as Translate),
                })
              : t("arkadeLive.stuckWaitNoLocktimeHint")
            : t("arkadeLive.stuckRefundHint")}
      </p>

      {swap.failureReason && (
        <p className="break-words text-xxs leading-snug text-destructive">
          {(() => {
            const mapped = mapRefundError({
              phase: swap.phase,
              reason: swap.failureReason,
            });
            return mapped.cause === "unknown"
              ? t("intentsRefund.lastError", { reason: swap.failureReason })
              : t("arkadeLive.errorWithCause", {
                  headline: t(`arkadeLive.refundError.${mapped.cause}.headline`),
                  cause: t(`arkadeLive.refundError.${mapped.cause}.cause`),
                });
          })()}
        </p>
      )}
      {swap.stuck === "wait" && swap.refundLocktime && (
        <p className="text-xxs text-warning">
          {(() => {
            const c = computeRefundCountdown(swap.refundLocktime);
            return c && !c.ready
              ? t("arkadeLive.refundIn", { time: formatRefundCountdown(c) })
              : null;
          })()}
        </p>
      )}

      {swap.stuck === "recover" && (
        <Button className="w-full" disabled={busy} onClick={() => void recover()}>
          <Icon name="restore" size="sm" />
          {t("arkadeLive.recoverVtxos")}
        </Button>
      )}
      {swap.stuck === "refund" && (
        <Button className="w-full" disabled={busy} onClick={() => void refund()}>
          <Icon name="arrow_back" size="sm" />
          {t("arkadeLive.pushRefund")}
        </Button>
      )}
    </div>
  );
}

export function ArkadeIntentsRefunds() {
  const { t } = useTranslation();
  const [swaps, setSwaps] = useState<ArkadeIntentsSwapView[] | null>(null);

  const refresh = useCallback(async () => {
    try {
      const { swaps: all } = await listArkadeIntentsSwaps();
      setSwaps(all.filter((swap) => swap.stuck));
    } catch {
      // A read failure is not an emergency to render: leave the section absent
      // rather than claiming there are no stuck swaps.
      setSwaps(null);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!swaps || swaps.length === 0) return null;

  return (
    <div className="space-y-3" data-testid="intents-refunds">
      <h2 className="px-1 text-xxs font-bold uppercase tracking-wider text-muted-foreground">
        {t("arkadeLive.needsAttention")}
      </h2>
      <InfoPanel tone="warning">{t("arkadeLive.needsAttentionHint")}</InfoPanel>
      {swaps.map((swap) => (
        <StuckSwap key={swap.id} swap={swap} onDone={() => void refresh()} />
      ))}
    </div>
  );
}
