import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type { BitcoinUnit } from "@/lib/assets/bitcoin-units";
import { useToast } from "kaleido-ui";
import { invalidate as invalidateQueryCache } from "@/lib/runtime/query-cache";
import { resetAssetsCacheLatch } from "@/store/slices/assets.slice";
import { sparkRoute, SPARK_SWAP_ASSETS, type SparkSwapState } from "@/lib/swap/orchestra-spark";
import { log } from "@/lib/log";

import {
  isQuoteValid,
  type SwapStep,
  formatQuoteToAmount,
  formatSettledOutputAmount,
  isFlashnetQuote,
  validateSwapStringDetailed,
  type SwapProgress,
  getSwapAmountUnit,
  type SwapQuoteView,
  type SwapResultSummary,
} from "@/components/swap/swap-model";

interface UseSwapExecutionArgs {
  bitcoinUnit: BitcoinUnit;
  nodePubkey: string;
  onNodePubkeyChange: (pubkey: string) => void;
}

interface ExecuteSwapArgs {
  quote: SwapQuoteView | null;
  fromInput: string;
  fromTicker: string;
  toTicker: string;
}

interface UseSwapExecutionResult {
  swapProgress: SwapProgress;
  errorDetail: string | null;
  swapResult: SwapResultSummary | null;
  executeSwap: (args: ExecuteSwapArgs) => Promise<SwapStep>;
  sparkSwap: SparkSwapState | null;
  applySparkStatus: (state: SparkSwapState) => SwapStep;
  resetExecution: () => void;
}

export function useSwapExecution(args: UseSwapExecutionArgs): UseSwapExecutionResult {
  const { bitcoinUnit, nodePubkey, onNodePubkeyChange } = args;
  const { toast } = useToast();
  const { t } = useTranslation();

  const [swapProgress, setSwapProgress] = useState<SwapProgress>("idle");
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [swapResult, setSwapResult] = useState<SwapResultSummary | null>(null);

  const [sparkSwap, setSparkSwap] = useState<SparkSwapState | null>(null);
  const swapExecutingRef = useRef(false);

  const resetExecution = useCallback(() => {
    setSwapProgress("idle");
    setErrorDetail(null);
    setSwapResult(null);
    setSparkSwap(null);
  }, []);

  const applySparkStatus = useCallback(
    (state: SparkSwapState): SwapStep => {
      setSparkSwap(state);
      setSwapProgress("flashnet-settling");
      if (state.status === "completed" && state.amountOut) {
        const fromTicker = state.sourceAsset;
        const toTicker = sparkRoute(fromTicker).destinationAsset;
        const format = (ticker: typeof fromTicker, amount: string) =>
          formatSettledOutputAmount(
            amount,
            { ticker, precision: SPARK_SWAP_ASSETS[ticker].decimals },
            bitcoinUnit,
          );
        const fromAmount = format(fromTicker, String(state.amountIn));
        const toAmount = format(toTicker, state.amountOut);
        const fromUnit = getSwapAmountUnit(fromTicker, bitcoinUnit);
        const toUnit = getSwapAmountUnit(toTicker, bitcoinUnit);
        setSwapResult({
          fromAmount,
          fromTicker,
          fromUnit,
          toAmount,
          toTicker,
          toUnit,
          paymentHash: state.orderId ?? state.quoteId,
        });
        toast({
          title: "Swap completed!",
          description: t("toasts.swapSummary", {
            fromAmount,
            fromTicker: fromUnit,
            toAmount,
            toTicker: toUnit,
          }),
        });
        return "success";
      }
      if (["failed", "refunded", "expired"].includes(state.status)) {
        setErrorDetail(`Orchestra swap ${state.status} (${state.orderId ?? state.quoteId})`);
        return "failed";
      }
      return "processing";
    },
    [bitcoinUnit, t, toast],
  );

  const executeSwap = useCallback(
    async ({ quote, fromInput, fromTicker, toTicker }: ExecuteSwapArgs): Promise<SwapStep> => {
      const fromUnit = getSwapAmountUnit(fromTicker, bitcoinUnit);
      const toUnit = getSwapAmountUnit(toTicker, bitcoinUnit);
      if (swapExecutingRef.current) return "processing";
      swapExecutingRef.current = true;

      if (!quote) {
        swapExecutingRef.current = false;
        toast({
          title: "No quote available",
          description: "Please go back and get a new quote",
          variant: "destructive",
        });
        return "failed";
      }

      setSwapProgress("idle");
      setErrorDetail(null);

      const fromAmountApi = quote.from_asset.amount;
      const toAmountApi = quote.to_asset.amount;
      const fromAssetId = quote.from_asset.asset_id;
      const toAssetId = quote.to_asset.asset_id;

      try {
        if (isFlashnetQuote(quote)) {
          const quoteId = quote.protocolData?.orchestraQuoteId;
          if (!quoteId || !isQuoteValid(quote)) throw new Error("Review a fresh Orchestra quote");
          setSwapProgress("flashnet-settling");
          const state = await backgroundApi.orchestraSparkFund(quoteId);
          return applySparkStatus(state);
        }

        setSwapProgress("init");
        const initResult = await backgroundApi.initSwap({
          rfq_id: quote.rfq_id,
          from_asset: fromAssetId,
          to_asset: toAssetId,
          from_amount: fromAmountApi,
          to_amount: toAmountApi,
        });

        const { swapstring, payment_hash: paymentHash } = initResult;
        if (!swapstring || !paymentHash) {
          throw new Error("initSwap returned empty swapstring or payment_hash");
        }

        const validation = validateSwapStringDetailed(
          swapstring,
          fromAmountApi,
          fromAssetId,
          toAmountApi,
          toAssetId,
          paymentHash,
        );
        if (!validation.ok) {
          // Log the full context (logger redactor will strip sensitive bits)
          // so the diagnostics ring buffer captures the mismatch the next
          // time this trips. Without this you only see a generic toast and
          // cannot tell whether the asset id, amount, or hash was off.
          log.error(
            "[Swap] swapstring validation failed",
            validation.reason,
            "swapstring=",
            swapstring,
            "expected_from=",
            { amount: fromAmountApi, asset: fromAssetId },
            "expected_to=",
            { amount: toAmountApi, asset: toAssetId },
            "expected_payment_hash=",
            paymentHash,
          );
          throw new Error(`Swapstring validation failed: ${validation.reason}`);
        }

        setSwapProgress("taker");
        await backgroundApi.takerWhitelist(swapstring);

        setSwapProgress("execute");
        let activeNodePubkey = nodePubkey;
        if (!activeNodePubkey) {
          const pubkeyResponse = await backgroundApi.getNodePubkey();
          activeNodePubkey = pubkeyResponse?.pubkey ?? "";
          if (activeNodePubkey) {
            onNodePubkeyChange(activeNodePubkey);
          }
        }

        if (!activeNodePubkey) {
          throw new Error("Could not retrieve node public key");
        }

        await backgroundApi.confirmSwap({
          swapstring,
          taker_pubkey: activeNodePubkey,
          payment_hash: paymentHash,
        });

        const toDisplay = formatQuoteToAmount(quote, bitcoinUnit);
        setSwapProgress("done");
        setSwapResult({
          fromAmount: fromInput,
          fromTicker,
          fromUnit,
          toAmount: toDisplay,
          toTicker,
          toUnit,
          paymentHash,
        });
        toast({
          title: "Swap completed!",
          description: t("toasts.swapSummary", {
            fromAmount: fromInput,
            fromTicker: fromUnit,
            toAmount: toDisplay,
            toTicker: toUnit,
          }),
        });
        // Force-invalidate balances + asset inventory so the dashboard
        // reconciles to the post-swap totals on next paint.
        invalidateQueryCache("balance:");
        invalidateQueryCache("node-info:");
        invalidateQueryCache("assets:");
        resetAssetsCacheLatch();
        return "success";
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : "Unknown error";
        // The maker rejects with "Insufficient liquidity for rgb:<asset>"
        // when its node has no channel for the asset. We already filter
        // these pairs out via filterPairsByChannelLiquidity, but if the
        // user manages to hit one (e.g. channel just closed mid-session),
        // surface a human-readable message instead of dumping the raw
        // backend string into the UI.
        const friendly = /insufficient liquidity/i.test(message)
          ? "This pair isn't available right now — the swap provider has no channel for it. Try a different asset or a smaller amount."
          : message;
        setErrorDetail(friendly);
        toast({
          title: "Swap failed",
          description: friendly,
          variant: "destructive",
        });
        return "failed";
      } finally {
        swapExecutingRef.current = false;
      }
    },
    [applySparkStatus, bitcoinUnit, nodePubkey, onNodePubkeyChange, toast, t],
  );

  return {
    swapProgress,
    sparkSwap,
    applySparkStatus,
    errorDetail,
    swapResult,
    executeSwap,
    resetExecution,
  };
}
