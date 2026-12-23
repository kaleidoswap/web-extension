import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";

import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type { BitcoinUnit } from "@/lib/assets/bitcoin-units";
import { sparkPrice, sparkRoute, sparkUnits } from "@/lib/swap/orchestra-spark";
import {
  buildOrchestraQuote,
  findPair,
  formatAmountForWarning,
  formatPairAmountWarning,
  getAssetId,
  getDisplayUnitForAsset,
  getPairAsset,
  getQuoteLayers,
  getSwapQuoteRequestKey,
  isBtcTicker,
  isFlashnetPair,
  isFlashnetQuote,
  isQuoteValid,
  isSameSwapQuoteRequest,
  parseInputToApiAmount,
  QUOTE_DEBOUNCE_MS,
  QUOTE_REFRESH_MS,
  refusesQuoteAboveBalance,
  type SwapPair,
  type SwapQuoteRequestKey,
  type SwapQuoteView,
  type SwapStep,
} from "@/components/swap/swap-model";

interface UseSwapQuoteArgs {
  step: SwapStep;
  visiblePairs: SwapPair[];
  fromTicker: string;
  toTicker: string;
  fromInput: string;
  bitcoinUnit: BitcoinUnit;
  rlnConnected: boolean;
  sparkConnected: boolean;
  maxOutboundHtlcMsat: number;
  /**
   * Spendable balance of the from-asset, in the same API unit as the quote
   * input (msat for KaleidoSwap, sat for Flashnet; raw base units for tokens).
   * On the input step a quote above it is still fetched as an indicative price
   * (the caller keeps the submit disabled); past the input step it is refused
   * so review/execute never holds a quote the wallet can't fund. `Infinity`
   * disables the gate — used where a separate limit already governs (BTC over
   * RLN, where the channel HTLC ceiling is the real constraint, not the wallet
   * balance).
   */
  maxSpendableApiAmount: number;
}

interface UseSwapQuoteResult {
  quote: SwapQuoteView | null;
  quoteRef: MutableRefObject<SwapQuoteView | null>;
  isLoadingQuote: boolean;
  quoteError: string | null;
  quoteSecsLeft: number | null;
  requestQuote: (forReview?: boolean) => Promise<boolean>;
  resetQuote: () => void;
  /** Whether the held quote was requested for the form's current assets and amount. */
  isQuoteForCurrentInputs: () => boolean;
}

export function useSwapQuote(args: UseSwapQuoteArgs): UseSwapQuoteResult {
  const {
    step,
    visiblePairs,
    fromTicker,
    toTicker,
    fromInput,
    bitcoinUnit,
    rlnConnected,
    sparkConnected,
    maxOutboundHtlcMsat,
    maxSpendableApiAmount,
  } = args;

  const [quote, setQuote] = useState<SwapQuoteView | null>(null);
  const [isLoadingQuote, setIsLoadingQuote] = useState(false);
  const [isQuoteQueued, setIsQuoteQueued] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [quoteSecsLeft, setQuoteSecsLeft] = useState<number | null>(null);

  const quoteRef = useRef<SwapQuoteView | null>(null);
  const mountedRef = useRef(true);
  const quoteTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Only the latest request may write the quote; resetQuote also bumps it.
  const quoteTicketRef = useRef(0);
  const quoteKeyRef = useRef<SwapQuoteRequestKey | null>(null);
  const lastInputsKeyRef = useRef<string | null>(null);

  const clearQuoteTimer = useCallback(() => {
    if (quoteTimerRef.current) {
      clearInterval(quoteTimerRef.current);
      quoteTimerRef.current = null;
    }
  }, []);

  const resetQuote = useCallback(() => {
    quoteTicketRef.current++;
    setQuote(null);
    quoteRef.current = null;
    quoteKeyRef.current = null;
    setQuoteError(null);
    setQuoteSecsLeft(null);
    setIsLoadingQuote(false);
  }, []);

  useEffect(() => {
    quoteRef.current = quote;
  }, [quote]);

  useEffect(() => {
    if (!quote || (step !== "input" && step !== "review")) {
      setQuoteSecsLeft(null);
      return;
    }

    const tick = () => {
      const secondsLeft = Math.max(0, Math.ceil((quote.expires_at * 1000 - Date.now()) / 1000));
      setQuoteSecsLeft(secondsLeft);
    };

    tick();
    const intervalId = setInterval(tick, 1000);
    return () => clearInterval(intervalId);
  }, [quote, step]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearQuoteTimer();
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [clearQuoteTimer]);

  const requestQuote = useCallback(
    async (forReview = step === "review"): Promise<boolean> => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      clearQuoteTimer();
      const hasAmount = fromInput.length > 0 && parseFloat(fromInput.replace(/,/g, "")) > 0;
      if (
        (!rlnConnected && !sparkConnected) ||
        !fromTicker ||
        !toTicker ||
        fromTicker === toTicker ||
        !hasAmount
      ) {
        return false;
      }

      const pair = findPair(visiblePairs, fromTicker, toTicker);
      if (!pair) {
        resetQuote();
        setQuoteError("Selected pair is not available");
        return false;
      }

      const fromAsset = getPairAsset(pair, fromTicker);
      const toAsset = getPairAsset(pair, toTicker);
      if (!fromAsset || !toAsset) {
        resetQuote();
        setQuoteError("Asset not found in trading pairs");
        return false;
      }

      const flashnetPair = isFlashnetPair(pair);
      const fromAssetId = getAssetId(fromAsset);
      const toAssetId = getAssetId(toAsset);
      const fromAmountApi = parseInputToApiAmount(
        fromInput,
        fromAsset,
        bitcoinUnit,
        flashnetPair ? "sat" : "msat",
      );
      if (fromAmountApi <= 0) {
        resetQuote();
        return false;
      }

      // Insufficient balance. On the input step the quote is still fetched so a
      // user without funds sees an indicative price; the input step keeps its
      // submit disabled and `handleReview` refuses the amount, so it never
      // reaches review. Past the input step (review), never hold a quote for
      // more than the wallet can spend. `Infinity` skips the gate.
      if (
        refusesQuoteAboveBalance(forReview ? "review" : step, fromAmountApi, maxSpendableApiAmount)
      ) {
        resetQuote();
        return false;
      }

      if (
        !flashnetPair &&
        isBtcTicker(fromAsset.ticker) &&
        maxOutboundHtlcMsat > 0 &&
        fromAmountApi > maxOutboundHtlcMsat
      ) {
        resetQuote();
        return false;
      }

      const ticket = ++quoteTicketRef.current;
      const isCurrent = () => mountedRef.current && ticket === quoteTicketRef.current;
      const requestKey: SwapQuoteRequestKey = { fromAssetId, toAssetId, fromAmountApi };

      setIsLoadingQuote(true);
      setQuoteError(null);

      try {
        let nextQuote: SwapQuoteView;
        if (flashnetPair) {
          const route = pair.sparkRoutes?.find(
            (r) => r.sourceAsset === fromTicker && r.destinationAsset === toTicker,
          );
          if (!sparkConnected || !route || (fromTicker !== "BTC" && fromTicker !== "USDB"))
            throw new Error("This Spark swap direction is unavailable");
          if (!Number.isSafeInteger(fromAmountApi)) throw new Error("Invalid Spark amount");
          const bounds = route.limits.exactIn.requestAmount;
          const unit = getDisplayUnitForAsset(fromAsset, fromTicker, bitcoinUnit);
          for (const [label, raw] of [
            ["Minimum", bounds?.minAmountSmallest],
            ["Maximum", bounds?.maxAmountSmallest],
          ] as const) {
            if (raw == null) continue;
            const limit = sparkUnits(raw, true);
            if (label === "Minimum" ? fromAmountApi < limit : fromAmountApi > limit) {
              throw new Error(
                `${label} ${formatAmountForWarning(limit, fromAsset, bitcoinUnit, "sat")} ${unit}`,
              );
            }
          }
          // Only a deliberate review allocates deposit instructions. Live
          // indicative prices never create a payable quote.
          const price = forReview
            ? await backgroundApi.orchestraSparkQuote(fromTicker, fromAmountApi)
            : sparkPrice(
                fromTicker,
                await backgroundApi.orchestraGetEstimate({
                  ...sparkRoute(fromTicker),
                  amount: String(fromAmountApi),
                }),
              );
          nextQuote = buildOrchestraQuote(fromTicker, fromAmountApi, price);
        } else {
          const { fromLayer, toLayer } = getQuoteLayers(pair, fromAssetId, toAssetId);
          nextQuote = await backgroundApi.getMarketQuote({
            from_asset: fromAssetId,
            to_asset: toAssetId,
            from_amount: fromAmountApi,
            from_layer: fromLayer,
            to_layer: toLayer,
          });
          if (!nextQuote?.rfq_id) throw new Error("Invalid quote response");
        }

        if (!isCurrent()) return false;

        setQuote(nextQuote);
        quoteRef.current = nextQuote;
        quoteKeyRef.current = requestKey;
        setQuoteError(null);
        return true;
      } catch (error: unknown) {
        if (!isCurrent()) return false;

        // During review, keep the previous quote in place so a transient
        // refresh failure doesn't replace the screen with "Quote unavailable".
        // The next 5s tick will retry and the user can still tap Confirm if
        // their existing quote is valid.
        if (step !== "review" && !forReview) {
          setQuote(null);
          quoteRef.current = null;
          quoteKeyRef.current = null;
        }
        const rawError = error instanceof Error ? error.message : "Failed to get quote";
        if (flashnetPair) {
          setQuoteError(
            rawError.includes("amount_too_small")
              ? "Below the Orchestra minimum"
              : /amount_too_large|amount_exceeds_liquidity/.test(rawError)
                ? "Amount exceeds the Orchestra limit"
                : /ORCHESTRA_|Orchestra API/.test(rawError)
                  ? "Orchestra is unavailable. Try again later."
                  : rawError,
          );
          return false;
        }
        setQuoteError(
          formatPairAmountWarning(
            rawError,
            pair,
            fromAsset,
            toAsset,
            fromTicker,
            toTicker,
            bitcoinUnit,
            flashnetPair ? "sat" : "msat",
          ),
        );
        return false;
      } finally {
        if (isCurrent()) {
          setIsLoadingQuote(false);
        }
      }
    },
    [
      bitcoinUnit,
      clearQuoteTimer,
      fromInput,
      fromTicker,
      maxOutboundHtlcMsat,
      maxSpendableApiAmount,
      resetQuote,
      rlnConnected,
      sparkConnected,
      step,
      toTicker,
      visiblePairs,
    ],
  );

  const scheduleQuote = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setIsQuoteQueued(false);
      void requestQuote();
    }, QUOTE_DEBOUNCE_MS);
  }, [requestQuote]);

  const startQuoteTimer = useCallback(() => {
    clearQuoteTimer();
    quoteTimerRef.current = setInterval(() => {
      void requestQuote();
    }, QUOTE_REFRESH_MS);
  }, [clearQuoteTimer, requestQuote]);

  useEffect(() => {
    if (step !== "input") return;

    const inputsKey = `${fromTicker}|${toTicker}|${fromInput}|${bitcoinUnit}`;
    if (lastInputsKeyRef.current !== inputsKey) {
      lastInputsKeyRef.current = inputsKey;
      resetQuote();
    }

    const hasAmount = fromInput.length > 0 && parseFloat(fromInput.replace(/,/g, "")) > 0;
    if (
      (!rlnConnected && !sparkConnected) ||
      !fromTicker ||
      !toTicker ||
      fromTicker === toTicker ||
      !hasAmount
    ) {
      resetQuote();
      return;
    }

    // Without a quote for these inputs the request is as good as under way:
    // say so through the debounce instead of showing an empty receive side.
    if (!quoteRef.current) setIsQuoteQueued(true);
    scheduleQuote();
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      setIsQuoteQueued(false);
    };
  }, [
    bitcoinUnit,
    fromInput,
    fromTicker,
    resetQuote,
    rlnConnected,
    scheduleQuote,
    sparkConnected,
    step,
    toTicker,
    visiblePairs,
  ]);

  // Refresh estimates and maker RFQs. The Orchestra review stays pinned to
  // the exact quote until expiry or an explicit refresh.
  useEffect(() => {
    const isLiveStep = step === "input" || (step === "review" && !isFlashnetQuote(quote));
    if (isLiveStep && quote && !isLoadingQuote && isQuoteValid(quote)) {
      startQuoteTimer();
    } else {
      clearQuoteTimer();
    }

    return clearQuoteTimer;
  }, [clearQuoteTimer, isLoadingQuote, quote, startQuoteTimer, step]);

  const isQuoteForCurrentInputs = useCallback(
    () =>
      quoteRef.current !== null &&
      isSameSwapQuoteRequest(
        quoteKeyRef.current,
        getSwapQuoteRequestKey(visiblePairs, fromTicker, toTicker, fromInput, bitcoinUnit),
      ),
    [bitcoinUnit, fromInput, fromTicker, toTicker, visiblePairs],
  );

  return {
    quote,
    quoteRef,
    isLoadingQuote: isLoadingQuote || isQuoteQueued,
    quoteError,
    quoteSecsLeft,
    requestQuote,
    resetQuote,
    isQuoteForCurrentInputs,
  };
}
