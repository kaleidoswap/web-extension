import { useTranslation } from "react-i18next";
import { Button, Icon } from "kaleido-ui";
import { getSwapExecutionFailureLabel, type SwapProgress } from "./swap-model";

interface SwapFailedProps {
  errorDetail: string | null;
  swapProgress: SwapProgress;
  refunded?: boolean;
  onRetry: () => void;
  onDone: () => void;
}

/** Unified swap "failed" / "refunded" screen — reassuring copy, collapsible diagnostics, kaleido-ui CTAs. */
export function SwapFailed({
  errorDetail,
  swapProgress,
  refunded,
  onRetry,
  onDone,
}: SwapFailedProps) {
  const { t } = useTranslation();
  return (
    <div className="animate-in zoom-in-95 flex flex-col space-y-4 py-4 duration-300">
      <div className="space-y-3 rounded-3xl border border-danger/25 bg-gradient-to-b from-danger/[0.10] to-card/90 p-5 text-center">
        <div className="mx-auto flex size-16 items-center justify-center rounded-full bg-danger/[0.14]">
          <Icon name="error" className="text-4xl text-danger" />
        </div>
        <div className="space-y-1.5">
          <h2 className="text-xl font-bold text-foreground">
            {refunded ? "Swap Refunded" : "Swap Failed"}
          </h2>
          <p className="mx-auto max-w-xs text-xs leading-relaxed text-muted-foreground">
            {refunded
              ? "Orchestra returned your funds to your Spark wallet."
              : "The swap did not complete. Check Activity before trying again."}
          </p>
        </div>
      </div>

      {(errorDetail || swapProgress !== "idle") && (
        <details className="rounded-2xl border border-white/[0.08] bg-card/75 px-3.5 py-2.5 text-xs text-muted-foreground">
          <summary className="cursor-pointer select-none font-semibold text-foreground/80">
            {t("makerSwap.technicalDetails")}
          </summary>
          <div className="mt-2 space-y-1 border-t border-white/[0.06] pt-2 font-mono text-xxs">
            {!refunded && swapProgress !== "idle" && (
              <p>Failed at: {getSwapExecutionFailureLabel(swapProgress)}</p>
            )}
            {errorDetail && <p className="break-words text-danger">{errorDetail}</p>}
          </div>
        </details>
      )}

      <div className="w-full space-y-2.5 pt-2">
        <Button variant="cta" size="cta" className="w-full" onClick={onRetry}>
          Try Again
        </Button>
        <Button variant="surface" size="cta" className="w-full" onClick={onDone}>
          Back to Wallet
        </Button>
      </div>
    </div>
  );
}
