import { useTranslation } from "react-i18next";
import type { ReactNode } from "react";
import { Icon, cn, useToast } from "kaleido-ui";

import { SwapAssetIcon } from "../SwapAssetIcon";
import {
  clockTime,
  shortHash,
  type AssetMark,
  type IdRow,
  type LegState,
  type ProgressEvent,
  type RouteNode,
} from "./progress-model";

/**
 * Coins on a rail: where the money is now. Each segment between two nodes
 * fills with the brand gradient when its leg is done, and the leg in flight
 * carries a sweep.
 */
export function RouteRail({ nodes, legs }: { nodes: RouteNode[]; legs: LegState[] }) {
  return (
    <div className="rounded-2xl bg-card/70 px-3 pb-3 pt-4" data-testid="swap-route-rail">
      <div className="flex items-start">
        {nodes.map((node, i) => {
          const reached = i === 0 || legs[i - 1] === "done";
          return (
            <div key={`${node.ticker}-${node.label}`} className="contents">
              {i > 0 && <RailSegment state={legs[i - 1] ?? "pending"} />}
              <div className="flex w-16 shrink-0 flex-col items-center gap-1.5 text-center">
                <SwapAssetIcon
                  ticker={node.ticker}
                  network={node.network}
                  assetId={node.assetId}
                  assetNetwork={node.assetNetwork}
                  size={40}
                />
                <span
                  className={cn(
                    "text-xxs font-semibold leading-tight",
                    reached ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  {node.label}
                  {node.sub && (
                    <span className="block font-normal tabular-nums text-muted-foreground">
                      {node.sub}
                    </span>
                  )}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function RailSegment({ state }: { state: LegState }) {
  return (
    <div className="relative mt-5 h-1 flex-1 overflow-hidden rounded-full bg-white/10">
      <div
        className={cn(
          "bg-brand-gradient absolute inset-y-0 left-0 rounded-full transition-all duration-500",
          state === "done" ? "w-full" : state === "live" ? "w-3/5" : "w-0",
        )}
      />
      {state === "live" && (
        <div className="swap-rail-sweep absolute inset-y-0 w-1/4 bg-gradient-to-r from-transparent via-white/60 to-transparent" />
      )}
    </div>
  );
}

/**
 * Confirmations as a ring of `needed` segments, filled one block at a time.
 * Blocks come when they come, so it shows the count, not a countdown.
 */
export function ConfirmMeter({
  count,
  needed,
  title,
  detail,
  asset,
}: {
  count: number;
  needed: number;
  title: string;
  detail: string;
  asset?: AssetMark;
}) {
  const segments = Math.min(12, Math.max(1, Number.isFinite(needed) ? Math.floor(needed) : 1));
  const circumference = 2 * Math.PI * 24;
  const gap = segments > 1 ? 6 : 0;
  const arc = circumference / segments - gap;
  const shown = Math.min(Math.max(0, Number.isFinite(count) ? count : 0), segments);

  return (
    <div
      className="flex items-center gap-3.5 rounded-2xl bg-card/70 px-3.5 py-3"
      data-testid="swap-confirm-meter"
    >
      <div className="relative size-14 shrink-0">
        <svg viewBox="0 0 60 60" className="size-full -rotate-90" aria-hidden>
          {Array.from({ length: segments }, (_, i) => {
            const state = i < shown ? "done" : i === shown ? "live" : "pending";
            return (
              <circle
                key={i}
                cx="30"
                cy="30"
                r="24"
                fill="none"
                strokeWidth="6"
                strokeLinecap="round"
                strokeDasharray={`${arc} ${circumference - arc}`}
                strokeDashoffset={-i * (arc + gap)}
                className={cn(
                  state === "done"
                    ? "stroke-primary"
                    : state === "live"
                      ? "swap-breathe stroke-secondary"
                      : "stroke-white/10",
                )}
              />
            );
          })}
        </svg>
        <span className="absolute inset-0 flex items-baseline justify-center pt-[19px] text-sm font-extrabold tabular-nums">
          {shown}
          <span className="text-xxs font-bold text-muted-foreground">/{needed}</span>
        </span>
      </div>
      <div className="min-w-0">
        <p className="flex items-center gap-1.5 text-sm font-bold">
          {asset && (
            <SwapAssetIcon
              ticker={asset.ticker}
              network={asset.network}
              assetId={asset.assetId}
              assetNetwork={asset.assetNetwork}
              size={20}
            />
          )}
          {title}
        </p>
        <p className="text-xxs leading-relaxed text-muted-foreground">{detail}</p>
      </div>
    </div>
  );
}

/** What happened and when, with each transaction one tap from the explorer. */
export function EventLog({ events }: { events: ProgressEvent[] }) {
  const { t } = useTranslation();
  return (
    <ol className="rounded-2xl bg-card/70 px-3 py-1" data-testid="swap-event-log">
      {events.map((event, i) => (
        <li
          key={event.id}
          data-state={event.state}
          aria-current={event.state === "live" ? "step" : undefined}
          className={cn(
            "grid grid-cols-[20px_minmax(0,1fr)] items-start gap-2.5 py-3",
            i < events.length - 1 && "border-b border-white/[0.06]",
          )}
        >
          <span className="mt-0.5 flex size-5 items-center justify-center" aria-hidden="true">
            {event.state === "done" ? (
              <Icon name="check_circle" size="sm" className="text-primary" />
            ) : event.state === "live" ? (
              <Icon
                name="autorenew"
                size="sm"
                className="text-secondary motion-safe:animate-spin"
              />
            ) : (
              <span className="size-2.5 rounded-full border-2 border-muted-foreground" />
            )}
          </span>
          <div className="min-w-0">
            <p
              className={cn(
                "flex items-center gap-2 text-sm leading-snug",
                event.state === "pending" ? "font-medium text-muted-foreground" : "font-bold",
              )}
            >
              {event.asset && (
                <SwapAssetIcon
                  ticker={event.asset.ticker}
                  network={event.asset.network}
                  assetId={event.asset.assetId}
                  assetNetwork={event.asset.assetNetwork}
                  size={18}
                  className={cn("shrink-0", event.state === "pending" && "opacity-50")}
                />
              )}
              <span className="min-w-0 break-words">{event.title}</span>
              <span className="sr-only">
                {t(
                  event.state === "done"
                    ? "arkadeLive.completedBadge"
                    : event.state === "live"
                      ? "paymentsUx.swapInProgress"
                      : "walletUx.pending",
                )}
              </span>
            </p>
            {(event.detail || event.txid) && (
              <p className="mt-1 break-words text-xs leading-relaxed text-white/75">
                {event.txid && shortHash(event.txid)}
                {event.txid && event.detail && " · "}
                {event.detail}
                {event.href && (
                  <a
                    href={event.href}
                    target="_blank"
                    rel="noreferrer"
                    className="ml-1 inline-flex min-h-6 min-w-6 items-center justify-center align-middle text-primary hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                    aria-label="Open in explorer"
                    title="Open in explorer"
                  >
                    <Icon name="open_in_new" size="sm" />
                  </a>
                )}
              </p>
            )}
            {typeof event.at === "number" &&
              Number.isFinite(event.at) &&
              !Number.isNaN(new Date(event.at).getTime()) && (
                <time
                  dateTime={new Date(event.at).toISOString()}
                  className="mt-1 block text-xs tabular-nums text-white/75"
                >
                  {clockTime(event.at)}
                </time>
              )}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Identifiers on screen, each with a copy button. Nothing folded away. */
export function IdList({ rows, copiedLabel }: { rows: IdRow[]; copiedLabel: string }) {
  const { toast } = useToast();
  const copy = (value: string) => {
    void navigator.clipboard
      ?.writeText(value)
      .then(() => toast({ title: copiedLabel }))
      .catch(() => undefined);
  };
  return (
    <div className="space-y-1.5 px-1" data-testid="swap-id-list">
      {rows.map((row) => (
        <div key={row.label} className="flex items-center gap-3 text-xxs">
          <span className="mr-auto shrink-0 text-muted-foreground">{row.label}</span>
          <button
            type="button"
            onClick={() => copy(row.value)}
            title={row.value}
            className="flex min-w-0 items-center gap-1.5 font-mono text-white/70 hover:text-foreground"
          >
            <span className="truncate">{row.display ?? shortHash(row.value, 10, 6)}</span>
            <Icon name="content_copy" size="sm" className="shrink-0 text-muted-foreground" />
          </button>
          {row.href && (
            <a
              href={row.href}
              target="_blank"
              rel="noreferrer"
              className="-ml-1.5 shrink-0 text-secondary hover:text-foreground"
              aria-label="Open in explorer"
              title="Open in explorer"
            >
              <Icon name="open_in_new" size="sm" />
            </a>
          )}
        </div>
      ))}
    </div>
  );
}

/** The one loud moment: what arrived, with the brand gradient. */
export function SuccessCard({
  eyebrow,
  amount,
  unit,
  detail,
  chips,
  pending = false,
  asset,
  fromAsset,
}: {
  eyebrow: string;
  /** What arrived, beside the amount. */
  asset?: AssetMark;
  /** What paid for it, beside the detail line. */
  fromAsset?: AssetMark;
  /** The outcome is settled but still confirming: a calmer mark than the check. */
  pending?: boolean;
  amount: string;
  unit: string;
  detail: string;
  chips?: ReactNode;
}) {
  return (
    <div
      className="relative overflow-hidden rounded-2xl bg-card/70 px-4 py-5 text-center"
      data-testid="swap-success-card"
    >
      <div className="bg-brand-gradient absolute inset-0 opacity-15" aria-hidden />
      <div className="relative flex flex-col items-center gap-1">
        {pending ? (
          <span className="swap-pop swap-breathe mb-2 grid size-12 place-items-center rounded-full bg-primary/15 text-primary ring-2 ring-primary/40">
            <Icon name="arrow_downward" className="text-icon-xl" />
          </span>
        ) : (
          <span className="swap-pop mb-2 grid size-12 place-items-center rounded-full bg-primary text-primary-foreground shadow-glow-primary">
            <Icon name="check" className="text-icon-xl" />
          </span>
        )}
        <span className="text-xxs font-bold uppercase tracking-wider text-muted-foreground">
          {eyebrow}
        </span>
        <span className="flex max-w-full flex-wrap items-center justify-center gap-2 text-3xl font-extrabold tabular-nums tracking-tight">
          {asset && (
            <SwapAssetIcon
              ticker={asset.ticker}
              network={asset.network}
              assetId={asset.assetId}
              assetNetwork={asset.assetNetwork}
              size={30}
            />
          )}
          <span className="text-gradient-brand min-w-0 break-all">{amount}</span>
          <span className="ml-1.5 text-base font-bold text-muted-foreground">{unit}</span>
        </span>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {fromAsset && (
            <SwapAssetIcon
              ticker={fromAsset.ticker}
              network={fromAsset.network}
              assetId={fromAsset.assetId}
              assetNetwork={fromAsset.assetNetwork}
              size={16}
            />
          )}
          {detail}
        </span>
        {chips && <div className="mt-2 flex flex-wrap justify-center gap-1.5">{chips}</div>}
      </div>
    </div>
  );
}

export function Chip({
  children,
  tone = "muted",
}: {
  children: ReactNode;
  tone?: "muted" | "primary";
}) {
  return (
    <span
      className={cn(
        "rounded-full px-2.5 py-1 text-xxs font-bold",
        tone === "primary" ? "bg-primary/15 text-primary" : "bg-white/[0.06] text-white/70",
      )}
    >
      {children}
    </span>
  );
}
