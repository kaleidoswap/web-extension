import { useEffect, useRef, useState } from "react";
import { makerAssetArtwork } from "./swap-asset-logo";
import { Spinner } from "@/components/shared/spinner";
import { useTranslation } from "react-i18next";
import { Button, Icon } from "kaleido-ui";

import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type {
  MakerV2ReversePaymentProtocol,
  MakerV2SwapSummary,
} from "@/lib/runtime/background-api-protocol";
import { log } from "@/lib/log";

import {
  formatSats,
  chainSteps,
  chainSwapAssets,
  formatUsdt,
  formatUsdtExact,
  lockedBelowReview,
  reversePayoutOf,
  reverseSteps,
  submarineSourceOf,
  submarineSteps,
  swapPhase,
  swapUsdtDecimals,
} from "./btc-lightning-model";
import { MAKER_ACCOUNT_NETWORK } from "./maker-routes";
import {
  Chip,
  ConfirmMeter,
  EventLog,
  IdList,
  RouteRail,
  SuccessCard,
} from "./progress/ProgressParts";
import {
  explorerTxUrl,
  type AssetMark,
  type IdRow,
  type LegState,
  type ProgressEvent,
  type RouteNode,
} from "./progress/progress-model";
import type { SwapSelectorNetwork } from "./swap-selector-options";
import { swapEtaMinutesLeft } from "./swap-eta";

const progressLog = log.scope("MakerSwapProgress");

/** The maker's live status for the swap on screen; the watcher records it only once a minute. */
const STATUS_POLL_MS = 8_000;
/** While the screen is open, settle as soon as the chain allows, not on the watcher's tick. */
const SETTLE_POLL_MS = 10_000;

const PAYER_LABEL: Record<MakerV2ReversePaymentProtocol, string> = {
  SPARK: "Spark",
  RGB_LN: "Lightning node",
  EXTERNAL_LN: "Lightning wallet",
  ARKADE: "Arkade",
};

function durationLabel(fromMs: number, toMs: number): string {
  const seconds = Math.max(0, Math.round((toMs - fromMs) / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes > 0 ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

function satNumber(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

function legState(status: string | undefined): LegState {
  return status === "done" ? "done" : status === "active" ? "live" : "pending";
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** The wallet's last error, said in a way the user can act on. The raw text stays under it. */
function errorCopy(raw: string, t: Translate): string {
  if (/fundRgbHtlcLock|fundLiquidPset|cannot lock USDT/i.test(raw)) {
    return t("makerSwap.errorAssetEngine");
  }
  if (/fees in L-BTC|of L-BTC in the Liquid account/i.test(raw)) return t("makerSwap.errorLbtc");
  if (/not supported by RGB_L1|cannot claim USDT-RGB/i.test(raw)) return t("makerSwap.errorEngine");
  if (/unlock the wallet/i.test(raw)) return t("makerSwap.errorLocked");
  if (/insufficient funds|not enough/i.test(raw)) return t("makerSwap.errorFunds");
  return t("makerSwap.errorRetry");
}

interface MakerSwapProgressProps {
  swapId: string;
  swap: MakerV2SwapSummary | null;
  fromNetwork: SwapSelectorNetwork | null;
  toNetwork: SwapSelectorNetwork | null;
  /** Reverse only: the account that pays, for a retry when the first payment did not start. */
  payer: MakerV2ReversePaymentProtocol | null;
  busy: boolean;
  onPay: (protocol: MakerV2ReversePaymentProtocol) => void;
  onRefund: () => void;
  /** The screen shows its own refund banner and button (MakerSwapDetail). */
  hideRefundButton?: boolean;
  onDone: () => void;
  /** What the review showed leaving the source account, when this session reviewed the swap. */
  reviewedDebit?: number;
}

/**
 * Where a maker-rs v2 swap is: the route as coins on a rail, the lockup's
 * confirmations as a meter, a timestamped log with every transaction and the
 * identifiers on screen. A broadcast claim is the success moment. While open
 * it asks for a settle pass every few seconds; the background watcher
 * finishes the swap either way.
 */
export function MakerSwapProgress({
  swapId,
  swap,
  fromNetwork,
  toNetwork,
  payer,
  busy,
  onPay,
  onRefund,
  hideRefundButton = false,
  onDone,
  reviewedDebit,
}: MakerSwapProgressProps) {
  const { t } = useTranslation();
  const tr = t as unknown as Translate;
  const [liveStatus, setLiveStatus] = useState<string | null>(null);
  const settling = useRef(false);
  const reverse = swap?.kind === "reverse";
  // On-chain BTC in, L-USDT on Liquid out: no Lightning leg, but a claim to drive.
  const chainSwap = swap?.kind === "chain";
  const settled = Boolean(swap?.claimConfirmed);

  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      try {
        const state = await backgroundApi.getMakerV2SwapStatus(swapId);
        if (!cancelled && typeof state?.status === "string") setLiveStatus(state.status);
      } catch (err) {
        progressLog.warn("maker status unavailable", err);
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), STATUS_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [swapId]);

  useEffect(() => {
    if ((!reverse && !chainSwap) || settled) return;
    const settle = async () => {
      if (settling.current) return;
      settling.current = true;
      try {
        await backgroundApi.settleMakerV2SwapNow(swapId);
      } catch (err) {
        // The record keeps the reason; the watcher retries regardless.
        progressLog.debug("settle pass did not finish", err);
      } finally {
        settling.current = false;
      }
    };
    void settle();
    const timer = setInterval(() => void settle(), SETTLE_POLL_MS);
    return () => clearInterval(timer);
  }, [reverse, chainSwap, settled, swapId]);

  if (!swap) {
    return (
      <div className="space-y-3.5" data-testid="maker-swap-progress" data-phase="loading">
        <div className="h-24 animate-pulse rounded-2xl bg-card/70" />
        <div className="mx-auto h-12 w-44 animate-pulse rounded-xl bg-card/70" />
        <div className="h-36 animate-pulse rounded-2xl bg-card/70" />
      </div>
    );
  }

  const payout = reverse || chainSwap ? reversePayoutOf(swap) : null;
  const source = reverse ? null : submarineSourceOf(swap);
  const usdtPayout = payout === "USDT-RGB" || payout === "L-USDT";
  const assetSource = source === "USDT-RGB" || source === "L-USDT";
  const usdtDecimals = swapUsdtDecimals(swap);
  const liquid = swap.chain === "liquid";
  const chain = liquid ? "liquid" : "bitcoin";
  const sourceLabel = source === "USDT-RGB" ? "RGB" : liquid ? "Liquid" : "Bitcoin";
  // A broadcast claim stays pending until independently confirmed.
  const settledPhase = swapPhase(swap, liveStatus);
  const phase = settledPhase;
  const steps = reverse
    ? reverseSteps(swap, liveStatus)
    : chainSwap
      ? chainSteps(swap, liveStatus)
      : submarineSteps(swap, liveStatus);
  const stepOf = (id: string) => legState(steps.find((step) => step.id === id)?.status);
  const awaitingPayment =
    reverse &&
    phase === "pending" &&
    !swap.claimed &&
    !swap.paying &&
    steps[0]?.status === "active";
  const payerLabel = swap.paymentProtocol ? PAYER_LABEL[swap.paymentProtocol] : "Lightning";
  const fromLabel = reverse ? payerLabel : sourceLabel;
  const debitSat = reverse ? (swap.corridorFundSat ?? swap.invoiceAmount) : swap.expectedAmount;
  // An asset submarine locks USDT units, not sats: shown unrounded, as quoted.
  const debit = assetSource ? formatUsdtExact(debitSat, usdtDecimals) : formatSats(debitSat);
  const chainAssets = chainSwap ? chainSwapAssets(swap) : null;
  const arrivesAmount = chainSwap
    ? chainAssets?.to === "L-USDT"
      ? formatUsdt(swap.receiveAmount ?? 0, usdtDecimals).replace(/\s*USDT$/, "")
      : satNumber(swap.receiveAmount ?? 0)
    : reverse
      ? usdtPayout
        ? formatUsdt(swap.expectedAmount, usdtDecimals).replace(/\s*USDT$/, "")
        : satNumber(swap.expectedAmount)
      : satNumber(swap.invoiceAmount);
  const arrivesUnit = usdtPayout ? "USDT" : "sat";
  // A chain swap funds and refunds on its from-chain and is claimed on the other.
  const claimChain = chainSwap ? (chainAssets?.to === "BTC" ? "bitcoin" : "liquid") : chain;
  const arrives = `${arrivesAmount} ${arrivesUnit}`;
  // A funding never seen on chain fails its refund lookups by design; the
  // note below explains it instead.
  const showError = phase !== "done" && Boolean(swap.lastError) && !swap.fundingNotSeen;
  const network = swap.network;
  const lockAsset = payout === "L-USDT" ? "L-USDT" : usdtPayout ? "USDT" : "BTC";
  const viaArkade = swap.paymentProtocol === "ARKADE";

  const nodes: RouteNode[] = chainSwap
    ? [
        {
          ticker: chainAssets?.from === "L-USDT" ? "USDT" : "BTC",
          ...makerAssetArtwork(chainAssets?.from ?? "BTC", network, swap.assetId),
          network: fromNetwork ?? (chainAssets?.from === "L-USDT" ? "Liquid" : "Bitcoin"),
          label: chainAssets?.from === "L-USDT" ? "Liquid" : "Bitcoin",
          sub: debit,
        },
        {
          ticker: chainAssets?.to === "L-USDT" ? "USDT" : "BTC",
          ...makerAssetArtwork(chainAssets?.to ?? "BTC", network, swap.assetId),
          network: toNetwork ?? (chainAssets?.to === "BTC" ? "Bitcoin" : "Liquid"),
          label: chainAssets?.to === "BTC" ? "Bitcoin" : "Liquid",
          sub: arrives,
        },
      ]
    : reverse
      ? [
          {
            ticker: "BTC",
            network:
              fromNetwork ??
              (swap.paymentProtocol ? MAKER_ACCOUNT_NETWORK[swap.paymentProtocol] : "LN"),
            label: payerLabel,
            sub: debit,
          },
          ...(viaArkade ? [{ ticker: "BTC", network: "LN" as const, label: "Lightning" }] : []),
          {
            ticker: usdtPayout ? "USDT" : "BTC",
            ...makerAssetArtwork(payout ?? "BTC", network, swap.assetId),
            network: toNetwork ?? (liquid ? "Liquid" : usdtPayout ? "RGB" : "Bitcoin"),
            label: liquid ? "Liquid" : usdtPayout ? "RGB" : "Bitcoin",
            sub: arrives,
          },
        ]
      : [
          {
            ticker: assetSource ? "USDT" : "BTC",
            ...makerAssetArtwork(source ?? "BTC", network, swap.assetId),
            network: fromNetwork ?? (source === "USDT-RGB" ? "RGB" : liquid ? "Liquid" : "Bitcoin"),
            label: sourceLabel,
            sub: debit,
          },
          { ticker: "BTC", network: toNetwork ?? "LN", label: "Lightning", sub: arrives },
        ];
  const fromMark: AssetMark = nodes[0];
  const toMark: AssetMark = nodes[nodes.length - 1];
  const toPayout: LegState =
    phase === "done" ? "done" : stepOf("lockup") === "pending" ? "pending" : "live";
  const legs: LegState[] = reverse
    ? viaArkade
      ? [stepOf("pay"), toPayout]
      : [stepOf("pay") === "done" ? toPayout : stepOf("pay")]
    : [phase === "done" ? "done" : swap.funded || swap.fundedTxid ? "live" : "pending"];

  const events: ProgressEvent[] = reverse
    ? [
        {
          id: "pay",
          title: tr(stepOf("pay") === "done" ? "makerSwap.paidFrom" : "makerSwap.payingFrom", {
            account: payerLabel,
          }),
          detail: debit,
          at: swap.paidAt,
          state: stepOf("pay"),
          asset: fromMark,
        },
        {
          id: "lockup",
          title:
            stepOf("lockup") === "pending"
              ? tr("makerSwap.makerLocks", { asset: lockAsset })
              : tr("makerSwap.makerLocked", { amount: arrives }),
          txid: swap.lockupTxid,
          href: explorerTxUrl(chain, network, swap.lockupTxid),
          at: swap.lockupSeenAt,
          state: stepOf("lockup"),
          asset: toMark,
        },
        {
          id: "claim",
          title: tr(swap.claimed ? "makerSwap.claimDone" : "makerSwap.claiming"),
          detail: swap.claimed && !swap.claimConfirmed ? tr("makerSwap.confirming") : undefined,
          txid: swap.claimTxid,
          href: explorerTxUrl(chain, network, swap.claimTxid),
          at: swap.claimedAt,
          state: swap.claimed ? "done" : stepOf("claim"),
          asset: toMark,
        },
      ]
    : steps.map((step) => {
        const txid =
          step.id === "lockup"
            ? swap.fundedTxid
            : step.id === "refund"
              ? swap.refundTxid
              : chainSwap && step.id === "server"
                ? swap.lockupTxid
                : chainSwap && step.id === "claim"
                  ? swap.claimTxid
                  : undefined;
        const onClaimSide = chainSwap && (step.id === "server" || step.id === "claim");
        return {
          id: step.id,
          title: step.label,
          detail: typeof step.description === "string" ? step.description : undefined,
          txid,
          href: explorerTxUrl(onClaimSide ? claimChain : chain, network, txid),
          at:
            step.id === "refund"
              ? swap.refundedAt
              : step.id === "lockup" && txid
                ? swap.createdAt
                : chainSwap && step.id === "claim"
                  ? swap.claimedAt
                  : undefined,
          state: legState(step.status),
          asset: step.id === "lockup" || step.id === "refund" ? fromMark : toMark,
        };
      });

  // A maker lock is progress, not completion; keep the arrival card pending.
  const arriving =
    (reverse && phase === "pending" && stepOf("lockup") !== "pending" && !swap.lockupLost) ||
    (chainSwap && phase === "pending" && swap.claimed);
  const needed = swap.lockupConfirmationsNeeded;
  const minutesLeft = phase === "pending" ? swapEtaMinutesLeft(swap, steps) : null;
  const etaText =
    minutesLeft !== null ? tr("makerSwap.etaMinutesLeft", { count: minutesLeft }) : null;
  const showMeter =
    reverse && phase === "pending" && needed !== undefined && stepOf("lockup") === "live";

  const ids: IdRow[] = [
    { label: tr("makerSwap.swapId"), value: swap.id, display: swap.id },
    ...(swap.fundedTxid
      ? [
          {
            label: tr("makerSwap.fundTx"),
            value: swap.fundedTxid,
            href: explorerTxUrl(chain, network, swap.fundedTxid),
          },
        ]
      : []),
    ...(swap.lockupTxid
      ? [
          {
            label: tr("makerSwap.lockTx"),
            value: swap.lockupTxid,
            href: explorerTxUrl(claimChain, network, swap.lockupTxid),
          },
        ]
      : []),
    ...(swap.claimTxid
      ? [
          {
            label: tr("makerSwap.claimTx"),
            value: swap.claimTxid,
            href: explorerTxUrl(claimChain, network, swap.claimTxid),
          },
        ]
      : []),
    ...(swap.refundTxid
      ? [
          {
            label: tr("makerSwap.refundTx"),
            value: swap.refundTxid,
            href: explorerTxUrl(chain, network, swap.refundTxid),
          },
        ]
      : []),
    ...(swap.paymentHash ? [{ label: tr("makerSwap.paymentHash"), value: swap.paymentHash }] : []),
    ...(swap.corridorSwapId
      ? [{ label: tr("makerSwap.corridorId"), value: swap.corridorSwapId }]
      : []),
  ];

  const feeSat = chainSwap
    ? null
    : reverse
      ? usdtPayout
        ? swap.corridorFundSat !== undefined
          ? swap.corridorFundSat - swap.invoiceAmount
          : null
        : swap.invoiceAmount - swap.expectedAmount
      : assetSource
        ? null
        : swap.expectedAmount - swap.invoiceAmount;
  const doneAt = swap.claimedAt ?? swap.claimConfirmedAt;
  const forFrom = tr("makerSwap.forFrom", { amount: debit, account: fromLabel });
  const belowReview =
    assetSource && reviewedDebit !== undefined && lockedBelowReview(swap, reviewedDebit)
      ? tr("makerSwap.lockedBelowReview", {
          reviewed: formatUsdtExact(reviewedDebit, usdtDecimals),
        })
      : null;

  return (
    <div className="space-y-3.5" data-testid="maker-swap-progress" data-phase={phase}>
      {phase === "done" || arriving ? (
        <SuccessCard
          eyebrow={tr(arriving ? "makerSwap.arriving" : "makerSwap.inYourWallet")}
          pending={arriving}
          asset={toMark}
          fromAsset={fromMark}
          amount={arrivesAmount}
          unit={arrivesUnit}
          detail={forFrom}
          chips={
            <>
              {!arriving && doneAt && (
                <Chip tone="primary">{durationLabel(swap.createdAt, doneAt)}</Chip>
              )}
              {feeSat !== null && feeSat > 0 && (
                <Chip>{tr("makerSwap.feeChip", { fee: formatSats(feeSat) })}</Chip>
              )}
              {reverse && swap.claimed && !swap.claimConfirmed && (
                <Chip>{tr("makerSwap.confirming")}</Chip>
              )}
              {arriving && etaText && <Chip tone="primary">{etaText}</Chip>}
            </>
          }
        />
      ) : (
        <>
          <RouteRail nodes={nodes} legs={legs} />
          <div className="flex flex-col items-center gap-0.5 text-center">
            <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
              {phase === "failed" ? tr("makerSwap.notCompleted") : tr("makerSwap.youReceive")}
            </span>
            <span className="text-3xl font-extrabold tabular-nums tracking-tight">
              {arrivesAmount}
              <span className="ml-1.5 text-base font-bold text-muted-foreground">
                {arrivesUnit}
              </span>
            </span>
            <span className="text-xs tabular-nums text-muted-foreground">{forFrom}</span>
            {etaText && phase === "pending" && (
              <span
                className="mt-1 text-xs font-semibold tabular-nums text-primary"
                data-testid="maker-swap-eta"
              >
                {etaText}
              </span>
            )}
            {belowReview && (
              <span className="text-xs text-muted-foreground" data-testid="maker-swap-below-review">
                {belowReview}
              </span>
            )}
          </div>
        </>
      )}

      {showMeter && needed !== undefined && (
        <ConfirmMeter
          count={swap.lockupConfirmations ?? 0}
          needed={needed}
          title={tr("makerSwap.meterTitle", { asset: lockAsset })}
          detail={tr("makerSwap.meterDetail", { needed })}
          asset={toMark}
        />
      )}

      {showError && (
        <div
          className="space-y-1 rounded-xl bg-warning/10 px-3 py-2.5 text-xs text-warning"
          data-testid="maker-swap-error"
          role="status"
        >
          <p className="flex items-start gap-2 font-semibold">
            <Icon name="warning" size="sm" className="mt-0.5 shrink-0" />
            <span>{errorCopy(swap.lastError ?? "", tr)}</span>
          </p>
          <details className="pl-6">
            <summary className="cursor-pointer">{tr("makerSwap.technicalDetails")}</summary>
            <p className="break-words font-mono text-xs">{swap.lastError}</p>
          </details>
        </div>
      )}

      <EventLog events={events} />

      {awaitingPayment && payer && (
        <Button className="w-full" disabled={busy} onClick={() => onPay(payer)}>
          {busy ? <Spinner size="sm" tone="current" /> : `Pay ${formatSats(swap.invoiceAmount)}`}
        </Button>
      )}

      {!reverse && swap.refundable && !hideRefundButton && (
        <Button
          variant="outline"
          className="w-full"
          disabled={busy}
          onClick={onRefund}
          data-testid="maker-swap-refund"
        >
          {busy ? <Spinner size="sm" tone="current" /> : "Refund now"}
        </Button>
      )}

      {swap.fundingNotSeen ? (
        <p
          className="px-1 text-center text-xs leading-relaxed text-muted-foreground"
          data-testid="maker-swap-not-seen-note"
        >
          {tr("makerSwap.notSeenNote")}
        </p>
      ) : (
        assetSource &&
        phase !== "done" && (
          <p
            className="px-1 text-center text-xs leading-relaxed text-muted-foreground"
            data-testid="maker-swap-refund-note"
          >
            {source === "L-USDT" ? tr("makerSwap.refundNoteLiquid") : tr("makerSwap.refundNoteRgb")}
          </p>
        )
      )}

      <details className="text-xs text-white/75">
        <summary className="cursor-pointer py-2">{tr("makerSwap.technicalDetails")}</summary>
        <IdList rows={ids} copiedLabel={tr("makerSwap.copied")} />
      </details>

      {phase === "pending" && (
        <p className="px-1 text-center text-xs leading-relaxed text-muted-foreground">
          {tr("makerSwap.backgroundNotice")}
        </p>
      )}

      <Button
        variant={phase === "pending" ? "surface" : "default"}
        className="w-full"
        onClick={onDone}
      >
        Done
      </Button>
    </div>
  );
}
