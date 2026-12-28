import { useTranslation } from "react-i18next";
import { BottomSheet } from "@/components/shared/BottomSheet";
import { RgbReceiveProgress } from "./RgbReceiveProgress";
import { RgbInvoiceQr } from "./RgbInvoiceQr";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Icon, RgbNetworkIcon } from "kaleido-ui";
import * as api from "@/lib/runtime/background-api-protocol";
import {
  canShareRgbRequest,
  isOperationExpiredError,
  isTerminalRgbRequest,
  pickAutoStartRgbRequest,
  rgbRequestAmountInput,
  type RgbReceiveRequest,
  type RgbRequestsView,
} from "@/lib/transfers/rgb-requests";
import { usePolling } from "@/hooks/use-polling";
import { useWalletStore } from "@/store/wallet-store";
import { confirmAction } from "@/lib/confirm-action";
import { usdtRgbContractId } from "@/lib/assets/known-assets";
import { RgbAssetIdentity } from "./RgbAssetIdentity";
import { UsdtContractNote } from "./UsdtContractNote";
import { explorerTxUrl } from "@/lib/explorer";
import { rgbReceiveNetworkLabel } from "@/lib/transfers/rgb-receive-progress";
import type { WalletAccountNetwork } from "@/lib/wallet/networks";

const labels: Record<RgbReceiveRequest["status"], string> = {
  waiting: "Waiting for sender",
  incoming: "Payment detected · awaiting confirmation",
  received: "Received · available",
  expired: "Expired · release allocation to close",
  cancelled: "Cancelled",
  failed: "Failed",
  unknown: "Status unavailable · refresh before sharing",
};
/** A waiting request a BFA mint paid names the bridge it waits for. */
function statusLabel(r: RgbReceiveRequest, bridgeLabel: string): string {
  if (isOperationExpiredError(r.refreshError)) return "Payment attempt expired";
  return r.status === "waiting" && r.receivePhase === "bridge" ? bridgeLabel : labels[r.status];
}
function amountLabel(r: RgbReceiveRequest) {
  return r.amount === null
    ? "Any amount"
    : `${rgbRequestAmountInput(r) || r.amount} ${r.ticker ?? "base units"}`;
}
function formatRemainingTime(expiresAt: number | null, nowMs: number): string | null {
  if (expiresAt === null) return null;
  const sec = Math.floor(expiresAt - nowMs / 1000);
  if (sec <= 0) return "Expired";
  const hours = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const remSec = sec % 60;
  if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h`;
  if (hours >= 1) return `${hours}h ${String(mins).padStart(2, "0")}m`;
  return `${mins}m ${String(remSec).padStart(2, "0")}s`;
}
/** Keeps rgb-lib's reason: the generic hint alone cannot be diagnosed. */
function errorHint(error: unknown): string {
  const message = (error instanceof Error ? error.message : String(error)).trim();
  if (/esplora|electrum|indexer/i.test(message) && !/proxy|transport|consignment/i.test(message))
    return `Bitcoin indexer unavailable. Check the network and indexer in RGB settings and retry. (${message})`;
  if (/proxy|transport|consignment/i.test(message)) {
    const detail = message.replace(/^RGB transport or consignment validation failed\.?\s*/i, "");
    return `RGB transport or consignment validation failed.${detail ? ` ${detail}` : ""} Check the proxy in RGB settings and retry.`;
  }
  return message || "Could not refresh RGB state. Check the connection and retry.";
}

/** Persistent receive inbox. QR sharing always depends on a fresh wallet status. */
export function RgbReceiveRequests({
  children,
  currentInvoice = "",
  assetId,
  outpoint,
  compactSlot = false,
  receiveOnly = false,
  onNew,
  onCustomize,
  onQuickAmount,
  onQuickOptions,
  hideQuickAmount = false,
  expirySeconds = 86_400,
  minConfirmations = 3,
  quota = 1,
  amountPolicy = "Whatever",
  onBackChange,
  autoStart = false,
  onAutoCreate,
  onAutoStartHandled,
}: {
  onBackChange?: (handler: (() => void) | null) => void;
  /** Once the requests load: open an open any-asset request, else ask for a new one. */
  autoStart?: boolean;
  onAutoCreate?: () => void;
  onAutoStartHandled?: () => void;
  receiveOnly?: boolean;
  onNew?: () => void;
  /** Open the invoice form pre-seeded from the currently viewed request. */
  onCustomize?: (request: RgbReceiveRequest) => void;
  /** Replace an unused active invoice with a new amount directly from the QR card. */
  onQuickAmount?: (request: RgbReceiveRequest, nextAmount: string) => void;
  /** Update expiry / minConfirmations / quota / policy directly from the QR card. */
  onQuickOptions?: (
    request: RgbReceiveRequest,
    next: {
      expirySeconds: number;
      minConfirmations: number;
      quota?: number;
      amountPolicy?: "Whatever" | "Exact" | "AtLeast";
    },
  ) => void;
  /** Hide inline amount editor for non-fungible collectibles (UDA). */
  hideQuickAmount?: boolean;
  expirySeconds?: number;
  minConfirmations?: number;
  quota?: number;
  amountPolicy?: "Whatever" | "Exact" | "AtLeast";
  children?: ReactNode;
  currentInvoice?: string;
  assetId?: string;
  outpoint?: string;
  /** Compact sheet mode for a reserved UTXO: hides duplicate headers, shows active requests first with direct Cancel/QR actions. */
  compactSlot?: boolean;
}) {
  const { t } = useTranslation();
  const connected = useWalletStore((s) => s.accounts.RGB_L1.connected);
  const network = useWalletStore((s) => s.accounts.RGB_L1.network);
  const setCurrentView = useWalletStore((s) => s.setCurrentView);
  const setSelectedAssetId = useWalletStore((s) => s.setSelectedAssetId);
  const selectedRef = useRef<string | undefined>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);
  const [view, setView] = useState<RgbRequestsView | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const generation = useRef(0);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const selectionRevision = useRef(0);
  const attemptedRevision = useRef(-1);
  const [verifiedRevision, setVerifiedRevision] = useState(-1);
  const [selectionVersion, setSelectionVersion] = useState(0);
  const selectRequest = (recipientId: string) => {
    selectionRevision.current += 1;
    setSelectionVersion(selectionRevision.current);
    setSelected(recipientId);
    selectedRef.current = recipientId;
    setVerifiedRevision(-1);
    setCopied("");
    setCreating(false);
  };
  const [creating, setCreating] = useState(false);
  const [archived, setArchived] = useState(false);
  const [showClosedInSlot, setShowClosedInSlot] = useState(false);
  const [copied, setCopied] = useState("");
  const [quickAmount, setQuickAmount] = useState("");
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [draftExpiry, setDraftExpiry] = useState(expirySeconds);
  const [draftMinConf, setDraftMinConf] = useState(minConfirmations);
  const [draftQuota, setDraftQuota] = useState(quota);
  const [draftPolicy, setDraftPolicy] = useState<"Whatever" | "Exact" | "AtLeast">(amountPolicy);
  const [now, setNow] = useState(() => Date.now());
  const [started, setStarted] = useState<number | null>(null);
  const refresh = useCallback(
    async (sync = true, silent = false) => {
      if (inFlight.current || !connected) return;
      const token = generation.current;
      const revision = selectionRevision.current;
      if (sync && !silent) {
        attemptedRevision.current = revision;
        setVerifiedRevision(-1);
      }
      inFlight.current = true;
      if (!silent) {
        setBusy(true);
        setStarted(Date.now());
      }
      try {
        const next = await api.listRgbReceiveRequests(sync, selectedRef.current);
        if (token !== generation.current) return;
        setView(next);
        if (sync && revision === selectionRevision.current) setVerifiedRevision(revision);
        setError("");
      } catch (err) {
        // A failed background poll keeps the verified QR on screen; only an explicit refresh reports it.
        if (token === generation.current && !silent) setError(errorHint(err));
      } finally {
        inFlight.current = false;
        if (token === generation.current && !silent) {
          setBusy(false);
          setStarted(null);
        }
      }
    },
    [connected],
  );
  useEffect(() => {
    const token = ++generation.current;
    setView(null);
    setSelected(null);
    selectedRef.current = undefined;
    selectionRevision.current += 1;
    setVerifiedRevision(-1);
    setError("");
    setCreating(false);
    void refresh(false);
    return () => {
      generation.current = token + 1;
    };
  }, [network, connected, refresh]);
  useEffect(() => {
    if (currentInvoice) setCreating(false);
    void refresh(false);
  }, [currentInvoice, refresh]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  usePolling(() => refresh(true, true), 10_000, connected);
  const current = view?.requests.find((r) => r.invoice === currentInvoice);
  const request = view?.requests.find((r) => r.recipientId === selected);
  const isUsdt =
    Boolean(request?.assetId) && request?.assetId === usdtRgbContractId(view?.network ?? network);
  useEffect(() => {
    if (current && !selected) selectRequest(current.recipientId);
    // Only automatic selection of a newly generated request belongs here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.recipientId]);
  useEffect(() => {
    if (selected && !busy && attemptedRevision.current < selectionVersion) void refresh(true);
  }, [selected, selectionVersion, busy, refresh]);
  const fresh =
    Boolean(selected && request?.recipientId === selected) &&
    verifiedRevision === selectionRevision.current &&
    !busy &&
    !error &&
    !request?.refreshError;
  const scopedRequests =
    view?.requests.filter(
      (r) =>
        (!assetId || !r.assetId || r.assetId === assetId) &&
        (!outpoint || r.receiveOutpoint === outpoint),
    ) ?? [];
  const requests = scopedRequests.filter((r) =>
    receiveOnly ? !r.archived && canShareRgbRequest(r, now / 1000) : r.archived === archived,
  );
  const activeSlotRequests = compactSlot
    ? scopedRequests.filter(
        (r) =>
          !r.archived &&
          (r.status === "waiting" || r.status === "expired" || r.status === "incoming"),
      )
    : [];
  const closedSlotRequests = compactSlot
    ? scopedRequests.filter(
        (r) => r.status === "cancelled" || r.status === "failed" || r.status === "received",
      )
    : [];
  // One-tap receive: an unused healthy request for any asset is as good as a new one.
  // Skip requests with a refresh error (e.g. OperationExpired) so a stuck request is never reopened.
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!autoStart || autoStarted.current || !view || currentInvoice) return;
    autoStarted.current = true;
    const open = pickAutoStartRgbRequest(requests);
    if (open) selectRequest(open.recipientId);
    else onAutoCreate?.();
    onAutoStartHandled?.();
    // Runs once per quick receive, when the first list arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart, view, currentInvoice]);
  const showingForm =
    creating ||
    // Nothing to pick from: go straight to a new request instead of an empty list.
    (!currentInvoice &&
      view &&
      !archived &&
      (receiveOnly
        ? Boolean(children) && !error && requests.length === 0
        : scopedRequests.length === 0));
  useEffect(() => {
    if (selected || creating) heading.current?.focus();
  }, [selected, creating]);
  const backToRequests = useCallback(() => {
    setSelected(null);
    selectedRef.current = undefined;
    setCreating(false);
    // Current invoice auto-selection only runs when the invoice changes.
    requestAnimationFrame(() => heading.current?.focus());
  }, []);
  const newRequest = () => {
    setSelected(null);
    selectedRef.current = undefined;
    setCreating(true);
    onNew?.();
  };
  const customizeRequest = (req: RgbReceiveRequest) => {
    setSelected(null);
    selectedRef.current = undefined;
    setCreating(true);
    if (onCustomize) onCustomize(req);
    else onNew?.();
  };
  const requestAmountInput = request ? rgbRequestAmountInput(request) : "";
  useEffect(() => {
    setQuickAmount(requestAmountInput);
  }, [request?.recipientId, requestAmountInput]);

  const applyQuickAmount = async () => {
    if (!request || !onQuickAmount || inFlight.current) return;
    const trimmed = quickAmount.trim();
    if (trimmed === rgbRequestAmountInput(request)) return;
    if (trimmed !== "" && (!/^\d*(\.\d*)?$/.test(trimmed) || Number(trimmed) <= 0)) {
      setError("Enter a valid positive amount, or leave blank for any amount.");
      return;
    }
    const used = (request.payments ?? []).filter(
      (p) => p.status === "incoming" || p.status === "received",
    ).length;
    // Free the UTXO slot of an unused blinded request before regenerating so
    // changing the amount inline never leaks an extra UTXO slot.
    if (!request.witness && used === 0 && view) {
      inFlight.current = true;
      setBusy(true);
      try {
        await api.updateRgbReceiveRequest(view.scope, request.recipientId, "cancel");
      } catch (err) {
        setError(errorHint(err));
        inFlight.current = false;
        setBusy(false);
        return;
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    }
    setSelected(null);
    selectedRef.current = undefined;
    setCreating(false);
    onQuickAmount(request, trimmed);
  };

  const applyQuickOptions = async () => {
    if (!request || !onQuickOptions || inFlight.current) return;
    const used = (request.payments ?? []).filter(
      (p) => p.status === "incoming" || p.status === "received",
    ).length;
    if (!request.witness && used === 0 && view) {
      inFlight.current = true;
      setBusy(true);
      try {
        await api.updateRgbReceiveRequest(view.scope, request.recipientId, "cancel");
      } catch (err) {
        setError(errorHint(err));
        inFlight.current = false;
        setBusy(false);
        return;
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    }
    setOptionsOpen(false);
    setSelected(null);
    selectedRef.current = undefined;
    setCreating(false);
    onQuickOptions(request, {
      expirySeconds: draftExpiry,
      minConfirmations: draftMinConf,
      quota: draftQuota,
      amountPolicy: draftPolicy,
    });
  };

  const copy = useCallback(async () => {
    if (!fresh || !request?.invoice || !canShareRgbRequest(request, Date.now() / 1000)) return;
    try {
      await navigator.clipboard.writeText(request.invoice);
      setCopied(request.invoice);
    } catch {
      setError("Could not copy the invoice.");
    }
  }, [fresh, request]);
  const update = async (
    r: RgbReceiveRequest,
    operation: "cancel" | "archive" | "restore" | "delete",
  ) => {
    if (!view || inFlight.current) return;
    const scope = view.scope;
    if (
      operation === "cancel" &&
      !(await confirmAction(
        "The invoice stops working and anyone paying it will fail. Its reserved receiving UTXO is freed. A payment already in progress cannot be cancelled.",
        {
          title: "Cancel this request?",
          confirmLabel: "Cancel request",
          keepLabel: "Keep request",
        },
      ))
    )
      return;
    if (
      operation === "delete" &&
      !(await confirmAction(
        "Permanently delete this failed request from the RGB wallet? Its local history will be removed. Archiving keeps the record instead.",
        { title: "Delete failed request", confirmLabel: "Delete permanently" },
      ))
    )
      return;
    if (inFlight.current) return;
    const token = generation.current;
    inFlight.current = true;
    setBusy(true);
    setStarted(Date.now());
    try {
      const next = await api.updateRgbReceiveRequest(scope, r.recipientId, operation);
      if (token === generation.current) {
        setView(next);
        setError("");
        if (receiveOnly || operation !== "cancel") {
          setSelected(null);
          selectedRef.current = undefined;
          requestAnimationFrame(() => heading.current?.focus());
        }
      }
    } catch (err) {
      if (token === generation.current) setError(errorHint(err));
    } finally {
      inFlight.current = false;
      if (token === generation.current) {
        setBusy(false);
        setStarted(null);
      }
    }
  };
  const detail = request && !creating;
  const progressing = detail && (request.status === "incoming" || request.status === "received");
  const hasDetail = Boolean(detail);
  useEffect(() => {
    onBackChange?.(hasDetail || creating ? backToRequests : null);
    return () => onBackChange?.(null);
  }, [onBackChange, hasDetail, creating, backToRequests]);
  const refreshButton = (extra = "") => (
    <button
      type="button"
      aria-label="Refresh status"
      title="Refresh status"
      disabled={busy}
      onClick={() => void refresh(true)}
      className={`flex size-11 shrink-0 items-center justify-center rounded-full bg-white/5 text-white/80 hover:bg-white/10 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary ${extra}`}
    >
      <Icon
        name="autorenew"
        className={`text-icon-md ${busy ? "animate-spin motion-reduce:animate-none" : ""}`}
      />
    </button>
  );
  if (!connected) return <>{children}</>;
  const shareable = request && canShareRgbRequest(request, now / 1000);
  const operationExpired = Boolean(request && isOperationExpiredError(request.refreshError));
  const activeRemaining = request ? formatRemainingTime(request.expiresAt, now) : null;
  const activeQuota = request?.quota ?? 1;
  const activePayments = request?.payments ?? [];
  const activeUsed = activePayments.filter(
    (p) => p.status === "incoming" || p.status === "received",
  ).length;
  // Under a page header (Receive RGB) or compact UTXO sheet, avoid the empty outer row:
  // - Creating a new invoice needs no refresh bar at all.
  // - List view places a compact refresh button inline with the section header.
  const inlineRefresh = Boolean(detail && onBackChange);
  const hideOuterHeader =
    inlineRefresh ||
    (compactSlot && !detail && !creating) ||
    Boolean(onBackChange && (showingForm || !detail));
  return (
    <section className="space-y-3" data-testid="rgb-receive-requests">
      {!hideOuterHeader && (
        <div className="flex items-center justify-between gap-3">
          {(detail || creating) && !onBackChange ? (
            <button
              type="button"
              onClick={backToRequests}
              className="flex min-h-11 items-center gap-2 rounded-lg text-sm text-white/80 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
            >
              <Icon name="arrow_back" className="text-icon-sm" />
              RGB requests
            </button>
          ) : onBackChange ? (
            // The page header already names the receive; keep a focus target.
            <h2 ref={heading} tabIndex={-1} className="sr-only">
              RGB requests
            </h2>
          ) : (
            <h2
              ref={heading}
              tabIndex={-1}
              className="flex items-center gap-2 text-base font-semibold outline-none"
            >
              <RgbNetworkIcon className="size-6" alt="" />
              RGB requests
            </h2>
          )}
          {refreshButton()}
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="rounded-xl border border-warning/30 bg-warning/5 p-3 text-sm text-warning break-words"
        >
          {error}
        </div>
      )}
      {!error && view?.refreshFailures?.length ? (
        <div
          role="status"
          data-testid="rgb-refresh-failures"
          className="rounded-xl border border-warning/30 bg-warning/5 p-3 text-xs text-warning break-words space-y-1"
        >
          <p>Some RGB transfers could not be refreshed. Other requests are up to date.</p>
          {view.refreshFailures.map((failure) => (
            <p key={failure}>{failure}</p>
          ))}
        </div>
      ) : null}
      {detail ? (
        <div className="space-y-4" data-testid="rgb-saved-request">
          {progressing ? (
            <RgbReceiveProgress
              request={request}
              network={view?.network ?? network}
              headingRef={heading}
              stale={Boolean(error || request.refreshError)}
              actions={onBackChange ? refreshButton() : undefined}
              lastSyncedAt={view?.lastSyncedAt ?? null}
            />
          ) : (
            <div className="relative rounded-2xl border border-white/10 bg-white/[0.03] p-4 space-y-4">
              {inlineRefresh && refreshButton("absolute right-2 top-2")}
              <div className={`text-center space-y-2 ${inlineRefresh ? "px-10" : ""}`}>
                <p className="text-sm text-white/70">
                  {request.amount === null
                    ? (request.ticker ?? (request.assetId ? "RGB asset" : "New RGB asset"))
                    : `RGB · ${rgbReceiveNetworkLabel(view?.network ?? network)}`}
                  {!isUsdt && (
                    <>
                      {" · "}
                      <span>
                        {request.witness ? t("rgbUx.witnessMode") : t("rgbUx.blindedLabel")}
                      </span>
                    </>
                  )}
                </p>
                <h2
                  ref={heading}
                  tabIndex={-1}
                  className="break-words text-2xl font-semibold tracking-tight outline-none"
                >
                  {amountLabel(request)}
                </h2>
                <p
                  role="status"
                  className={`flex items-center justify-center gap-2 text-sm ${
                    request.status === "received"
                      ? "text-success"
                      : operationExpired
                        ? "text-warning"
                        : "text-white/80"
                  }`}
                >
                  <Icon
                    name={
                      request.status === "received"
                        ? "check_circle"
                        : request.status === "incoming"
                          ? "autorenew"
                          : "info"
                    }
                    className="text-icon-sm shrink-0"
                  />
                  {statusLabel(request, t("rgbPhase.checkingBridge"))}
                </p>
                {(activeRemaining || activeQuota > 1) && (
                  <div className="flex items-center justify-center gap-2 text-xs">
                    {activeQuota > 1 && (
                      <span
                        data-testid="rgb-request-quota"
                        className="rounded-full bg-primary/15 px-2 py-0.5 font-semibold tabular-nums text-primary"
                      >
                        {activeUsed} of {activeQuota} used
                      </span>
                    )}
                    {activeRemaining && (
                      <span
                        data-testid="rgb-request-countdown"
                        className={`font-semibold tabular-nums ${
                          activeRemaining === "Expired" ? "text-danger" : "text-primary"
                        }`}
                      >
                        {activeRemaining === "Expired"
                          ? "Expired"
                          : `Expires in ${activeRemaining}`}
                      </span>
                    )}
                  </div>
                )}
              </div>
              {shareable ? (
                <>
                  <div className="flex min-h-56 items-center justify-center">
                    {fresh ? (
                      <div
                        data-testid="rgb-request-qr"
                        className="w-fit max-w-full rounded-2xl bg-white p-4 [&_svg]:max-w-full"
                      >
                        <RgbInvoiceQr
                          invoice={request.invoice!}
                          assetId={request.assetId}
                          network={view?.network ?? network}
                        />
                      </div>
                    ) : operationExpired ? (
                      <div
                        role="alert"
                        data-testid="rgb-operation-expired"
                        className="flex min-h-56 w-full flex-col items-center justify-center gap-3 rounded-2xl border border-warning/25 bg-warning/10 px-4 py-5 text-center text-sm text-warning"
                      >
                        <Icon name="schedule" className="text-icon-lg" />
                        <p className="leading-relaxed">
                          This payment attempt expired. Create a new invoice and ask the sender to
                          pay again.
                        </p>
                        {(children || onNew) && (
                          <Button
                            size="sm"
                            variant="cta"
                            data-testid="rgb-operation-expired-new-invoice"
                            onClick={newRequest}
                          >
                            New invoice
                          </Button>
                        )}
                      </div>
                    ) : (
                      <div
                        role="status"
                        className="flex min-h-56 w-full flex-col items-center justify-center gap-3 rounded-2xl bg-white/5 px-4 text-center text-sm text-white/75"
                      >
                        <Icon
                          name={error || request.refreshError ? "info" : "autorenew"}
                          className={`text-icon-lg ${error || request.refreshError ? "" : "animate-spin motion-reduce:animate-none"}`}
                        />
                        {error
                          ? "Refresh status"
                          : request.refreshError
                            ? request.refreshError
                            : "Synchronization in progress"}
                      </div>
                    )}
                  </div>
                  {fresh && onQuickAmount && request.assetId && !hideQuickAmount && (
                    <div
                      data-testid="rgb-request-quick-amount"
                      className="flex items-center gap-1.5"
                    >
                      <div className="relative flex-1">
                        <input
                          type="text"
                          inputMode="decimal"
                          value={quickAmount}
                          onChange={(event) => setQuickAmount(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") void applyQuickAmount();
                          }}
                          placeholder={`Optional amount (${request.ticker ?? "units"})`}
                          aria-label="Set invoice amount"
                          className="w-full rounded-xl border border-white/15 bg-white/[0.06] px-3 py-2 pr-14 font-mono text-xs text-white placeholder:text-white/40 focus:border-primary focus:outline-none"
                        />
                        {request.ticker && (
                          <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xxs font-bold text-white/45">
                            {request.ticker}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={busy || quickAmount.trim() === rgbRequestAmountInput(request)}
                        onClick={() => void applyQuickAmount()}
                        className="shrink-0 rounded-xl bg-white/10 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-white/15 disabled:opacity-40"
                      >
                        Apply
                      </button>
                    </div>
                  )}
                  {fresh && request.invoice && (
                    <button
                      type="button"
                      onClick={() => void copy()}
                      data-testid="rgb-request-invoice-preview"
                      className="w-full rounded-xl border border-white/10 bg-black/25 px-3 py-2 text-left font-mono text-xs text-white/70 transition-colors hover:border-primary/40 hover:text-white"
                    >
                      <span className="block truncate">{request.invoice}</span>
                    </button>
                  )}
                  {isUsdt && request.assetId && <UsdtContractNote contractId={request.assetId} />}
                  {request.witness && !isUsdt && (
                    <p
                      role="note"
                      data-testid="rgb-request-witness-note"
                      className="rounded-xl bg-warning/10 p-3 text-xs leading-relaxed text-warning"
                    >
                      Witness invoice: sender creates the output (less private than blinded).
                    </p>
                  )}
                  {fresh && onQuickOptions && (
                    <button
                      type="button"
                      data-testid="rgb-request-options-trigger"
                      onClick={() => {
                        setDraftExpiry(expirySeconds);
                        setDraftMinConf(
                          request.minConfirmations > 0
                            ? request.minConfirmations
                            : minConfirmations,
                        );
                        setDraftQuota(request.quota ?? quota);
                        setDraftPolicy(amountPolicy);
                        setOptionsOpen(true);
                      }}
                      className="flex w-full items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-xs text-white/75 transition-colors hover:bg-white/[0.06]"
                    >
                      <span>
                        {request.minConfirmations > 0 ? request.minConfirmations : minConfirmations}{" "}
                        conf. · {activeQuota}×
                      </span>
                      <span className="font-semibold text-primary">Options ▸</span>
                    </button>
                  )}
                  <Button className="w-full min-h-12" disabled={!fresh} onClick={() => void copy()}>
                    <Icon name="content_copy" className="mr-2 text-icon-sm" />
                    {copied === request.invoice ? "Copied" : "Copy invoice"}
                  </Button>
                  {activeQuota > 1 && activePayments.length > 0 && (
                    <div
                      data-testid="rgb-request-payments"
                      className="space-y-1.5 border-t border-white/10 pt-3 text-left text-xs"
                    >
                      <p className="text-xxs font-bold uppercase tracking-wider text-white/50">
                        Payments ({activeUsed}/{activeQuota})
                      </p>
                      {activePayments.map((payment, idx) => (
                        <div
                          key={payment.batchTransferIdx ?? idx}
                          className="flex items-center justify-between rounded-xl bg-white/[0.04] px-2.5 py-1.5"
                        >
                          <span className="font-semibold text-white">
                            {payment.receivedAmount ?? "—"} {request.ticker ?? ""}
                          </span>
                          <span className="text-xxs text-white/70">{labels[payment.status]}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {children && (
                    <Button
                      variant="outline"
                      data-testid="rgb-customize-invoice"
                      className="h-auto min-h-11 w-full whitespace-normal border-white/15 bg-white/5 py-2 text-white hover:bg-white/10"
                      onClick={() => customizeRequest(request)}
                    >
                      <Icon name="tune" className="mr-2 shrink-0 text-icon-sm" />
                      <span>{t("rgbUx.customizeInvoice")}</span>
                    </Button>
                  )}
                  <span role="status" className="sr-only">
                    {copied === request.invoice ? "Copied" : ""}
                  </span>
                </>
              ) : !request.invoice ? (
                <p className="text-sm text-white/75">
                  This older request has no saved invoice. Its original QR cannot be recovered here;
                  you can still track or cancel it.
                </p>
              ) : null}
            </div>
          )}
          <details className="rounded-xl border border-white/10 p-3">
            <summary className="cursor-pointer text-sm font-medium min-h-6">
              Request details
            </summary>
            <div className="pt-4 space-y-3 text-sm text-white/75">
              <p>
                <span>Requested amount</span>
                {" · "}
                {request.amount === null ? <span>Not specified</span> : amountLabel(request)}
              </p>
              {request.receivedAmount != null && request.precision === undefined && (
                <p>
                  <span>Received base units</span>
                  {" · "}
                  {request.receivedAmount}
                </p>
              )}
              <RgbAssetIdentity assetId={request.assetId} network={view?.network ?? network} />
              <p>
                {request.witness ? "Witness" : "Blinded"} ·{" "}
                {request.minConfirmations > 0 ? (
                  request.minConfirmations
                ) : (
                  <span>Not available yet</span>
                )}{" "}
                <span>Minimum confirmations</span>
              </p>
              <p>
                {request.expiresAt
                  ? `Expires ${new Date(request.expiresAt * 1000).toLocaleString()}`
                  : "No recorded expiry"}
              </p>
              {request.txid && (
                <p className="break-all font-mono text-xs">
                  Transaction: {request.txid}
                  {(() => {
                    const href = explorerTxUrl(
                      "RGB-L1",
                      (view?.network ?? network) as WalletAccountNetwork,
                      request.txid,
                    );
                    return href ? (
                      <>
                        {" · "}
                        <a
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-primary underline"
                        >
                          View in explorer
                        </a>
                      </>
                    ) : null;
                  })()}
                </p>
              )}
              {!receiveOnly && (request.status === "failed" || request.status === "cancelled") && (
                <details>
                  <summary className="cursor-pointer">Advanced cleanup</summary>
                  <button
                    type="button"
                    disabled={busy}
                    className="mt-2 min-h-11 text-warning underline"
                    onClick={() => void update(request, "delete")}
                  >
                    Delete failed request permanently
                  </button>
                </details>
              )}
            </div>
          </details>
          {progressing && request.status === "received" && request.assetId && (
            <Button
              className="w-full min-h-12"
              onClick={() => {
                setSelectedAssetId(request.assetId!);
                setCurrentView("asset-detail");
              }}
            >
              View asset
            </Button>
          )}
          {progressing && (
            <Button
              variant={request.status === "received" && request.assetId ? "ghost" : "default"}
              className="w-full min-h-12"
              onClick={() => setCurrentView("dashboard")}
            >
              Back to wallet
            </Button>
          )}
          <div className="flex flex-wrap gap-3">
            {(request.status === "waiting" || request.status === "expired") && (
              <button
                type="button"
                disabled={busy}
                className="min-h-11 rounded-lg px-3 text-sm text-white/75 hover:bg-white/5 disabled:opacity-50"
                onClick={() => void update(request, "cancel")}
              >
                Cancel request
              </button>
            )}
            {!receiveOnly && isTerminalRgbRequest(request.status) && (
              <Button
                size="sm"
                disabled={busy}
                onClick={() => void update(request, request.archived ? "restore" : "archive")}
              >
                {request.archived ? "Restore to history" : "Archive"}
              </Button>
            )}
            {children && !shareable && (
              <Button
                size="sm"
                variant={progressing ? "ghost" : "default"}
                className={progressing ? "w-full min-h-11 text-white/75" : undefined}
                disabled={busy}
                onClick={newRequest}
              >
                New request
              </Button>
            )}
          </div>
        </div>
      ) : showingForm ? (
        <div>
          <h2 ref={heading} tabIndex={-1} className="sr-only">
            New request
          </h2>
          {children}
        </div>
      ) : compactSlot ? (
        <div className="space-y-3">
          {!view && !error ? (
            <p role="status" className="text-xs text-white/60">
              Loading requests…
            </p>
          ) : activeSlotRequests.length === 0 ? (
            <p className="rounded-xl bg-white/[0.04] p-4 text-center text-xs text-white/60">
              No active invoices on this slot.
            </p>
          ) : (
            <div className="space-y-2">
              <p className="text-xxs font-bold uppercase tracking-wider text-warning/80">
                Active ({activeSlotRequests.length}) · locking this slot
              </p>
              {activeSlotRequests.map((r) => (
                <div
                  key={r.recipientId}
                  className="rounded-2xl border border-white/[0.08] bg-white/[0.04] p-3 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-white truncate">
                        {r.ticker ?? (r.assetId ? "RGB asset" : "Any RGB asset")} · {amountLabel(r)}
                      </p>
                      <p className="mt-0.5 text-xxs text-white/55">
                        {r.status === "expired"
                          ? "Expired"
                          : r.expiresAt !== null
                            ? `Expires in ${formatRemainingTime(r.expiresAt, now)}`
                            : statusLabel(r, t("rgbPhase.checkingBridge"))}
                      </p>
                    </div>
                    <span className="rounded-full bg-white/8 px-2 py-0.5 text-xxs font-semibold text-white/70 shrink-0">
                      {r.witness ? t("rgbUx.witnessMode") : t("rgbUx.blindedLabel")}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => selectRequest(r.recipientId)}
                      className="rounded-xl bg-white/[0.08] py-1.5 text-xs font-semibold text-white transition-colors hover:bg-white/15"
                    >
                      Show QR
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void update(r, "cancel")}
                      className="rounded-xl bg-danger/15 py-1.5 text-xs font-semibold text-danger transition-colors hover:bg-danger/25 disabled:opacity-50"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {closedSlotRequests.length > 0 && (
            <div className="space-y-2 pt-1">
              <button
                type="button"
                onClick={() => setShowClosedInSlot((v) => !v)}
                className="w-full text-center text-xs text-white/45 hover:text-white/75"
              >
                {showClosedInSlot
                  ? "Hide closed requests"
                  : `Show ${closedSlotRequests.length} closed (cancelled / failed)`}
              </button>
              {showClosedInSlot && (
                <div className="space-y-1.5">
                  {closedSlotRequests.map((r) => (
                    <button
                      key={r.recipientId}
                      type="button"
                      onClick={() => selectRequest(r.recipientId)}
                      className="flex w-full items-center justify-between rounded-xl bg-white/[0.03] px-3 py-2 text-left text-xs text-white/55 hover:bg-white/[0.06]"
                    >
                      <span className="truncate">
                        {amountLabel(r)} · {statusLabel(r, t("rgbPhase.checkingBridge"))}
                      </span>
                      <Icon name="chevron_right" className="text-icon-sm shrink-0" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {onBackChange && (
            <h2 ref={heading} tabIndex={-1} className="sr-only">
              RGB requests
            </h2>
          )}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <p className="text-xs font-bold uppercase tracking-wider text-white/55 truncate">
                {receiveOnly ? "Unused requests" : archived ? "Archived requests" : "Your requests"}
              </p>
              {view && (
                <span className="rounded-full bg-white/8 px-2 py-0.5 text-xxs font-semibold tabular-nums text-white/65">
                  {requests.length}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {!receiveOnly && (
                <button
                  type="button"
                  aria-pressed={archived}
                  className="rounded-lg px-2 py-1 text-xs text-white/65 underline underline-offset-4 hover:text-white"
                  onClick={() => setArchived(!archived)}
                >
                  {archived ? "Show active history" : "Show archived"}
                </button>
              )}
              {onBackChange && (
                <button
                  type="button"
                  aria-label="Refresh status"
                  title="Refresh status"
                  disabled={busy}
                  onClick={() => void refresh(true)}
                  className="flex size-8 shrink-0 items-center justify-center rounded-full bg-white/[0.06] text-white/65 transition-colors hover:bg-white/12 hover:text-white disabled:opacity-50"
                >
                  <Icon
                    name="autorenew"
                    className={`text-icon-sm ${busy ? "animate-spin motion-reduce:animate-none" : ""}`}
                  />
                </button>
              )}
              {children && (
                <button
                  type="button"
                  onClick={newRequest}
                  className="inline-flex items-center gap-1 rounded-full bg-primary px-3 py-1.5 text-xs font-bold text-background transition-opacity hover:opacity-90"
                >
                  <Icon name="add" className="text-icon-xs" />
                  New request
                </button>
              )}
            </div>
          </div>
          {!view && !error ? (
            <p role="status" className="text-sm text-white/75">
              Loading requests…
            </p>
          ) : requests.length === 0 ? (
            <p className="rounded-xl bg-white/5 p-5 text-center text-sm text-white/75">
              {receiveOnly
                ? "No unused requests."
                : `No ${archived ? "archived" : "matching"} requests.`}
            </p>
          ) : (
            <ul className="space-y-2">
              {requests.map((r) => {
                const remaining =
                  r.status === "waiting" && r.expiresAt !== null
                    ? formatRemainingTime(r.expiresAt, now)
                    : null;
                const isExpired =
                  r.status === "expired" ||
                  remaining === "Expired" ||
                  isOperationExpiredError(r.refreshError);
                const accentBar =
                  r.status === "received"
                    ? "bg-success"
                    : r.status === "incoming"
                      ? "bg-warning"
                      : isExpired
                        ? "bg-danger/80"
                        : r.status === "waiting"
                          ? "bg-primary"
                          : "bg-white/20";
                const statusDot =
                  r.status === "received"
                    ? "bg-success"
                    : r.status === "incoming"
                      ? "bg-warning"
                      : isExpired
                        ? "bg-danger"
                        : r.status === "waiting"
                          ? "bg-primary"
                          : "bg-white/35";
                const usedCount = (r.payments ?? []).filter(
                  (p) => p.status === "incoming" || p.status === "received",
                ).length;

                return (
                  <li key={r.recipientId}>
                    <button
                      type="button"
                      aria-label={`${r.ticker ?? (r.assetId ? "RGB asset" : "New RGB asset")} · ${amountLabel(r)} · ${statusLabel(r, t("rgbPhase.checkingBridge"))}`}
                      onClick={() => selectRequest(r.recipientId)}
                      className="flex w-full items-stretch gap-3 rounded-2xl border border-white/[0.07] bg-white/[0.04] p-3 text-left transition-colors hover:border-primary/40 hover:bg-white/[0.07] focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                    >
                      <span aria-hidden className={`w-1 shrink-0 rounded-full ${accentBar}`} />
                      <span className="min-w-0 flex-1 space-y-1.5">
                        {/* Row 1: Amount + Blinded/Witness + Quota */}
                        <span className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-bold text-white">
                            {amountLabel(r)}
                          </span>
                          <span className="flex items-center gap-1 shrink-0">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xxs font-semibold ${
                                r.witness
                                  ? "border-info/25 bg-info/12 text-info"
                                  : "border-primary/25 bg-primary/12 text-primary"
                              }`}
                            >
                              <Icon name={r.witness ? "bolt" : "shield"} className="text-icon-xs" />
                              {r.witness ? t("rgbUx.witnessMode") : t("rgbUx.blindedLabel")}
                            </span>
                            {(r.quota ?? 1) > 1 && (
                              <span className="rounded-full bg-network-arkade/20 px-1.5 py-0.5 text-xxs font-bold tabular-nums text-network-arkade">
                                {usedCount}/{r.quota}
                              </span>
                            )}
                          </span>
                        </span>

                        {/* Row 2: Asset / purpose */}
                        <span className="flex items-center gap-1.5 text-xs text-white/60">
                          <RgbNetworkIcon className="size-3.5 shrink-0" alt="" />
                          <span className="truncate">
                            {r.ticker ?? (r.assetId ? "RGB asset" : "Any RGB asset")}
                          </span>
                        </span>

                        {/* Row 3: Status + Expiry chip */}
                        <span className="flex items-center justify-between gap-2 pt-0.5">
                          <span
                            className={`inline-flex items-center gap-1.5 text-xxs font-medium ${
                              r.status === "received"
                                ? "text-success"
                                : isExpired
                                  ? "text-danger"
                                  : "text-white/65"
                            }`}
                          >
                            <span
                              aria-hidden
                              className={`size-1.5 shrink-0 rounded-full ${statusDot}`}
                            />
                            {statusLabel(r, t("rgbPhase.checkingBridge"))}
                          </span>
                          {remaining && (
                            <span
                              className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-xxs font-semibold tabular-nums ${
                                isExpired
                                  ? "bg-danger/15 text-danger"
                                  : "bg-white/[0.06] text-white/75"
                              }`}
                            >
                              <Icon name="schedule" className="text-icon-xs opacity-75" />
                              {remaining}
                            </span>
                          )}
                        </span>
                      </span>
                      <span className="flex items-center shrink-0">
                        <Icon name="chevron_right" className="text-icon-sm text-white/40" />
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
      {busy && (
        <p role="status" aria-live="off" className="text-xs text-white/65">
          {`Synchronizing RGB… ${started ? Math.floor((now - started) / 1000) : 0}s`}
        </p>
      )}
      <BottomSheet
        open={optionsOpen}
        onClose={() => setOptionsOpen(false)}
        title="Invoice options"
        testId="rgb-request-options-sheet"
      >
        <div className="space-y-3 text-xs">
          {!hideQuickAmount && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <p className="font-semibold text-white/80">Number of uses</p>
                <span className="text-xxs text-white/45">
                  {request?.witness ? "Unlimited (witness)" : "Max 5 (blinded)"}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {[1, 3, 5, 10].map((q) => {
                  const overLimit = !request?.witness && q > 5;
                  return (
                    <button
                      key={q}
                      type="button"
                      disabled={overLimit}
                      onClick={() => setDraftQuota(q)}
                      className={`rounded-xl border py-1.5 font-bold transition-colors ${
                        draftQuota === q
                          ? "border-primary/60 bg-primary/15 text-primary"
                          : "border-white/10 bg-white/[0.04] text-white/75"
                      } ${overLimit ? "cursor-not-allowed opacity-35" : ""}`}
                    >
                      {q}×
                    </button>
                  );
                })}
              </div>
              {!request?.witness && draftQuota > 1 && (
                <p className="text-xxs text-warning">
                  Blinded multi-use invoices keep their UTXO reserved until expiry.
                </p>
              )}
            </div>
          )}

          <div className="space-y-1.5">
            <p className="font-semibold text-white/80">Expiry</p>
            <div className="grid grid-cols-5 gap-1.5">
              {(
                [
                  ["10m", 600],
                  ["1h", 3600],
                  ["6h", 21_600],
                  ["24h", 86_400],
                  ["7d", 604_800],
                ] as const
              ).map(([label, secs]) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => setDraftExpiry(secs)}
                  className={`rounded-xl border py-1.5 font-bold transition-colors ${
                    draftExpiry === secs
                      ? "border-primary/60 bg-primary/15 text-primary"
                      : "border-white/10 bg-white/[0.04] text-white/75"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <p className="font-semibold text-white/80">Minimum confirmations</p>
            <div className="grid grid-cols-3 gap-1.5">
              {[1, 3, 6].map((conf) => (
                <button
                  key={conf}
                  type="button"
                  onClick={() => setDraftMinConf(conf)}
                  className={`rounded-xl border py-1.5 font-bold transition-colors ${
                    draftMinConf === conf
                      ? "border-primary/60 bg-primary/15 text-primary"
                      : "border-white/10 bg-white/[0.04] text-white/75"
                  }`}
                >
                  {conf} {conf === 1 ? "block" : "blocks"}
                </button>
              ))}
            </div>
          </div>

          {Boolean(request?.amount) && (
            <div className="space-y-1.5">
              <p className="font-semibold text-white/80">Amount policy</p>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    ["Whatever", "Flexible"],
                    ["Exact", "Exact"],
                    ["AtLeast", "At least"],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setDraftPolicy(val)}
                    className={`rounded-xl border py-1.5 font-bold transition-colors ${
                      draftPolicy === val
                        ? "border-primary/60 bg-primary/15 text-primary"
                        : "border-white/10 bg-white/[0.04] text-white/75"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <Button
            className="w-full min-h-11"
            disabled={busy}
            onClick={() => void applyQuickOptions()}
          >
            Apply to QR
          </Button>
        </div>
      </BottomSheet>
    </section>
  );
}
