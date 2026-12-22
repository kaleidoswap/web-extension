import { cn } from "kaleido-ui";
import { RouteRail } from "./progress/ProgressParts";
import type { LegState, RouteNode } from "./progress/progress-model";
import { getSwapProgressLabel, type SwapProgress as SwapProgressState } from "./swap-model";
import type { SwapSelectorNetwork } from "./swap-selector-options";

interface SwapProgressProps {
  swapProgress: SwapProgressState;
  fromTicker: string;
  /** Label printed after fromInput ("sats" for a BTC leg in sats). */
  fromUnit: string;
  toTicker: string;
  fromNetwork: SwapSelectorNetwork | null;
  toNetwork: SwapSelectorNetwork | null;
  fromAssetNetwork?: string;
  toAssetNetwork?: string;
  fromAssetId?: string | null;
  toAssetId?: string | null;
  fromInput: string;
  trackingDelayed?: boolean;
  orderId?: string;
}

const MAKER_STEPS = [
  { id: "init", label: "Requesting", detail: "Locking quote with maker" },
  { id: "taker", label: "Atomic Swap", detail: "Exchanging atomic HTLC proof" },
  { id: "execute", label: "Completing", detail: "Settling channel balance" },
] as const;

/**
 * Unified swap "processing" screen using the same RouteRail visual language as
 * MakerSwapProgress. Maker/RFQ swaps show the 3-step live timeline; Spark /
 * Orchestra swaps show their settling state + order reference.
 */
export function SwapProgress({
  swapProgress,
  fromTicker,
  fromUnit,
  toTicker,
  fromNetwork,
  toNetwork,
  fromAssetNetwork,
  toAssetNetwork,
  fromAssetId,
  toAssetId,
  fromInput,
  trackingDelayed,
  orderId,
}: SwapProgressProps) {
  const isFlashnet = swapProgress === "flashnet-settling";
  const isDone = swapProgress === "done";
  const railLeg: LegState = isDone ? "done" : "live";

  const nodes: RouteNode[] = [
    {
      ticker: fromTicker,
      network: fromNetwork,
      assetNetwork: fromAssetNetwork,
      assetId: fromAssetId,
      label: fromTicker,
    },
    {
      ticker: toTicker,
      network: toNetwork,
      assetNetwork: toAssetNetwork,
      assetId: toAssetId,
      label: toTicker,
    },
  ];

  return (
    <div
      data-swap-progress={swapProgress}
      className="animate-in fade-in space-y-4 py-2 duration-300"
    >
      <RouteRail nodes={nodes} legs={[railLeg]} />

      <div className="space-y-1 text-center">
        <h2 className="text-base font-bold text-foreground">Swapping…</h2>
        <p className="text-xs font-medium text-primary">{getSwapProgressLabel(swapProgress)}</p>
        <p
          className="text-sm font-semibold tabular-nums text-foreground/85"
          data-testid="swap-progress-from-amount"
        >
          {fromInput} {fromUnit}
        </p>
        <p className="pt-1 text-xs text-muted-foreground">
          {trackingDelayed
            ? "Waiting for Orchestra confirmation. Do not send again."
            : isFlashnet && orderId
              ? "Reopen Swap any time to check progress."
              : "Keep this window open until the swap completes."}
        </p>
        {orderId && (
          <p className="break-all pt-1 font-mono text-xxs text-muted-foreground">{orderId}</p>
        )}
      </div>

      {!isFlashnet && (
        <div className="rounded-2xl border border-white/[0.08] bg-card/75 p-3.5">
          <ol className="space-y-3">
            {MAKER_STEPS.map((progressStep, index) => {
              const stepActive = swapProgress === progressStep.id;
              const stepDone =
                (progressStep.id === "init" &&
                  ["taker", "execute", "done"].includes(swapProgress)) ||
                (progressStep.id === "taker" && ["execute", "done"].includes(swapProgress)) ||
                (progressStep.id === "execute" && swapProgress === "done");

              return (
                <li key={progressStep.id} className="flex items-start gap-3">
                  <div className="flex flex-col items-center">
                    <span
                      className={cn(
                        "flex size-5 shrink-0 items-center justify-center rounded-full text-xxs font-bold transition-colors",
                        stepDone
                          ? "bg-primary text-primary-foreground"
                          : stepActive
                            ? "animate-pulse border border-primary bg-primary/15 text-primary"
                            : "bg-white/[0.06] text-muted-foreground",
                      )}
                    >
                      {stepDone ? "✓" : index + 1}
                    </span>
                    {index < MAKER_STEPS.length - 1 && (
                      <span
                        className={cn(
                          "mt-1 h-4 w-0.5 rounded-full transition-colors",
                          stepDone ? "bg-primary/60" : "bg-white/[0.08]",
                        )}
                        aria-hidden
                      />
                    )}
                  </div>
                  <div className="-mt-0.5 min-w-0 flex-1">
                    <p
                      className={cn(
                        "text-xs font-semibold leading-tight",
                        stepActive
                          ? "text-primary"
                          : stepDone
                            ? "text-foreground"
                            : "text-muted-foreground",
                      )}
                    >
                      {progressStep.label}
                    </p>
                    <p className="mt-0.5 text-xxs text-muted-foreground">{progressStep.detail}</p>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </div>
  );
}
