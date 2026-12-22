import { useState, useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useBoundedPolling } from "@/hooks/use-bounded-polling";
import { log } from "@/lib/log";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type { ArkadeIntentsSendQuote } from "@/lib/runtime/background-api-protocol";
import {
  buildWithdrawExecutionPlan,
  executeWithdrawPlan,
  isExecutableWithdrawAddressType,
  normalizeWithdrawDecodedLnInvoice,
  LightningNwcPaymentOutcomeError,
  type WithdrawDetectedAddressType,
  type WithdrawDecodedLnInvoice,
  type WithdrawDecodedRgbInvoice,
} from "@/lib/transfers/execution";
import { BTC_ASSET_ID } from "@/types/wallet";
import { getErrorMessage } from "@/lib/error";
import { useTranslateCaughtError } from "@/lib/errors/translate-caught-error";
import { isNoColorableUtxosError } from "@/lib/transfers/rgb-errors";
import { classifyTransferError } from "@/lib/transfers/transfer-errors";
import {
  decideRecovery,
  type RecoveryDecision,
  type TransferSubmissionAssessment,
} from "@/lib/transfers/submission-state";
import { rgbInvoiceRefusalCopy, transferErrorCopy } from "@/lib/transfers/transfer-error-copy";
import { normalizePaymentLifecycleStatus } from "@/lib/transfers/status";
import { requestLnurlPayInvoice, type ResolvedLnurlPay } from "@/lib/transfers/lnurl";
import { getAssetPrecisionForId, parseDisplayAmount } from "@/lib/assets/amounts";
import type { WithdrawAssetOption } from "@/lib/transfers/withdraw-execution";
import type { ProtocolType } from "@/protocols/types/base";
import type { ResolvedSendRoute } from "@/lib/transfers/route-resolver";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type PaymentStatus = "pending" | "confirmed" | "swap-funded" | "failed" | null;

export interface UseWithdrawExecutionArgs {
  // From destination hook
  addressType: WithdrawDetectedAddressType;
  destination: string;
  resolvedDestination: string;
  setResolvedDestination: (val: string) => void;
  decodedLnInvoice: WithdrawDecodedLnInvoice | null;
  setDecodedLnInvoice: (val: WithdrawDecodedLnInvoice | null) => void;
  decodedRgbInvoice: WithdrawDecodedRgbInvoice | null;
  lnurlPayData: ResolvedLnurlPay | null;
  setValidationError: (val: string | null) => void;
  clearDestination: () => void;

  // From form state (still in parent)
  selectedAssetId: string;
  setSelectedAssetId: (id: string) => void;
  amount: string;
  setAmount: (val: string) => void;
  feeRate: "slow" | "normal" | "fast";
  feeRates: { slow: number; normal: number; fast: number };
  /** Custom on-chain fee rate (sat/vB). >0 overrides the preset; 0 ⇒ use preset. */
  customFeeRate?: number;
  witnessAmountSat: number;
  donation: boolean;
  /**
   * The Intents quote the review displayed, when the corridor served this
   * Arkade → Lightning payment. Passing the very quote the user saw is what
   * makes the confirmation binding: the plan funds that id, not a re-quote at
   * a price nobody agreed to.
   */
  arkadeIntentsQuote?: ArkadeIntentsSendQuote | null;
  /** The Lightning-address invoice `arkadeIntentsQuote` was quoted for. */
  arkadeLnurlInvoice?: string | null;
  /** The lockup the review showed for a maker submarine route: the most it may lock. */
  makerSubmarine?: { maxLockupSat: number } | null;
  setDonation: (val: boolean) => void;
  selectedRouteSummary: ResolvedSendRoute | undefined;
  lightningNwcSelected?: boolean;
  allAssets: WithdrawAssetOption[];
  firstConnectedProtocol: ProtocolType | undefined;

  // Utilities
  scheduleBalanceRefresh: (delayMs: number) => void;
  toast: ReturnType<typeof import("kaleido-ui").useToast>["toast"];
  /** Liquid L-BTC only: the user chose Max, so the send drains the account. */
  liquidSendMax?: boolean;
}

export interface WithdrawExecutionState {
  showConfirmation: boolean;
  setShowConfirmation: (val: boolean) => void;
  isConfirming: boolean;
  paymentStatus: PaymentStatus;
  paymentHash: string | null;
  setPaymentHash: (val: string | null) => void;
  isPollingStatus: boolean;
  txResult: unknown;
  paymentProtocol: ProtocolType | undefined;
  /** Set with `paymentStatus === "swap-funded"`: the Intents swap to follow. */
  fundedSwapId: string | null;
  handleConfirmSend: () => Promise<void>;
  handleReset: () => void;
  /**
   * True when an RGB on-chain send failed because there was no free colorable
   * UTXO to hold the asset change. The UI should surface the create-colorable-
   * UTXOs modal so the user can create one and retry via `handleConfirmSend`.
   */
  showCreateUtxosModal: boolean;
  closeCreateUtxosModal: () => void;
  /**
   * True when a send failed and it was NOT established that the transfer went
   * nowhere. The UI must not offer a re-send while this is set: the transaction
   * may already be on the network, or one refresh away from it.
   */
  outcomeUnresolved: boolean;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useWithdrawExecution(args: UseWithdrawExecutionArgs): WithdrawExecutionState {
  const { t } = useTranslation();
  const translateError = useTranslateCaughtError();
  const {
    addressType,
    destination,
    resolvedDestination,
    setResolvedDestination,
    decodedLnInvoice,
    setDecodedLnInvoice,
    decodedRgbInvoice,
    lnurlPayData,
    setValidationError,
    clearDestination,
    selectedAssetId,
    setSelectedAssetId,
    amount,
    setAmount,
    feeRate,
    feeRates,
    customFeeRate,
    witnessAmountSat,
    donation,
    arkadeIntentsQuote,
    arkadeLnurlInvoice,
    makerSubmarine,
    setDonation,
    selectedRouteSummary,
    lightningNwcSelected = false,
    allAssets,
    firstConnectedProtocol,
    scheduleBalanceRefresh,
    toast,
    liquidSendMax = false,
  } = args;

  // ---- Core state ----
  const [showConfirmation, setShowConfirmation] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);
  // Ref-based double-submit guard: setIsConfirming(true) only takes effect on
  // the next render, so a rapid double-tap could fire two payment attempts
  // before the React state update lands. The ref is synchronous.
  const isSendingRef = useRef(false);
  const lightningRequestRef = useRef<{ destination: string; requestId: string } | null>(null);
  const ambiguousDestinationRef = useRef<string | null>(null);
  const [paymentStatus, setPaymentStatus] = useState<PaymentStatus>(null);
  const [paymentHash, setPaymentHash] = useState<string | null>(null);
  const [isPollingStatus, setIsPollingStatus] = useState(false);
  const [txResult, setTxResult] = useState<unknown>(null);
  const [paymentProtocol, setPaymentProtocol] = useState<ProtocolType | undefined>(undefined);
  const [fundedSwapId, setFundedSwapId] = useState<string | null>(null);
  const [showCreateUtxosModal, setShowCreateUtxosModal] = useState(false);
  // Set when a send failed without establishing that nothing was sent. Only a
  // mirror for this screen: the authoritative block lives in the background
  // (transfer-verdict.ts), keyed by asset in session storage, where it survives
  // the popup unmounting and is lifted by evidence.
  const [outcomeUnresolved, setOutcomeUnresolved] = useState(false);

  useEffect(() => {
    // A different destination is a different transfer.
    setOutcomeUnresolved(false);
  }, [destination]);

  // ---------------------------------------------------------------------------
  // Execute payment
  // ---------------------------------------------------------------------------

  const handleConfirmSend = useCallback(async () => {
    if (isSendingRef.current) return;
    isSendingRef.current = true;
    setIsConfirming(true);
    setPaymentStatus(null);
    setValidationError(null);
    setOutcomeUnresolved(false);
    setTxResult(null);
    setPaymentProtocol(undefined);
    setFundedSwapId(null);

    try {
      if (!isExecutableWithdrawAddressType(addressType)) {
        throw new Error("Unsupported address type or missing data");
      }

      const currentFeeRate = customFeeRate && customFeeRate > 0 ? customFeeRate : feeRates[feeRate];
      const precision = getAssetPrecisionForId(allAssets, selectedAssetId);

      // For LNURL-pay / lightning-address: request a BOLT-11 invoice now
      let effectiveDestination = resolvedDestination || destination;
      let effectiveLnInvoice = decodedLnInvoice;

      if ((addressType === "lightning-address" || addressType === "lnurl-pay") && lnurlPayData) {
        const amountSats = parseDisplayAmount(amount, 0);
        if (!Number.isSafeInteger(amountSats)) throw new Error("Amount too high");
        // The Intents quote is bound to the invoice it priced: pay that one.
        const invoiceResult =
          arkadeIntentsQuote && arkadeLnurlInvoice
            ? { paymentRequest: arkadeLnurlInvoice, paymentHash: "" }
            : await requestLnurlPayInvoice(lnurlPayData, amountSats);

        effectiveDestination = invoiceResult.paymentRequest;
        setResolvedDestination(effectiveDestination);

        // Decode the received BOLT-11 to populate invoice data for the execution plan.
        // Use the route's protocol for decoding, falling back to any connected protocol.
        const decodeProtocol =
          (selectedRouteSummary?.protocol as ProtocolType | undefined) ?? firstConnectedProtocol;

        try {
          const decoded = await backgroundApi.decodeInvoice(
            invoiceResult.paymentRequest,
            decodeProtocol,
          );
          effectiveLnInvoice = normalizeWithdrawDecodedLnInvoice(
            decoded as unknown as Record<string, unknown>,
            { rawInvoice: invoiceResult.paymentRequest },
          );
          setDecodedLnInvoice(effectiveLnInvoice);
          if (invoiceResult.paymentHash || effectiveLnInvoice.paymentHash) {
            setPaymentHash(invoiceResult.paymentHash || effectiveLnInvoice.paymentHash);
          }
        } catch {
          // Decode is best-effort; the invoice string is what matters for payment
        }
      }

      const executionPlan = buildWithdrawExecutionPlan({
        addressType,
        destination: effectiveDestination,
        selectedAssetId,
        liquidSendMax,
        // Whole sats only: a fractional entry parses to 0 here and is refused
        // by the plan, instead of being rounded into a different amount.
        enteredBtcAmountSats: parseDisplayAmount(amount, 0),
        enteredAssetAmountRaw: parseDisplayAmount(amount, precision),
        feeRate: currentFeeRate,
        route: selectedRouteSummary,
        decodedLnInvoice: effectiveLnInvoice,
        decodedRgbInvoice,
        witnessAmountSat,
        donation,
        lightningNwc: lightningNwcSelected
          ? {
              requestId: (() => {
                const current = lightningRequestRef.current;
                if (current?.destination === effectiveDestination) return current.requestId;
                const next = { destination: effectiveDestination, requestId: crypto.randomUUID() };
                lightningRequestRef.current = next;
                return next.requestId;
              })(),
            }
          : undefined,
        arkadeIntentsQuote,
        makerSubmarine,
      });
      log.info("Withdraw execution plan", {
        addressType,
        selectedAssetId,
        routeAccount: selectedRouteSummary?.account,
        routeProtocol: selectedRouteSummary?.protocol,
        amount,
        precision,
        currentFeeRate,
        customFeeRate,
        planKind: executionPlan.kind,
        planProtocol:
          executionPlan.kind === "rgb"
            ? executionPlan.request.protocol
            : "protocol" in executionPlan
              ? executionPlan.protocol
              : undefined,
        rgb:
          executionPlan.kind === "rgb"
            ? {
                assetId: executionPlan.request.assetId,
                amount: executionPlan.request.amount,
                assignment: executionPlan.request.assignment,
                feeRate: executionPlan.request.feeRate,
                minConfirmations: executionPlan.request.minConfirmations,
                transportEndpointCount: executionPlan.request.transportEndpoints.length,
                hasWitnessData: Boolean(executionPlan.request.witnessData),
              }
            : undefined,
      });

      const result = await executeWithdrawPlan(executionPlan);
      setTxResult(result.txResult);
      setPaymentProtocol(result.paymentProtocol);

      if (result.status === "pending") {
        setPaymentHash(result.paymentHash);
        setPaymentStatus("pending");
        setIsPollingStatus(true);
        return;
      }

      if (result.status === "swap-funded") {
        setFundedSwapId(result.swapId);
        setPaymentStatus("swap-funded");
        setIsConfirming(false);
        isSendingRef.current = false;
        scheduleBalanceRefresh(result.refetchDelayMs);
        return;
      }

      setPaymentStatus("confirmed");
      setIsConfirming(false);
      isSendingRef.current = false;
      toast({
        title: result.successTitle,
        description: result.successDescription,
      });
      scheduleBalanceRefresh(result.refetchDelayMs);
    } catch (err: unknown) {
      log.error("Payment error:", err);
      const errObj = err as Record<string, unknown> | undefined;
      const errData = (errObj && typeof errObj === "object" ? errObj.data : undefined) as
        Record<string, unknown> | undefined;
      // Raw engine text: matched to recognise error cases, never rendered.
      const baseMsg =
        (errData?.error as string | undefined) ??
        (errData?.message as string | undefined) ??
        getErrorMessage(err, "Payment failed");

      const apiAmbiguous =
        err instanceof backgroundApi.BackgroundApiError &&
        (err.code === "PAYMENT_AMBIGUOUS" ||
          (typeof err.data.data === "object" &&
            err.data.data !== null &&
            (err.data.data as { ambiguous?: unknown }).ambiguous === true));
      const ambiguous =
        (err instanceof LightningNwcPaymentOutcomeError && err.ambiguous) || apiAmbiguous;

      setIsConfirming(false);
      if (ambiguous && lightningNwcSelected) {
        ambiguousDestinationRef.current = resolvedDestination || destination;
        setOutcomeUnresolved(true);
        setPaymentStatus("pending");
        setShowConfirmation(false);
        setValidationError(
          "Error: Lightning payment outcome is unknown. Do not retry; check Activity or the connected wallet first.",
        );
        toast({
          title: "Payment status unknown",
          description: "Do not retry this invoice until you verify its status in Activity.",
          variant: "destructive",
        });
        return;
      }
      isSendingRef.current = false;

      // The background's verdict had the wallet's own transfer list to consult;
      // a failure without one never dispatched or came from a rail without the
      // evidence machinery, and only locks if the message proves broadcast.
      const relayed = (errData?.data as { transferError?: unknown } | undefined)?.transferError as
        | {
            classification?: { retryability?: "safe" | "unsafe" | "unknown"; category?: string };
            assessment?: TransferSubmissionAssessment | null;
            decision?: RecoveryDecision;
          }
        | undefined;
      const classification = classifyTransferError(err);
      const category = relayed?.classification?.category ?? classification.category;
      const decision: RecoveryDecision | null =
        relayed?.decision ??
        (classification.retryability === "unknown" ? null : decideRecovery(classification, null));

      // A transfer that may be on the wire must never be offered a re-send —
      // including via the create-UTXOs prompt, whose whole purpose is to bounce
      // the user straight back into the same send.
      if (decision && !decision.allowsResend) {
        // "inspect" means the transfer may be on the wire; the background holds
        // the authoritative block, this flag only mirrors it for this screen.
        if (decision.action === "inspect") setOutcomeUnresolved(true);
        setPaymentStatus(decision.action === "inspect" ? "pending" : "failed");
        setShowConfirmation(false);
        const copy = transferErrorCopy(category, decision);
        setValidationError(copy.detail);
        toast({
          title: copy.title,
          description: copy.detail,
          variant: "destructive",
        });
        return;
      }

      // RGB on-chain sends need a free colorable UTXO to hold the asset change.
      // Reached only once the failure is established as pre-broadcast, so the
      // retry this prompt leads to cannot duplicate a payment.
      if (isNoColorableUtxosError(err) || isNoColorableUtxosError(baseMsg)) {
        setShowCreateUtxosModal(true);
        return;
      }

      setPaymentStatus("failed");
      setShowConfirmation(false);
      if (decision) {
        const copy = transferErrorCopy(category, decision);
        setValidationError(copy.detail);
        toast({
          title: copy.title,
          description: copy.detail,
          variant: "destructive",
        });
      } else {
        // No verdict and no classification: surface the actual reason so the
        // user can correct the input. `baseMsg` itself stays raw (matched
        // above for classification) — translate only for display, from the
        // same string so the shown text and the classified text never drift.
        const displayMsg =
          (addressType === "rgb" ? rgbInvoiceRefusalCopy(baseMsg) : null) ??
          translateError(baseMsg, "Payment failed");
        setValidationError(t("errors.paymentFailedWithMessage", { message: displayMsg }));
        toast({
          title: "Payment failed",
          description: displayMsg,
          variant: "destructive",
        });
      }
    }
  }, [
    addressType,
    destination,
    resolvedDestination,
    arkadeIntentsQuote,
    arkadeLnurlInvoice,
    makerSubmarine,
    decodedLnInvoice,
    decodedRgbInvoice,
    selectedAssetId,
    amount,
    feeRate,
    feeRates,
    customFeeRate,
    allAssets,
    toast,
    selectedRouteSummary,
    lightningNwcSelected,
    witnessAmountSat,
    donation,
    lnurlPayData,
    firstConnectedProtocol,
    scheduleBalanceRefresh,
    setResolvedDestination,
    setDecodedLnInvoice,
    setValidationError,
    t,
    translateError,
    liquidSendMax,
  ]);

  // An ambiguous attempt blocks only that exact destination. Pasting a new
  // invoice starts a distinct user action; reset the local guard and id.
  useEffect(() => {
    const ambiguousDestination = ambiguousDestinationRef.current;
    if (!ambiguousDestination || ambiguousDestination === destination) return;
    ambiguousDestinationRef.current = null;
    lightningRequestRef.current = null;
    isSendingRef.current = false;
  }, [destination]);

  // ---------------------------------------------------------------------------
  // Poll payment status for lightning
  // ---------------------------------------------------------------------------

  // Still in flight or unknowable, so re-sending could pay the same invoice
  // twice; keep the send blocked until the destination changes.
  const settleUnresolvedPayment = (message: string) => {
    setIsPollingStatus(false);
    setIsConfirming(false);
    isSendingRef.current = false;
    setPaymentStatus("pending");
    ambiguousDestinationRef.current = resolvedDestination || destination;
    setOutcomeUnresolved(true);
    setValidationError(message);
    setShowConfirmation(false);
  };

  useBoundedPolling({
    enabled: isPollingStatus && !!paymentHash,
    intervalMs: 3000,
    // Lightning sends can keep retrying routes for minutes before settling.
    maxAttempts: 60,
    startImmediately: true,
    task: async () => {
      if (!paymentHash) return "stop";

      try {
        const status = await backgroundApi.getPaymentStatus(paymentHash, paymentProtocol);
        const normalizedStatus = normalizePaymentLifecycleStatus(status?.status);

        if (normalizedStatus === "confirmed") {
          setPaymentStatus("confirmed");
          setIsPollingStatus(false);
          setIsConfirming(false);
          isSendingRef.current = false;
          toast({
            title: "Payment successful",
            description: "Lightning payment completed!",
          });
          scheduleBalanceRefresh(1000);
          return "stop";
        }

        if (normalizedStatus === "failed") {
          setPaymentStatus("failed");
          setIsPollingStatus(false);
          setIsConfirming(false);
          isSendingRef.current = false;
          setShowConfirmation(false);
          setValidationError("Payment failed. Please try again.");
          return "stop";
        }

        if (normalizedStatus === "unknown") {
          settleUnresolvedPayment(
            "Lightning payment outcome is unknown. Check Activity before taking any further action.",
          );
          return "stop";
        }
      } catch {
        // ignore poll errors
      }

      return "continue";
    },
    onTimeout: () => {
      settleUnresolvedPayment(
        "Payment is still pending after 3 minutes. It may still complete; check Activity before paying again.",
      );
    },
  });

  // ---------------------------------------------------------------------------
  // Reset
  // ---------------------------------------------------------------------------

  const handleReset = () => {
    // Reset execution state
    setShowConfirmation(false);
    setIsConfirming(false);
    setOutcomeUnresolved(false);
    isSendingRef.current = false;
    lightningRequestRef.current = null;
    ambiguousDestinationRef.current = null;
    setPaymentStatus(null);
    setPaymentHash(null);
    setPaymentProtocol(undefined);
    setFundedSwapId(null);
    setIsPollingStatus(false);
    setTxResult(null);
    setShowCreateUtxosModal(false);

    // Reset form state via parent
    setAmount("");
    setSelectedAssetId(BTC_ASSET_ID);
    setDonation(false);

    // Reset destination state via parent
    clearDestination();
  };

  return {
    showConfirmation,
    setShowConfirmation,
    isConfirming,
    paymentStatus,
    paymentHash,
    setPaymentHash,
    isPollingStatus,
    txResult,
    paymentProtocol,
    fundedSwapId,
    handleConfirmSend,
    handleReset,
    showCreateUtxosModal,
    closeCreateUtxosModal: () => setShowCreateUtxosModal(false),
    outcomeUnresolved,
  };
}
