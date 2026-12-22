import { useEffect, useCallback, useRef } from "react";
import { usePolling } from "@/hooks/use-polling";
import {
  findSparkTokenArrival,
  readDepositDetectionMetric,
  readSparkTokenSnapshot,
  shouldWatchSparkTokens,
  type SparkTokenArrival,
  type SparkTokenSnapshot,
} from "@/lib/transfers/deposit-detection";
import type { AccountId } from "@/lib/wallet/routing";
import type { ConnectionMap } from "@/lib/wallet/accounts";
import type { AccountReceiveResult } from "@/lib/transfers/deposit-execution";
import type { NetworkType } from "./types";

const NEW_SPARK_ASSET_ID = "new:SPARK";

export function useDepositDetection(args: {
  address: string;
  step: "asset-selection" | "generate-invoice";
  selectedAssetId: string;
  effectiveAssetId: string;
  network: NetworkType;
  btcSelectedAccount: AccountId;
  accountReceiveResult: AccountReceiveResult | null;
  isConnected: ConnectionMap;
  depositDetected: boolean;
  setDepositDetected: (value: boolean) => void;
  setDetectedNetwork: (value: NetworkType | null) => void;
  setDetectedAsset?: (value: SparkTokenArrival | null) => void;
  scheduleBalanceRefresh: (delayMs: number) => void;
  baselineRef: React.MutableRefObject<number | null>;
}) {
  const {
    address,
    step,
    selectedAssetId,
    effectiveAssetId,
    network,
    btcSelectedAccount,
    accountReceiveResult,
    isConnected,
    depositDetected,
    setDepositDetected,
    setDetectedNetwork,
    setDetectedAsset,
    scheduleBalanceRefresh,
    baselineRef,
  } = args;

  // Either RGB backing counts: the background resolves "RGB_LN" → node-less
  // RGB_L1 when only L1 is up, so deposit detection reads the live RGB wallet's
  // BTC balance instead of falling through to the active (SPARK) adapter.
  const isRgbAnyConnected = isConnected.RGB || isConnected.RGB_L1;

  const generationRef = useRef(0);
  const tokenBaselineRef = useRef<SparkTokenSnapshot | null>(null);
  const watchSparkTokens = shouldWatchSparkTokens({
    selectedAssetId,
    effectiveAssetId,
    network,
    btcSelectedAccount,
    accountReceiveResult,
    newSparkAssetId: NEW_SPARK_ASSET_ID,
  });

  useEffect(() => {
    const generation = ++generationRef.current;
    baselineRef.current = null;
    tokenBaselineRef.current = null;
    setDetectedAsset?.(null);
    if (!address || step !== "generate-invoice") {
      if (!address) {
        baselineRef.current = null;
        setDepositDetected(false);
        setDetectedNetwork(null);
        setDetectedAsset?.(null);
      }
      return;
    }

    const takeSnapshot = async () => {
      const [baseline, tokenBaseline] = await Promise.allSettled([
        readDepositDetectionMetric({
          selectedAssetId,
          effectiveAssetId,
          network,
          btcSelectedAccount,
          accountReceiveResult,
          isRgbConnected: isRgbAnyConnected,
          newSparkAssetId: NEW_SPARK_ASSET_ID,
        }),
        watchSparkTokens ? readSparkTokenSnapshot() : Promise.resolve(null),
      ]);
      if (generation !== generationRef.current) return;
      if (baseline.status === "fulfilled") baselineRef.current = baseline.value;
      if (tokenBaseline.status === "fulfilled") tokenBaselineRef.current = tokenBaseline.value;
    };

    void takeSnapshot();
    return () => {
      generationRef.current += 1;
    };
  }, [
    address,
    step,
    selectedAssetId,
    accountReceiveResult,
    btcSelectedAccount,
    network,
    effectiveAssetId,
    isRgbAnyConnected,
    watchSparkTokens,
    setDepositDetected,
    setDetectedNetwork,
    setDetectedAsset,
    baselineRef,
  ]);

  const checkForDeposit = useCallback(async () => {
    const generation = generationRef.current;
    const baseline = baselineRef.current;
    const tokenBaseline = tokenBaselineRef.current;
    if (depositDetected) return;

    const [current, currentTokens] = await Promise.allSettled([
      readDepositDetectionMetric({
        selectedAssetId,
        effectiveAssetId,
        network,
        btcSelectedAccount,
        accountReceiveResult,
        isRgbConnected: isRgbAnyConnected,
        newSparkAssetId: NEW_SPARK_ASSET_ID,
      }),
      watchSparkTokens ? readSparkTokenSnapshot() : Promise.resolve(null),
    ]);
    if (generation !== generationRef.current) return;

    if (baseline === null && current.status === "fulfilled") baselineRef.current = current.value;
    if (tokenBaseline === null && currentTokens.status === "fulfilled")
      tokenBaselineRef.current = currentTokens.value;

    if (
      baseline !== null &&
      current.status === "fulfilled" &&
      current.value !== null &&
      current.value > baseline
    ) {
      setDetectedNetwork(network);
      setDepositDetected(true);
      scheduleBalanceRefresh(500);
      return;
    }

    if (tokenBaseline !== null && currentTokens.status === "fulfilled" && currentTokens.value) {
      const arrival = findSparkTokenArrival(tokenBaseline, currentTokens.value);
      if (arrival) {
        setDetectedAsset?.(arrival);
        // Wallet-wide credits are informational, never proof this receive was paid.
        tokenBaselineRef.current = currentTokens.value;
        scheduleBalanceRefresh(500);
      }
    }
  }, [
    selectedAssetId,
    btcSelectedAccount,
    accountReceiveResult,
    network,
    effectiveAssetId,
    isRgbAnyConnected,
    watchSparkTokens,
    depositDetected,
    setDepositDetected,
    setDetectedNetwork,
    setDetectedAsset,
    scheduleBalanceRefresh,
    baselineRef,
  ]);

  usePolling(checkForDeposit, 5000, !!address && step === "generate-invoice" && !depositDetected);
}
