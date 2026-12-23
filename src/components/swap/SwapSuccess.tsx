import { Button, Icon } from "kaleido-ui";
import { FlowVisual } from "@/components/shared/FlowVisual";
import { SwapAssetIcon } from "./SwapAssetIcon";
import { swapAssetLogo } from "./swap-asset-logo";
import type { SwapResultSummary } from "./swap-model";
import type { SwapSelectorNetwork } from "./swap-selector-options";

interface SwapSuccessProps {
  swapResult: SwapResultSummary | null;
  fromNetwork: SwapSelectorNetwork | null;
  toNetwork: SwapSelectorNetwork | null;
  fromAssetNetwork?: string;
  toAssetNetwork?: string;
  fromAssetId?: string | null;
  toAssetId?: string | null;
  onRetry: () => void;
  onDone: () => void;
}

/** Unified swap "success" screen — celebratory mint hero card + clean actions. */
export function SwapSuccess({
  swapResult,
  fromNetwork,
  toNetwork,
  fromAssetNetwork,
  toAssetNetwork,
  fromAssetId,
  toAssetId,
  onRetry,
  onDone,
}: SwapSuccessProps) {
  return (
    <div
      className="animate-in zoom-in-95 flex h-full flex-col justify-between py-4 duration-300"
      data-testid="swap-success"
      data-payment-hash={swapResult?.paymentHash ?? ""}
      data-from-ticker={swapResult?.fromTicker ?? ""}
      data-to-ticker={swapResult?.toTicker ?? ""}
      data-from-amount={swapResult?.fromAmount ?? ""}
      data-to-amount={swapResult?.toAmount ?? ""}
    >
      <div className="space-y-4">
        <div className="space-y-3 rounded-3xl border border-primary/25 bg-gradient-to-b from-primary/[0.10] to-card/90 p-5 text-center">
          <FlowVisual
            kind="swap"
            state="done"
            fromNetwork={fromNetwork ?? swapResult?.fromTicker ?? "btc"}
            toNetwork={toNetwork ?? swapResult?.toTicker ?? "rgb"}
            fromIconUrl={
              swapResult
                ? swapAssetLogo(swapResult.fromTicker, fromNetwork, fromAssetNetwork, fromAssetId)
                : undefined
            }
            toIconUrl={
              swapResult
                ? swapAssetLogo(swapResult.toTicker, toNetwork, toAssetNetwork, toAssetId)
                : undefined
            }
            size={104}
          />

          <div className="space-y-1">
            <h2 className="text-xl font-bold text-foreground">Swap Complete!</h2>
            <p className="text-xs text-muted-foreground">Your assets have been swapped.</p>
          </div>

          {swapResult && (
            <div className="space-y-2.5 rounded-2xl bg-background/50 p-3.5">
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                <div className="flex items-center gap-2">
                  <SwapAssetIcon
                    ticker={swapResult.fromTicker}
                    network={fromNetwork}
                    assetNetwork={fromAssetNetwork}
                    assetId={fromAssetId}
                    size={40}
                  />
                  <span
                    className="text-sm font-bold tabular-nums text-foreground"
                    data-testid="swap-success-from-amount"
                  >
                    {swapResult.fromAmount} {swapResult.fromUnit}
                  </span>
                </div>
                <Icon name="arrow_forward" className="text-base text-muted-foreground" />
                <div className="flex items-center gap-2">
                  <SwapAssetIcon
                    ticker={swapResult.toTicker}
                    network={toNetwork}
                    assetNetwork={toAssetNetwork}
                    assetId={toAssetId}
                    size={40}
                  />
                  <span
                    className="text-sm font-bold tabular-nums text-primary"
                    data-testid="swap-success-to-amount"
                  >
                    {swapResult.toAmount} {swapResult.toUnit}
                  </span>
                </div>
              </div>
              {swapResult.paymentHash && (
                <p
                  className="truncate text-center font-mono text-xxs text-muted-foreground"
                  title={swapResult.paymentHash}
                >
                  {swapResult.paymentHash.slice(0, 20)}…
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="w-full space-y-2.5 pt-4">
        <Button variant="h1" size="lg" onClick={onRetry}>
          <Icon name="swap_horiz" className="text-icon-lg" />
          Swap Again
        </Button>
        <Button variant="h2" size="lg" onClick={onDone}>
          <Icon name="account_balance_wallet" className="text-icon-lg" />
          Back to Wallet
        </Button>
      </div>
    </div>
  );
}
