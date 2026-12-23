/**
 * Shared Orchestra order tracking UI.
 *
 * Renders the status header, the vertical status pipeline, an order-details
 * card, a "taking longer than usual" escape hatch, and a Done button for
 * terminal states. Used by BOTH the deposit Bridge (external → Spark) and the
 * cross-chain Withdraw (Spark → external) — only the route labels and the
 * completion copy differ between them, so those are passed in as props.
 */
import { useCallback } from "react";
import { FlowVisual } from "@/components/shared/FlowVisual";
import { Spinner } from "@/components/shared/spinner";
import { cn, Icon, useToast } from "kaleido-ui";
import { useCopy } from "@/hooks/use-copy";
import type { OrchestraOrder } from "@/protocols/spark/orchestra-client";
import { STATUS_LABELS, STATUS_PIPELINE, TERMINAL_STATUSES } from "@/lib/bridge/orchestra-ui";

/** One side of the displayed route (source or destination). */
export interface TrackerRouteSide {
  /** Asset artwork URL (may be undefined → no image rendered). */
  assetIconUrl?: string;
  /** Optional chain/network artwork rendered next to the asset. */
  chainIconUrl?: string;
  ticker: string;
}

export interface OrchestraOrderTrackerProps {
  order: OrchestraOrder;
  from: TrackerRouteSide;
  to: TrackerRouteSide;
  /** Big header text shown on the `completed` state. */
  completionTitle: string;
  /** Sub-text shown on the `completed` state. */
  completionSubtitle: string;
  /** Formatted delivered amount for the "Received" row (omit to hide it). */
  receivedText?: string;
  /** True once polling has run long enough to surface the "stuck?" hint. */
  stuck: boolean;
  /**
   * Message from a repeatedly failing status poll. Non-null means the status
   * shown above is stale — the order may well have completed. Rendering it is
   * what keeps a broken poll from looking like an in-progress order forever.
   */
  pollError?: string | null;
  onRefreshBalance: () => void;
  onDone: () => void;
}

export function OrchestraOrderTracker({
  order,
  from,
  to,
  completionTitle,
  completionSubtitle,
  receivedText,
  stuck,
  pollError,
  onRefreshBalance,
  onDone,
}: OrchestraOrderTrackerProps) {
  const isTerminal = TERMINAL_STATUSES.has(order.status);
  const { toast } = useToast();
  const { copied, copy } = useCopy();

  // The order id is the only handle a user has for a support request, so it
  // must be copyable in full — the row displays a truncated form.
  const copyOrderId = useCallback(async () => {
    if (!order.id) return;
    if (await copy(order.id)) {
      toast({ title: "Copied", description: "Order ID copied to clipboard" });
    } else {
      toast({ title: "Copy failed", description: "Could not copy the order ID" });
    }
  }, [order.id, copy, toast]);

  return (
    <div className="space-y-5">
      {/* Status header */}
      <div className="text-center py-4">
        {order.status === "completed" ? (
          <div className="space-y-2">
            <FlowVisual
              kind="bridge"
              state="done"
              fromNetwork={from.ticker}
              toNetwork={to.ticker}
              fromIconUrl={from.chainIconUrl ?? from.assetIconUrl}
              toIconUrl={to.chainIconUrl ?? to.assetIconUrl}
              size={108}
            />
            <p className="text-lg font-semibold text-white">{completionTitle}</p>
            <p className="text-sm text-muted-foreground">{completionSubtitle}</p>
          </div>
        ) : isTerminal ? (
          <div className="space-y-2">
            <Icon name="error" className="text-4xl text-danger" />
            <p className="text-lg font-semibold text-white">Order {order.status}</p>
            <p className="text-sm text-muted-foreground">
              The cross-chain swap could not be completed
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            <FlowVisual
              kind="bridge"
              state="active"
              fromNetwork={from.ticker}
              toNetwork={to.ticker}
              fromIconUrl={from.chainIconUrl ?? from.assetIconUrl}
              toIconUrl={to.chainIconUrl ?? to.assetIconUrl}
              size={108}
            />
            <p className="text-lg font-semibold text-white">
              {STATUS_LABELS[order.status] ?? order.status}
            </p>
            <p className="text-sm text-muted-foreground">Your funds are being processed</p>
          </div>
        )}
      </div>

      {/* Progress pipeline */}
      <div className="bg-card/70 rounded-xl p-4">
        <div>
          {STATUS_PIPELINE.map((stage, i) => {
            const currentIdx = STATUS_PIPELINE.indexOf(order.status);
            const isActive = STATUS_PIPELINE.indexOf(stage) === currentIdx;
            const isDone =
              STATUS_PIPELINE.indexOf(stage) < currentIdx || order.status === "completed";
            const isLast = i === STATUS_PIPELINE.length - 1;

            return (
              <div key={stage} className="flex gap-3">
                {/* Indicator + vertical connector rail */}
                <div className="flex flex-col items-center">
                  <div
                    className={cn(
                      "size-6 rounded-full flex items-center justify-center shrink-0",
                      isDone ? "bg-primary/20" : isActive ? "bg-warning/20" : "bg-white/5",
                    )}
                  >
                    {isDone ? (
                      <Icon name="check" className="text-sm text-primary" />
                    ) : isActive ? (
                      <Spinner size="xs" tone="current" className="text-warning" />
                    ) : (
                      <span className="size-2 rounded-full bg-white/20" />
                    )}
                  </div>
                  {!isLast && (
                    <div
                      className={cn("w-px flex-1 my-1", isDone ? "bg-primary/30" : "bg-white/8")}
                    />
                  )}
                </div>
                {/* Label */}
                <span
                  className={cn(
                    "text-sm pt-0.5",
                    isLast ? "pb-0" : "pb-4",
                    isDone
                      ? "text-primary font-medium"
                      : isActive
                        ? "text-warning font-medium"
                        : "text-white/30",
                  )}
                >
                  {STATUS_LABELS[stage]}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Order details */}
      <div className="bg-card/70 rounded-xl p-4 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">Route</span>
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {from.assetIconUrl && (
              <img src={from.assetIconUrl} alt="" className="size-3.5 rounded-full" />
            )}
            {from.ticker}
            {from.chainIconUrl && (
              <img src={from.chainIconUrl} alt="" className="size-3.5 rounded-full" />
            )}
            <Icon name="arrow_forward" className="text-white/30" style={{ fontSize: "12px" }} />
            {to.assetIconUrl && (
              <img src={to.assetIconUrl} alt="" className="size-3.5 rounded-full" />
            )}
            {to.ticker}
            {to.chainIconUrl && (
              <img src={to.chainIconUrl} alt="" className="size-3.5 rounded-full" />
            )}
          </span>
        </div>
        {order.id && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">Order ID</span>
            <button
              onClick={() => void copyOrderId()}
              title={order.id}
              aria-label="Copy order ID"
              className="flex min-w-0 items-center gap-1.5 text-xs text-white/60 font-mono hover:text-white transition-colors"
            >
              <span className="truncate">{order.id.slice(0, 12)}…</span>
              <Icon
                name={copied ? "check" : "content_copy"}
                className={cn("text-sm shrink-0", copied && "text-primary")}
              />
            </button>
          </div>
        )}
        {receivedText && (
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">Received</span>
            <span className="flex items-center gap-1.5 text-xs text-primary font-medium">
              {to.assetIconUrl && (
                <img src={to.assetIconUrl} alt="" className="size-3.5 rounded-full" />
              )}
              {receivedText}
            </span>
          </div>
        )}
      </div>

      {/* Stuck-on-non-terminal escape hatch.
          The Orchestra `/status` endpoint can lag behind the actual on-chain
          delivery. After ~90 s of polling without a terminal transition we
          surface a hint + a manual close so the user isn't trapped. */}
      {(stuck || !!pollError) && !isTerminal && (
        <div className="rounded-xl bg-warning/10 p-3 space-y-2.5">
          <p className="text-xs text-warning leading-snug">
            {pollError
              ? `Can't read this order's status right now (${pollError}) — the status above may ` +
                "be out of date and the transfer may already have completed. Refresh the " +
                "dashboard balance to check, or close this screen; the order keeps processing."
              : "Taking longer than usual. The bridge orchestrator can lag behind the on-chain " +
                "delivery. Refresh the dashboard balance to confirm, or close this screen."}
          </p>
          <div className="flex gap-2">
            <button
              onClick={onRefreshBalance}
              className="flex-1 py-2 rounded-lg text-xs font-semibold bg-warning/15 text-warning hover:bg-warning/25 transition-colors"
            >
              Refresh balance
            </button>
            <button
              onClick={onDone}
              className="flex-1 py-2 rounded-lg text-xs font-semibold bg-white/8 text-white/80 hover:bg-white/15 transition-colors"
            >
              Close anyway
            </button>
          </div>
        </div>
      )}

      {/* Done button (terminal states only) */}
      {isTerminal && (
        <button
          onClick={onDone}
          className="w-full py-3.5 rounded-xl font-semibold text-sm bg-primary text-background hover:bg-primary/90 active:scale-[0.98] transition-all"
        >
          Done
        </button>
      )}
    </div>
  );
}
