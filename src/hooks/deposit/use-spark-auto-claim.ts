import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { useToast } from "kaleido-ui";
import { log } from "@/lib/log";
import { useBoundedPolling } from "@/hooks/use-bounded-polling";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { BTC_ASSET_ID } from "@/components/deposit/amount-helpers";
import type { AccountId } from "@/lib/wallet/routing";
import type { AccountReceiveResult } from "@/lib/transfers/deposit-execution";
import type { NetworkType } from "./types";

/**
 * Auto-claim Spark L1 (BTC on-chain) deposits while the user is
 * on the deposit screen. Polls confirmed unclaimed UTXOs for the displayed
 * Spark on-chain address; on first claim, marks the deposit detected and
 * refreshes balance so the existing "Received!" UI fires.
 */
export function useSparkAutoClaim(args: {
  step: "asset-selection" | "generate-invoice";
  selectedAssetId: string;
  btcSelectedAccount: AccountId;
  accountReceiveResult: AccountReceiveResult | null;
  setDepositDetected: (value: boolean) => void;
  setDetectedNetwork: (value: NetworkType | null) => void;
  setSparkDepositAwaiting: (value: boolean) => void;
  scheduleBalanceRefresh: (delayMs: number) => void;
  toast: ReturnType<typeof useToast>["toast"];
}) {
  const {
    step,
    selectedAssetId,
    btcSelectedAccount,
    accountReceiveResult,
    setDepositDetected,
    setDetectedNetwork,
    setSparkDepositAwaiting,
    scheduleBalanceRefresh,
    toast,
  } = args;
  const { t } = useTranslation();

  const sparkOnchainAddress =
    btcSelectedAccount === "SPARK" && selectedAssetId === BTC_ASSET_ID
      ? (accountReceiveResult?.addresses.find((a) => a.network === "onchain")?.value ?? null)
      : null;

  const claimedRef = useRef<string | null>(null);
  const sweepScopeRef = useRef(0);
  useEffect(() => {
    sweepScopeRef.current += 1;
    return () => {
      sweepScopeRef.current += 1;
    };
  }, [step, sparkOnchainAddress]);
  const sweptForAddressRef = useRef<string | null>(null);

  const enabled =
    step === "generate-invoice" &&
    !!sparkOnchainAddress &&
    claimedRef.current !== sparkOnchainAddress;

  // One-shot sweep when the user lands on the deposit screen: recovers
  // deposits sent to single-use addresses from earlier versions that the
  // per-address polling loop below cannot see. We key the ref off the
  // currently-displayed address so a fresh address triggers a re-sweep.
  useEffect(() => {
    if (!enabled || !sparkOnchainAddress) return;
    if (sweptForAddressRef.current === sparkOnchainAddress) return;
    sweptForAddressRef.current = sparkOnchainAddress;
    const scope = sweepScopeRef.current;
    void (async () => {
      try {
        const result = await backgroundApi.sparkSweepL1Deposits();
        if (scope !== sweepScopeRef.current) return;
        if (result.claimedTxids.length > 0) {
          setDetectedNetwork("onchain");
          setDepositDetected(true);
          scheduleBalanceRefresh(500);
          toast({
            title: "Deposit received!",
            description: t("toasts.recoveredDeposits", { count: result.claimedTxids.length }),
          });
        }
      } catch (error) {
        console.warn("Spark deposit sweep error:", error);
      }
    })();
  }, [
    enabled,
    sparkOnchainAddress,
    setDepositDetected,
    setDetectedNetwork,
    scheduleBalanceRefresh,
    toast,
    t,
  ]);

  // Reset the awaiting hint whenever the watched address goes away (screen
  // left, address regenerated) so a stale "pending" banner doesn't linger.
  useEffect(() => {
    setSparkDepositAwaiting(false);
  }, [step, sparkOnchainAddress, setSparkDepositAwaiting]);

  useBoundedPolling({
    enabled,
    scopeKey: sparkOnchainAddress ?? undefined,
    intervalMs: 10_000,
    startImmediately: false,
    task: async (signal) => {
      if (!sparkOnchainAddress) return "stop";
      try {
        const result = await backgroundApi.sparkAutoClaimL1Deposit(sparkOnchainAddress);
        if (signal.aborted) return "stop";
        if (result.status === "claimed") {
          claimedRef.current = sparkOnchainAddress;
          setSparkDepositAwaiting(false);
          setDetectedNetwork("onchain");
          setDepositDetected(true);
          scheduleBalanceRefresh(500);
          toast({
            title: "Deposit received!",
            description: "Bitcoin deposit auto-claimed to Spark.",
          });
          return "stop";
        }
        // "awaiting" means a UTXO was seen but isn't confirmed yet (or none has
        // arrived). Surface it so the user knows the deposit is pending rather
        // than broken. The background sweep alarm also covers this case if the
        // screen is closed before confirmation.
        setSparkDepositAwaiting(result.status === "awaiting");
      } catch (error) {
        log.warn("Spark auto-claim poll error:", error);
      }
      return "continue";
    },
  });
}
