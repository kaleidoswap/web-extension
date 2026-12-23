/**
 * A maker swap's refund: the status banner on the details screen and the
 * review the user confirms before anything is signed.
 *
 * The destination is never chosen here: the background pays this wallet's
 * own address on the lockup chain and the review shows which one. The review
 * also fixes the most the refund pays per vbyte.
 */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Spinner } from "@/components/shared/spinner";
import { useTranslation } from "react-i18next";
import { Button, Icon, PageHeader, SummaryRows, useToast, type IconName } from "kaleido-ui";

import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type {
  MakerV2RefundPreview,
  MakerV2SwapSummary,
} from "@/lib/runtime/background-api-protocol";
import { log } from "@/lib/log";
import { useWalletStore } from "@/store/wallet-store";
import type { TFunction } from "i18next";

import { formatSats } from "./btc-lightning-model";
import {
  approxMinutesForBlocks,
  makerRefundState,
  bitcoinChainLabel,
  refundDestinationNote,
} from "./maker-refund-model";
import { explorerTxUrl, shortHash } from "./progress/progress-model";

const refundLog = log.scope("MakerRefund");

type Net = "mainnet" | "signet";

/** Status line, Refund button and refund txid link for the details screen. */
export function MakerRefundBanner({
  swap,
  network,
  onRefund,
}: {
  swap: MakerV2SwapSummary;
  network: Net;
  onRefund: () => void;
}) {
  const { t } = useTranslation();
  const state = makerRefundState(swap);
  if (state.kind === "none") return null;
  const chain = swap.chain === "liquid" ? "liquid" : "bitcoin";
  const txid = state.kind === "refunding" || state.kind === "refunded" ? state.txid : undefined;
  const href = explorerTxUrl(chain, network, txid);
  const title =
    state.kind === "available"
      ? t("makerSwap.refundAvailable")
      : state.kind === "available-from-block"
        ? t("makerSwap.refundAvailableFromBlock", { block: state.block })
        : state.kind === "refunding"
          ? t("makerSwap.refundInProgress")
          : t("makerSwap.refunded");
  const tone =
    state.kind === "refunded"
      ? "border-success/40 bg-success/10"
      : state.kind === "refunding"
        ? "border-primary/40 bg-primary/10"
        : "border-warning/40 bg-warning/10";
  return (
    <div
      className={`mb-4 space-y-2 rounded-2xl border px-4 py-3 ${tone}`}
      data-testid="maker-refund-banner"
      data-refund-state={state.kind}
    >
      <div className="flex items-center gap-2">
        <Icon
          name={
            state.kind === "refunded"
              ? "check_circle"
              : state.kind === "refunding"
                ? "autorenew"
                : "restore"
          }
          size="sm"
          className={state.kind === "refunding" ? "animate-spin" : undefined}
        />
        <p className="text-sm font-semibold" data-testid="maker-refund-status">
          {title}
        </p>
      </div>
      {txid && (
        <p className="break-all font-mono text-xxs text-muted-foreground">
          {href ? (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              className="underline"
              data-testid="maker-refund-txid"
            >
              {t("makerSwap.refundTxLink")} · {shortHash(txid)}
            </a>
          ) : (
            <span data-testid="maker-refund-txid">{txid}</span>
          )}
        </p>
      )}
      {(state.kind === "available" || state.kind === "available-from-block") && (
        <Button
          className="w-full bg-warning text-background hover:bg-warning/90"
          onClick={onRefund}
          data-testid="maker-refund-open-review"
        >
          <Icon name={state.kind === "available" ? "arrow_back" : "schedule"} size="sm" />
          {state.kind === "available"
            ? t("makerSwap.refundButton")
            : t("makerSwap.refundReviewTitle")}
        </Button>
      )}
    </div>
  );
}

/**
 * The refund review: what comes back first, then the amount locked, the
 * network fee and this wallet's own destination. Confirming sends the refund
 * at no more than the reviewed fee rate, or records the timelock wait.
 */
export function MakerRefundReview({
  swapId,
  network,
  chain,
  onBack,
  onDone,
}: {
  swapId: string;
  network: Net;
  /** The lockup's chain, for the refund transaction's explorer link. */
  chain: "bitcoin" | "liquid";
  onBack: () => void;
  /** After the refund was sent (or the timelock wait recorded). */
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const setCurrentView = useWalletStore((state) => state.setCurrentView);
  const [preview, setPreview] = useState<MakerV2RefundPreview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setPreview(await backgroundApi.previewMakerV2Refund(swapId));
      setLoadError(null);
    } catch (err) {
      refundLog.warn("refund preview failed", err);
      setLoadError((err as Error)?.message ?? String(err));
    }
  }, [swapId]);

  useEffect(() => {
    void load();
  }, [load]);

  const confirm = useCallback(async () => {
    if (!preview) return;
    setBusy(true);
    try {
      const outcome = await backgroundApi.refundMakerV2Submarine(
        swapId,
        preview.state === "ready" || preview.state === "waiting"
          ? { confirmed: true, maxFeeSatPerVb: preview.feeSatPerVb }
          : { confirmed: true },
      );
      if (outcome.state === "broadcast" || outcome.state === "confirmed") {
        toast({ title: t("makerSwap.refundSent") });
        onDone();
      } else if (outcome.state === "waiting") {
        toast({
          title: t("makerSwap.refundAvailableFromBlock", { block: outcome.refundableAtHeight }),
          description: t("makerSwap.refundWaitingTimelock", { block: outcome.refundableAtHeight }),
        });
        onDone();
      } else {
        toast({
          title: t("makerSwap.refundNothing"),
          description: outcome.state === "not-refundable" ? outcome.reason : undefined,
        });
        void load();
      }
    } catch (err) {
      toast({
        title: t("makerSwap.refundFailed"),
        description: (err as Error)?.message ?? String(err),
        variant: "destructive",
      });
      void load();
    } finally {
      setBusy(false);
    }
  }, [load, onDone, preview, swapId, t, toast]);

  return (
    <MakerRefundReviewView
      preview={preview}
      loadError={loadError}
      busy={busy}
      network={network}
      chain={chain}
      onBack={onBack}
      onRetry={() => void load()}
      onConfirm={() => void confirm()}
      onOpenRgbSettings={() => setCurrentView("settings-account-rgb")}
    />
  );
}

/** The refund review's screen for a given preview, without the loading and sending. */
export function MakerRefundReviewView({
  preview,
  loadError,
  busy,
  network,
  chain,
  onBack,
  onRetry,
  onConfirm,
  onOpenRgbSettings,
}: {
  preview: MakerV2RefundPreview | null;
  loadError: string | null;
  busy: boolean;
  network: Net;
  chain: "bitcoin" | "liquid";
  onBack: () => void;
  onRetry: () => void;
  onConfirm: () => void;
  onOpenRgbSettings: () => void;
}) {
  const { t } = useTranslation();
  const reviewed = preview && (preview.state === "ready" || preview.state === "waiting");
  // The refund pays this wallet's own address; it is named even while the RGB
  // account is offline. Only no address at all (locked, indexer down) blocks it.
  const destinationNote = reviewed
    ? refundDestinationNote(preview.destinationAccount, t as TFunction)
    : null;
  const confirmable = reviewed && preview.destination !== null;
  // Non-Bitcoin lockups (L-USDT, USDT-RGB) keep their own refund path: no
  // fee review here, the destination is still this wallet's own account.
  const direct = preview?.state === "direct";
  const waiting = preview?.state === "waiting" && preview.timeoutBlockHeight !== null;
  const settled = preview && (preview.state === "refunding" || preview.state === "refunded");
  const settledHref = settled ? explorerTxUrl(chain, network, preview.txid) : undefined;

  return (
    <div
      className="flex h-screen flex-col overflow-hidden bg-background font-display text-foreground"
      data-testid="maker-refund-review"
    >
      <PageHeader title={t("makerSwap.refundReviewTitle")} onBack={onBack} />
      <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 pb-28 pt-6">
        {!preview && !loadError && (
          <div className="flex justify-center py-8">
            <Spinner size="sm" tone="muted" />
          </div>
        )}
        {loadError && (
          <div
            className="space-y-2 rounded-xl bg-warning/10 px-3 py-2.5 text-xs text-warning"
            role="status"
            data-testid="maker-refund-load-error"
          >
            <p className="font-semibold">{t("makerSwap.refundPrepareFailed")}</p>
            <details>
              <summary className="cursor-pointer">{t("makerSwap.technicalDetails")}</summary>
              <p className="break-words font-mono">{loadError}</p>
            </details>
            <Button size="sm" variant="secondary" className="w-full" onClick={onRetry}>
              <Icon name="refresh" size="sm" />
              {t("makerSwap.refundRetry")}
            </Button>
          </div>
        )}

        {reviewed && (
          <>
            <RefundHero
              icon={waiting ? "schedule" : "restore"}
              tone="warning"
              label={t("makerSwap.refundYouReceive")}
              title={`≈ ${formatSats(preview.receiveSat)}`}
              detail={t("makerSwap.refundReviewIntro")}
            />

            {waiting && (
              <div
                className="space-y-1 rounded-2xl border border-warning/40 bg-warning/10 p-4 text-xs"
                data-testid="maker-refund-waiting"
              >
                <p className="font-semibold">
                  {preview.blocksRemaining !== null
                    ? t("makerSwap.refundBlocksRemaining", {
                        blocks: preview.blocksRemaining,
                        minutes: approxMinutesForBlocks(preview.blocksRemaining, network),
                      })
                    : t("makerSwap.refundAvailableFromBlock", {
                        block: preview.timeoutBlockHeight,
                      })}
                </p>
                <p className="leading-relaxed text-muted-foreground">
                  {t("makerSwap.refundWaitingTimelock", { block: preview.timeoutBlockHeight })}
                </p>
              </div>
            )}

            <div className="rounded-2xl bg-card/70 p-4" data-testid="maker-refund-summary">
              <SummaryRows
                rows={[
                  {
                    label: t("makerSwap.refundLockedAmount"),
                    value: formatSats(preview.lockupSat),
                  },
                  {
                    label: t("makerSwap.refundNetworkFee"),
                    value: `− ${formatSats(preview.estimatedFeeSat)}`,
                    hint: `${preview.feeSatPerVb} sat/vB`,
                  },
                  {
                    label: t("makerSwap.refundYouReceive"),
                    value: `≈ ${formatSats(preview.receiveSat)}`,
                    emphasis: true,
                  },
                  {
                    label: t("makerSwap.refundDestination"),
                    value: preview.destination
                      ? shortHash(preview.destination, 10, 8)
                      : t("makerSwap.refundDestinationUnavailable"),
                    hint: t("makerSwap.refundAccountValue", {
                      network: bitcoinChainLabel(preview.destinationAccount.chain),
                    }),
                    mono: Boolean(preview.destination),
                  },
                ]}
              />
            </div>
            {!preview.destination && (
              <div
                className="space-y-2 rounded-2xl border border-warning/40 bg-warning/10 p-4 text-xs"
                role="status"
                data-testid="maker-refund-destination-error"
              >
                <p className="leading-relaxed">{t("makerSwap.refundAddressFailed")}</p>
                {preview.destinationError && (
                  <details>
                    <summary className="cursor-pointer">{t("makerSwap.technicalDetails")}</summary>
                    <p className="break-words font-mono">{preview.destinationError}</p>
                  </details>
                )}
                <Button
                  size="sm"
                  className="w-full"
                  onClick={onRetry}
                  data-testid="maker-refund-retry"
                >
                  <Icon name="refresh" size="sm" />
                  {t("makerSwap.refundRetry")}
                </Button>
              </div>
            )}
            {preview.destination && destinationNote && (
              <div
                className="space-y-2 rounded-2xl border border-border/60 bg-card/50 p-4 text-xs"
                role="note"
                data-testid="maker-refund-destination-note"
                data-state={preview.destinationAccount.state}
              >
                <p className="leading-relaxed text-muted-foreground">{destinationNote}</p>
                <Button
                  size="sm"
                  variant="secondary"
                  className="w-full"
                  onClick={onOpenRgbSettings}
                  data-testid="maker-refund-open-rgb-settings"
                >
                  {t("makerSwap.refundOpenRgbSettings")}
                </Button>
              </div>
            )}
            <details
              className="rounded-2xl bg-card/40 px-4 py-3 text-xs"
              data-testid="maker-refund-details"
            >
              <summary className="cursor-pointer font-semibold text-muted-foreground">
                {t("makerSwap.technicalDetails")}
              </summary>
              <div className="mt-3 space-y-2">
                <SummaryRows
                  rows={[
                    {
                      label: t("makerSwap.refundMethod"),
                      value:
                        preview.path === "cooperative"
                          ? t("makerSwap.refundPathCooperative")
                          : t("makerSwap.refundPathScript"),
                    },
                    ...(preview.destination
                      ? [
                          {
                            label: t("makerSwap.refundDestination"),
                            value: (
                              <span className="break-all" data-testid="maker-refund-destination">
                                {preview.destination}
                              </span>
                            ),
                            mono: true,
                          },
                        ]
                      : []),
                  ]}
                />
                <p className="px-1 text-xxs leading-relaxed text-muted-foreground">
                  {t("makerSwap.refundFeeHint", { rate: preview.feeSatPerVb })}
                </p>
              </div>
            </details>
          </>
        )}

        {settled && (
          <RefundHero
            icon={preview.state === "refunded" ? "check_circle" : "autorenew"}
            tone={preview.state === "refunded" ? "success" : "primary"}
            spin={preview.state === "refunding"}
            title={
              preview.state === "refunded"
                ? t("makerSwap.refunded")
                : t("makerSwap.refundInProgress")
            }
            detail={
              settledHref ? (
                <a
                  href={settledHref}
                  target="_blank"
                  rel="noreferrer"
                  className="underline"
                  data-testid="maker-refund-review-txid"
                >
                  {t("makerSwap.refundTxLink")} · {shortHash(preview.txid)}
                </a>
              ) : (
                <span className="break-all font-mono" data-testid="maker-refund-review-txid">
                  {preview.txid}
                </span>
              )
            }
          />
        )}
        {preview?.state === "not-refundable" && (
          <div className="space-y-3" role="status" data-testid="maker-refund-nothing">
            <RefundHero icon="info" tone="muted" title={t("makerSwap.refundNothing")} />
            <details className="rounded-2xl bg-card/40 px-4 py-3 text-xs">
              <summary className="cursor-pointer font-semibold text-muted-foreground">
                {t("makerSwap.technicalDetails")}
              </summary>
              <p className="mt-2 break-words font-mono text-xxs">{preview.reason}</p>
            </details>
          </div>
        )}
        {direct && (
          <RefundHero
            icon="restore"
            tone="warning"
            title={t("makerSwap.refundButton")}
            detail={t("makerSwap.refundDirectHint")}
          />
        )}
      </div>

      <div className="absolute inset-x-0 bottom-0 border-t border-border/40 bg-background/95 px-5 py-4">
        {confirmable || direct ? (
          <Button
            className="w-full bg-warning text-background hover:bg-warning/90"
            disabled={busy}
            onClick={onConfirm}
            data-testid="maker-refund-confirm"
            data-waiting={waiting ? "true" : undefined}
          >
            {busy ? (
              <Spinner size="sm" tone="current" />
            ) : confirmable && waiting ? (
              <>
                <Icon name="schedule" size="sm" />
                {t("makerSwap.refundScheduleConfirm", { block: preview.timeoutBlockHeight })}
              </>
            ) : confirmable ? (
              <>
                <Icon name="arrow_back" size="sm" />
                {t("makerSwap.refundConfirm", { amount: `≈ ${formatSats(preview.receiveSat)}` })}
              </>
            ) : (
              t("makerSwap.refundButton")
            )}
          </Button>
        ) : (
          (settled || preview?.state === "not-refundable") && (
            <Button
              variant="secondary"
              className="w-full"
              onClick={onBack}
              data-testid="maker-refund-close"
            >
              {t("common.close")}
            </Button>
          )
        )}
      </div>
    </div>
  );
}

const HERO_TONES = {
  warning: "bg-warning/20 text-warning",
  success: "bg-success/20 text-success",
  primary: "bg-primary/20 text-primary",
  muted: "bg-muted text-muted-foreground",
} as const;

function RefundHero({
  icon,
  tone,
  spin,
  label,
  title,
  detail,
}: {
  icon: IconName;
  tone: keyof typeof HERO_TONES;
  spin?: boolean;
  label?: string;
  title: string;
  detail?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2 text-center" data-testid="maker-refund-hero">
      <div
        className={`flex h-14 w-14 items-center justify-center rounded-full ${HERO_TONES[tone]}`}
      >
        <Icon name={icon} className={spin ? "animate-spin text-icon-2xl" : "text-icon-2xl"} />
      </div>
      {label && (
        <p className="text-xxs font-bold uppercase tracking-wider text-muted-foreground">{label}</p>
      )}
      <p className="text-2xl font-bold tabular-nums">{title}</p>
      {detail && <p className="max-w-xs text-xs leading-relaxed text-muted-foreground">{detail}</p>}
    </div>
  );
}
