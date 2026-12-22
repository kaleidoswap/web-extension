import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { useToast } from "kaleido-ui";
import { log } from "@/lib/log";
import { toEngineProtocol, type BtcReceiveAccount } from "@/lib/wallet/routing";
import { useBoundedPolling } from "@/hooks/use-bounded-polling";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type { AccountReceiveResult } from "@/lib/transfers/deposit-execution";
import {
  getInvoiceFailureLabel,
  isInvoiceTerminalStatus,
  normalizeInvoiceLifecycleStatus,
} from "@/lib/transfers/status";
import type { NetworkType } from "./types";

export function useInvoiceStatus(args: {
  step: "asset-selection" | "generate-invoice";
  address: string;
  invoiceStatus: string | null;
  walletChoice: BtcReceiveAccount;
  accountReceiveResult: AccountReceiveResult | null;
  setInvoiceStatus: (value: string | null) => void;
  setDepositDetected: (value: boolean) => void;
  setDetectedNetwork: (value: NetworkType | null) => void;
  scheduleBalanceRefresh: (delayMs: number) => void;
  toast: ReturnType<typeof useToast>["toast"];
}) {
  const {
    step,
    address,
    invoiceStatus,
    walletChoice,
    accountReceiveResult,
    setInvoiceStatus,
    setDepositDetected,
    setDetectedNetwork,
    scheduleBalanceRefresh,
    toast,
  } = args;
  const { t } = useTranslation();

  const activeLnInvoice =
    accountReceiveResult?.lightningInvoice ??
    (address && address.startsWith("ln") ? address : null);
  // Only RGB and Spark expose an invoice-status endpoint. Arkade's Lightning leg
  // is an Intents swap claimed by the alarm's reconcile pass, and RGB_L1 has no
  // Lightning at all — for those, leave the protocol undefined so the poll below
  // is skipped rather than asking RGB about an invoice it never issued.
  const activeLnProtocol: "RGB" | "SPARK" | undefined =
    accountReceiveResult?.lightningProtocol ??
    (walletChoice === "SPARK" ? "SPARK" : walletChoice === "RGB" ? "RGB" : undefined);

  const scopeKey = JSON.stringify([step, activeLnInvoice, activeLnProtocol]);
  const statusScopeRef = useRef(scopeKey);
  // The previous invoice's terminal status must not stop a new invoice's poller.
  const currentStatus = statusScopeRef.current === scopeKey ? invoiceStatus : null;
  useEffect(() => {
    statusScopeRef.current = scopeKey;
    setInvoiceStatus(null);
  }, [scopeKey, setInvoiceStatus]);

  const normalizedInvoiceStatus = normalizeInvoiceLifecycleStatus(currentStatus);
  const isLnInvoiceActive =
    step === "generate-invoice" &&
    !!activeLnInvoice &&
    !!activeLnProtocol &&
    !isInvoiceTerminalStatus(currentStatus);

  useBoundedPolling({
    enabled: isLnInvoiceActive,
    scopeKey,
    intervalMs: 1000,
    startImmediately: false,
    task: async (signal) => {
      if (!activeLnInvoice) return "stop";

      try {
        const result = await backgroundApi.getInvoiceStatus(
          activeLnInvoice,
          activeLnProtocol ? toEngineProtocol(activeLnProtocol) : undefined,
        );
        if (signal.aborted) return "stop";
        const status = result?.status ?? null;
        const normalizedStatus = normalizeInvoiceLifecycleStatus(status);
        setInvoiceStatus(status);

        if (normalizedStatus === "succeeded") {
          toast({
            title: "Payment received!",
            description: "Lightning deposit received successfully.",
          });
          scheduleBalanceRefresh(1000);
          return "stop";
        }

        if (normalizedStatus === "failed" || normalizedStatus === "expired") {
          const failureLabel = getInvoiceFailureLabel(status);
          toast({
            title: t("toasts.invoiceStatus", { status: failureLabel }),
            description: t("toasts.lightningDepositStatus", { status: failureLabel }),
            variant: "destructive",
          });
          return "stop";
        }
      } catch (err) {
        log.warn("Invoice status poll error:", err);
      }

      return "continue";
    },
  });

  const isInvoicePaid = normalizedInvoiceStatus === "succeeded";
  const isInvoicePending = normalizedInvoiceStatus === "pending";
  const isInvoiceFailedOrExpired =
    normalizedInvoiceStatus === "failed" || normalizedInvoiceStatus === "expired";

  useEffect(() => {
    if (step === "generate-invoice" && isInvoicePaid) {
      // Lightning is the only path that drives `isInvoicePaid` true; record
      // the detected network here so the success screen reflects what
      // actually arrived (an LN payment can race the on-chain detection
      // metric, e.g. an LSP JIT-channel funding tx, and we don't want the
      // on-chain branch to clobber the network label).
      setDetectedNetwork("lightning");
      setDepositDetected(true);
    }
  }, [step, isInvoicePaid, setDepositDetected, setDetectedNetwork]);

  return {
    isInvoicePaid,
    isInvoicePending,
    isInvoiceFailedOrExpired,
  };
}
