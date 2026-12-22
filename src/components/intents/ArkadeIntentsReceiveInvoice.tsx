import { qrNetworkLogo } from "@/components/shared/qr-network-logo";
import { Spinner } from "@/components/shared/spinner";
/**
 * Lightning → Arkade over Intents: the real invoice screen.
 *
 * The corridor panel's "Create invoice" used to fall through to the generic
 * Arkade receive (a BIP21 with the ark/boarding addresses and no Lightning
 * leg). This asks the solver for its hold invoice for exactly the amount the
 * user named, shows the bolt11 with what the payer pays and what lands on
 * Arkade, and follows the swap: awaiting payment → paid, claiming → done.
 *
 * The watch alarm claims on its own every two minutes; while this screen is
 * open it claims as soon as the solver has funded the lockup.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Icon, InfoPanel, QrCode, ToneBadge, useToast } from "kaleido-ui";

import { AddressChunks } from "@/components/deposit/AddressChunks";

import {
  claimArkadeIntentsReceive,
  getArkadeIntentsCard,
  listArkadeIntentsSwaps,
  quoteArkadeIntentsReceive,
  type ArkadeIntentsReceiveQuote,
} from "@/lib/runtime/background-api-protocol";
import { classifyArkadeIntentsQuoteError } from "@/hooks/use-arkade-intents-route";
import { deriveIntentsReceiveStage, type IntentsReceiveStage } from "@/lib/intents/receive-status";
import { formatSats, formatSatsNumber } from "@/lib/intents/format-sats";
import { corridorRangeMessage, indicativeCorridorQuote } from "@/lib/intents/indicative-quote";
import { log } from "@/lib/log";

const POLL_MS = 3_000;
/** Don't hammer the venue: one user-side claim attempt per window. */
const CLAIM_RETRY_MS = 10_000;

function remaining(expiresAt: number, now: number): string {
  const left = Math.max(0, Math.round(expiresAt - now));
  const m = Math.floor(left / 60);
  const s = left % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function ArkadeIntentsReceiveInvoice({
  amountSats,
  onBack,
  initialQuote,
  pollMs = POLL_MS,
}: {
  /** What should land on Arkade (exact-out). */
  amountSats: number;
  onBack: () => void;
  /** Preloaded quote (tests/screenshots); otherwise requested on mount. */
  initialQuote?: ArkadeIntentsReceiveQuote;
  pollMs?: number;
}) {
  const { t, i18n } = useTranslation();
  const { toast } = useToast();
  const fmt = (n: number) => formatSatsNumber(n, i18n.language);
  const [quote, setQuote] = useState<ArkadeIntentsReceiveQuote | null>(initialQuote ?? null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [stage, setStage] = useState<IntentsReceiveStage>({ kind: "awaiting_payment" });
  const [now, setNow] = useState(() => Date.now() / 1000);
  const lastClaimRef = useRef(0);
  const requestedRef = useRef(false);

  const requestQuote = useCallback(async () => {
    setQuoteError(null);
    setQuote(null);
    setStage({ kind: "awaiting_payment" });
    try {
      setQuote(await quoteArkadeIntentsReceive(amountSats));
    } catch (error) {
      log.warn("[ArkadeIntents] receive quote failed:", error);
      const issue = classifyArkadeIntentsQuoteError(error);
      const message = error instanceof Error ? error.message : String(error);
      setQuoteError(
        issue === "solver_paused"
          ? t("arkadeLive.solverPaused")
          : issue === "amount_out_of_range"
            ? t("walletUx.arkadeLightningAmountOutOfRange")
            : /claim-daemon/i.test(message)
              ? t("arkadeLive.receiveNoClaimKey")
              : /disabled/i.test(message)
                ? t("arkadeLive.receiveIntentsDisabled")
                : t("arkadeLive.receiveQuoteFailed"),
      );
      if (issue === "amount_out_of_range" && typeof getArkadeIntentsCard === "function") {
        void Promise.resolve()
          .then(() => getArkadeIntentsCard())
          .then((card) => {
            if (card?.status === "live" && card.receive) {
              const rangeMsg = corridorRangeMessage(
                indicativeCorridorQuote("ln_to_ark", amountSats, {
                  feeBps: card.feeBps,
                  receive: card.receive,
                }),
                t as (k: string, o?: Record<string, unknown>) => string,
              );
              const bounds = `(${formatSats(card.receive.minSats)}–${formatSats(card.receive.maxSats)} sats)`;
              setQuoteError(
                rangeMsg
                  ? `${rangeMsg} ${bounds}.`
                  : `${t("walletUx.arkadeLightningAmountOutOfRange")} ${bounds}`,
              );
            }
          })
          .catch(() => undefined);
      }
    }
  }, [amountSats, t]);

  useEffect(() => {
    if (initialQuote || requestedRef.current) return;
    requestedRef.current = true;
    void requestQuote();
  }, [initialQuote, requestQuote]);

  // Follow the swap record while the screen is open.
  useEffect(() => {
    if (!quote) return;
    let cancelled = false;
    const tick = async () => {
      const nowS = Date.now() / 1000;
      setNow(nowS);
      try {
        const { swaps } = await listArkadeIntentsSwaps();
        if (cancelled) return;
        const next = deriveIntentsReceiveStage(
          swaps.find((s) => s.id === quote.rfqId),
          quote.invoiceExpiresAt,
          nowS,
        );
        setStage(next);
        // `claimReceive` drives one venue pass: it notices the solver's lockup
        // (prepared → funded) and claims it. Throttled; the alarm does the same.
        if (
          (next.kind === "claiming" || next.kind === "awaiting_payment") &&
          Date.now() - lastClaimRef.current > CLAIM_RETRY_MS
        ) {
          lastClaimRef.current = Date.now();
          void claimArkadeIntentsReceive(quote.rfqId).catch((error: unknown) =>
            // Not fatal: the reconcile alarm claims too. Keep showing "claiming".
            log.warn("[ArkadeIntents] claim attempt failed:", error),
          );
        }
      } catch (error) {
        log.warn("[ArkadeIntents] receive status poll failed:", error);
      }
    };
    void tick();
    const id = setInterval(() => void tick(), pollMs);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [quote, pollMs]);

  const [copied, setCopied] = useState(false);
  const copyInvoice = useCallback(() => {
    if (!quote) return;
    void navigator.clipboard
      .writeText(quote.invoice)
      .then(() => {
        setCopied(true);
        toast({ title: t("arkadeLive.invoiceCopied") });
      })
      .catch(() => toast({ title: t("arkadeLive.copyFailed"), variant: "destructive" }));
  }, [quote, toast, t]);
  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 2_000);
    return () => clearTimeout(id);
  }, [copied]);

  const statusBadge =
    stage.kind === "completed"
      ? { tone: "success" as const, text: t("arkadeLive.receiveCompleted") }
      : stage.kind === "claiming"
        ? { tone: "info" as const, text: t("arkadeLive.receiveClaiming") }
        : stage.kind === "expired"
          ? { tone: "muted" as const, text: t("arkadeLive.receiveExpired") }
          : stage.kind === "failed"
            ? { tone: "danger" as const, text: t("arkadeLive.receiveFailed") }
            : { tone: "warning" as const, text: t("arkadeLive.receiveAwaiting") };

  if (!quote) {
    return (
      <div className="space-y-3" data-testid="intents-receive-invoice">
        {!quoteError && (
          <div
            className="flex flex-col items-center gap-3 py-10 text-center"
            data-testid="intents-receive-loading"
          >
            <Spinner size="lg" />
            <p className="text-xs text-muted-foreground">{t("arkadeLive.receiveCreating")}</p>
          </div>
        )}
        {quoteError && (
          <div className="space-y-3" data-testid="intents-receive-error">
            <InfoPanel tone="warning">{quoteError}</InfoPanel>
            <div className="flex gap-2">
              <Button variant="surface" className="flex-1" onClick={onBack}>
                {t("arkadeLive.changeAmount")}
              </Button>
              <Button className="flex-1" onClick={() => void requestQuote()}>
                <Icon name="refresh" size="sm" />
                {t("arkadeLive.retry")}
              </Button>
            </div>
          </div>
        )}
      </div>
    );
  }

  const awaiting = stage.kind === "awaiting_payment";
  const feeSats = Math.max(0, quote.payAmountSats - quote.expectedAmountSats);

  return (
    <div
      className="space-y-4 animate-in fade-in zoom-in-95 duration-300"
      data-testid="intents-receive-invoice"
    >
      <div className="flex items-center justify-between gap-2">
        <span
          className="shrink-0 whitespace-nowrap"
          data-testid="intents-receive-status"
          data-stage={stage.kind}
        >
          <ToneBadge tone={statusBadge.tone}>{statusBadge.text}</ToneBadge>
        </span>
        {awaiting && (
          <span className="flex items-center gap-1 text-xs tabular-nums text-muted-foreground">
            <Icon name="schedule" size="sm" />
            <span className="sr-only">{t("arkadeLive.expiresIn")}</span>
            {remaining(quote.invoiceExpiresAt, now)}
          </span>
        )}
      </div>

      <div className="text-center" data-testid="intents-receive-summary">
        <p className="text-xxs font-bold uppercase tracking-widest text-muted-foreground">
          {t("arkadeLive.landsOnArkade")}
        </p>
        <p className="mt-1 text-3xl font-bold tabular-nums text-success">
          {fmt(quote.expectedAmountSats)}{" "}
          <span className="text-base font-semibold text-muted-foreground">sat</span>
        </p>
      </div>

      {awaiting && (
        <div className="flex flex-col items-center gap-3">
          <button
            type="button"
            onClick={copyInvoice}
            aria-label={t("arkadeLive.copyInvoice")}
            className="rounded-2xl bg-white p-3.5 transition-transform active:scale-[0.98]"
          >
            <QrCode
              value={`lightning:${quote.invoice.toUpperCase()}`}
              size={188}
              logoSrc={qrNetworkLogo("lightning")}
            />
          </button>
          <div className="w-full" data-testid="intents-receive-bolt11" data-value={quote.invoice}>
            <AddressChunks value={quote.invoice} collapsedLabel={t("arkadeLive.showInvoice")} />
          </div>
        </div>
      )}
      {stage.kind === "completed" && (
        <InfoPanel tone="success">
          {t("arkadeLive.receiveCompletedDetail", { amount: fmt(quote.expectedAmountSats) })}
        </InfoPanel>
      )}
      {stage.kind === "claiming" && (
        <InfoPanel tone="info">{t("arkadeLive.receiveClaimingDetail")}</InfoPanel>
      )}
      {stage.kind === "expired" && (
        <InfoPanel tone="warning">{t("arkadeLive.receiveExpiredDetail")}</InfoPanel>
      )}
      {stage.kind === "failed" && (
        <InfoPanel tone="warning">{t("arkadeLive.receiveFailedDetail")}</InfoPanel>
      )}

      <dl className="divide-y divide-white/5 rounded-xl bg-card/60 px-3 text-xs">
        <div className="flex items-center justify-between py-2.5">
          <dt className="text-muted-foreground">{t("arkadeLive.payerPays")}</dt>
          <dd className="font-semibold tabular-nums">{fmt(quote.payAmountSats)} sat</dd>
        </div>
        <div className="flex items-center justify-between py-2.5">
          <dt className="text-muted-foreground">{t("arkadeLive.solverFee")}</dt>
          <dd className="font-semibold tabular-nums">{fmt(feeSats)} sat</dd>
        </div>
      </dl>

      {(awaiting || stage.kind === "claiming") && (
        <p className="flex items-start gap-1.5 text-xxs text-muted-foreground">
          <Icon name="lock_open" size="sm" className="shrink-0" />
          {t("arkadeLive.receiveKeepUnlocked")}
        </p>
      )}

      <div className="space-y-2">
        {awaiting && (
          <Button className="w-full" onClick={copyInvoice} data-testid="intents-receive-copy">
            <Icon name={copied ? "check" : "content_copy"} size="sm" />
            {copied ? t("arkadeLive.invoiceCopiedShort") : t("arkadeLive.copyInvoice")}
          </Button>
        )}
        {(stage.kind === "expired" || stage.kind === "failed") && (
          <Button className="w-full" onClick={() => void requestQuote()}>
            <Icon name="refresh" size="sm" />
            {t("arkadeLive.newInvoice")}
          </Button>
        )}
        <Button
          variant={stage.kind === "completed" ? "default" : "ghost"}
          className="w-full"
          onClick={onBack}
        >
          {stage.kind === "completed" ? t("arkadeLive.done") : t("arkadeLive.changeAmount")}
        </Button>
      </div>
    </div>
  );
}
