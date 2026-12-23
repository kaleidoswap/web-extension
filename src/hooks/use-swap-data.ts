import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { log } from "@/lib/log";
import {
  buildOrchestraPairs,
  DEFAULT_FROM_TICKER,
  getInitialSwapSelection,
  normalizeMakerPairs,
  reconcileSwapSelection,
  type SwapPair,
  type SwapVenueFilter,
} from "@/components/swap/swap-model";

const swapDataLog = log.scope("SwapData");

interface UseSwapDataArgs {
  rlnConnected: boolean;
  sparkConnected: boolean;
  selectedAssetTicker?: string | null;
}

interface UseSwapDataResult {
  pairs: SwapPair[];
  visiblePairs: SwapPair[];
  venueFilter: SwapVenueFilter;
  setVenueFilter: (filter: SwapVenueFilter) => void;
  /** Flashnet refused or failed the Spark route request: its pairs are missing, not nonexistent. */
  flashnetUnavailable: boolean;
  /** Same for the KaleidoSwap maker's pairs. */
  makerUnavailable: boolean;
  isInitializing: boolean;
  initError: string | null;
  reload: () => void;
  fromTicker: string;
  setFromTicker: (ticker: string) => void;
  toTicker: string;
  setToTicker: (ticker: string) => void;
  nodePubkey: string;
  setNodePubkey: (pubkey: string) => void;
}

export function useSwapData(args: UseSwapDataArgs): UseSwapDataResult {
  const { rlnConnected, sparkConnected, selectedAssetTicker } = args;

  const [pairs, setPairs] = useState<SwapPair[]>([]);
  const [venueFilter, setVenueFilter] = useState<SwapVenueFilter>("all");
  const [isInitializing, setIsInitializing] = useState(true);
  const [initError, setInitError] = useState<string | null>(null);
  const [flashnetUnavailable, setFlashnetUnavailable] = useState(false);
  const [makerUnavailable, setMakerUnavailable] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [fromTicker, setFromTicker] = useState(DEFAULT_FROM_TICKER);
  const [toTicker, setToTicker] = useState("");
  const [nodePubkey, setNodePubkey] = useState("");

  // The asset the default pair was last chosen for, or null while there is no
  // pair to choose from. A reload keeps the pair the user is on.
  const defaultPairChosenFor = useRef<string | null>(null);

  const reload = useCallback(() => {
    setReloadNonce((value) => value + 1);
    setInitError(null);
  }, []);

  useEffect(() => {
    let isCancelled = false;

    setIsInitializing(true);
    setInitError(null);
    setFlashnetUnavailable(false);
    setMakerUnavailable(false);

    if (!rlnConnected && !sparkConnected) {
      setPairs([]);
      setNodePubkey("");
      setFromTicker(DEFAULT_FROM_TICKER);
      setToTicker("");
      defaultPairChosenFor.current = null;
      setIsInitializing(false);
      return () => {
        isCancelled = true;
      };
    }

    Promise.all([
      rlnConnected
        ? backgroundApi.getTradingPairs().catch(() => {
            if (!isCancelled) setMakerUnavailable(true);
            return null;
          })
        : Promise.resolve(null),
      rlnConnected ? backgroundApi.getNodePubkey().catch(() => null) : Promise.resolve(null),
      sparkConnected
        ? backgroundApi.orchestraSparkRoutes().catch(() => {
            if (!isCancelled) setFlashnetUnavailable(true);
            return [];
          })
        : Promise.resolve([]),
    ])
      .then(([pairsResponse, pubkeyResponse, sparkRoutes]) => {
        if (isCancelled) return;

        const makerPairs = normalizeMakerPairs(pairsResponse?.pairs ?? []);
        const flashnetPairs = sparkConnected ? buildOrchestraPairs(sparkRoutes) : [];
        const combinedPairs = [...makerPairs, ...flashnetPairs];

        swapDataLog.debug("loaded swap assets", {
          makerPairs: makerPairs.map((pair) => ({
            id: pair.id,
            base: pair.base.ticker,
            quote: pair.quote.ticker,
            venue: pair.venue,
          })),
          combinedPairs: combinedPairs.map((pair) => ({
            id: pair.id,
            base: {
              ticker: pair.base.ticker,
              assetId: pair.base.protocol_ids.SPARK ?? pair.base.protocol_ids.RGB,
            },
            quote: {
              ticker: pair.quote.ticker,
              assetId: pair.quote.protocol_ids.SPARK ?? pair.quote.protocol_ids.RGB,
            },
            venue: pair.venue,
          })),
        });

        setPairs(combinedPairs);
        setNodePubkey(pubkeyResponse?.pubkey ?? "");

        // Choosing the default pair again on a refresh would move the tickers
        // under an amount the user typed for another pair. The effect below
        // still replaces a pair the reload made unavailable.
        const chosenFor = selectedAssetTicker ?? "";
        if (defaultPairChosenFor.current !== chosenFor) {
          const selection = getInitialSwapSelection(combinedPairs, selectedAssetTicker);
          setFromTicker(selection.fromTicker);
          setToTicker(selection.toTicker);
          defaultPairChosenFor.current = combinedPairs.length > 0 ? chosenFor : null;
        }
      })
      .catch((error: unknown) => {
        if (isCancelled) return;
        swapDataLog.warn("could not load swap data", error);
        setInitError(error instanceof Error ? error.message : "Failed to load swap data");
      })
      .finally(() => {
        if (!isCancelled) {
          setIsInitializing(false);
        }
      });

    return () => {
      isCancelled = true;
    };
  }, [reloadNonce, rlnConnected, selectedAssetTicker, sparkConnected]);

  const visiblePairs = useMemo(
    () => (venueFilter === "all" ? pairs : pairs.filter((pair) => pair.venue === venueFilter)),
    [pairs, venueFilter],
  );

  useEffect(() => {
    swapDataLog.debug("visible swap assets", {
      venueFilter,
      visibleOptions: visiblePairs.map((pair) => ({
        id: pair.id,
        base: pair.base.ticker,
        quote: pair.quote.ticker,
        venue: pair.venue,
      })),
    });
  }, [venueFilter, visiblePairs]);

  useEffect(() => {
    const selection = reconcileSwapSelection({
      pairs: visiblePairs,
      fromTicker,
      toTicker,
    });

    if (selection.fromTicker !== fromTicker) {
      setFromTicker(selection.fromTicker);
    }
    if (selection.toTicker !== toTicker) {
      setToTicker(selection.toTicker);
    }
  }, [fromTicker, toTicker, visiblePairs]);

  return {
    pairs,
    visiblePairs,
    venueFilter,
    setVenueFilter,
    flashnetUnavailable,
    makerUnavailable,
    isInitializing,
    initError,
    reload,
    fromTicker,
    setFromTicker,
    toTicker,
    setToTicker,
    nodePubkey,
    setNodePubkey,
  };
}
