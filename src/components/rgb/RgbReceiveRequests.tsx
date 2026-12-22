import { useTranslation } from "react-i18next";
import { RgbReceiveProgress } from "./RgbReceiveProgress";
import { qrNetworkLogo } from "@/components/shared/qr-network-logo";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Icon, QrCode, RgbNetworkIcon } from "kaleido-ui";
import * as api from "@/lib/runtime/background-api-protocol";
import {
  canShareRgbRequest,
  isTerminalRgbRequest,
  rgbRequestAmountInput,
  type RgbReceiveRequest,
  type RgbRequestsView,
} from "@/lib/transfers/rgb-requests";
import { usePolling } from "@/hooks/use-polling";
import { useWalletStore } from "@/store/wallet-store";
import { confirmAction } from "@/lib/confirm-action";
import { RgbAssetIdentity } from "./RgbAssetIdentity";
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
  return r.status === "waiting" && r.receivePhase === "bridge" ? bridgeLabel : labels[r.status];
}
function amountLabel(r: RgbReceiveRequest) {
  return r.amount === null
    ? "Any amount"
    : `${rgbRequestAmountInput(r) || r.amount} ${r.ticker ?? "base units"}`;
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
  receiveOnly = false,
  onNew,
  onCustomize,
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
  children?: ReactNode;
  currentInvoice?: string;
  assetId?: string;
  outpoint?: string;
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
  const [copied, setCopied] = useState("");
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
  // One-tap receive: an unused request for any asset is as good as a new one.
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!autoStart || autoStarted.current || !view || currentInvoice) return;
    autoStarted.current = true;
    const open = requests
      .filter((r) => !r.assetId && r.status === "waiting")
      .sort((a, b) => b.createdAt - a.createdAt)[0];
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
  // Under a page header the detail card carries its own refresh, so no empty row above it.
  const inlineRefresh = Boolean(detail && onBackChange);
  return (
    <section className="space-y-4" data-testid="rgb-receive-requests">
      {!inlineRefresh && (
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
                  {" · "}
                  <span>{request.witness ? t("rgbUx.witnessMode") : t("rgbUx.blindedLabel")}</span>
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
                  className={`flex items-center justify-center gap-2 text-sm ${request.status === "received" ? "text-success" : "text-white/80"}`}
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
              </div>
              {shareable ? (
                <>
                  <div className="flex min-h-56 items-center justify-center">
                    {fresh ? (
                      <div
                        data-testid="rgb-request-qr"
                        className="w-fit max-w-full rounded-2xl bg-white p-4 [&_svg]:max-w-full"
                      >
                        <QrCode
                          value={request.invoice!}
                          size={188}
                          logoSrc={qrNetworkLogo("rgb")}
                        />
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
                  <p className="text-center text-sm text-white/70">
                    Share this invoice with the sender.
                  </p>
                  {request.witness && (
                    <p
                      role="note"
                      data-testid="rgb-request-witness-note"
                      className="rounded-xl bg-warning/10 p-3 text-xs leading-relaxed text-warning"
                    >
                      Witness request: less private, as the sender pays to an address of this
                      wallet. For privacy, prepare a receiving slot and make a new blinded request.
                    </p>
                  )}
                  <Button className="w-full min-h-12" disabled={!fresh} onClick={() => void copy()}>
                    <Icon name="content_copy" className="mr-2 text-icon-sm" />
                    {copied === request.invoice ? "Copied" : "Copy invoice"}
                  </Button>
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
      ) : (
        <div className="space-y-4">
          {children && (
            <Button className="w-full min-h-12" onClick={newRequest}>
              <Icon name="add" className="mr-2 text-icon-sm" />
              New request
            </Button>
          )}
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm font-medium text-white/80">
              {receiveOnly ? "Unused requests" : archived ? "Archived requests" : "Your requests"}
            </p>
            {!receiveOnly && (
              <button
                type="button"
                aria-pressed={archived}
                className="min-h-11 rounded-lg px-2 text-sm text-white/75 underline underline-offset-4"
                onClick={() => setArchived(!archived)}
              >
                {archived ? "Show active history" : "Show archived"}
              </button>
            )}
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
              {requests.map((r) => (
                <li key={r.recipientId}>
                  <button
                    type="button"
                    aria-label={`${r.ticker ?? (r.assetId ? "RGB asset" : "New RGB asset")} · ${amountLabel(r)} · ${statusLabel(r, t("rgbPhase.checkingBridge"))}`}
                    onClick={() => selectRequest(r.recipientId)}
                    className="flex w-full items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.03] p-4 text-left transition-colors hover:border-primary/40 hover:bg-primary/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                  >
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-white/5">
                      <RgbNetworkIcon className="size-6" alt="" />
                    </span>
                    <span className="min-w-0 flex-1 space-y-1">
                      <span className="block break-words text-base font-semibold">
                        {amountLabel(r)}
                      </span>
                      {r.amount === null && (
                        <span className="block text-sm text-white/70">
                          {r.ticker ?? (r.assetId ? "RGB asset" : "New RGB asset")}
                        </span>
                      )}
                      <span
                        className={`flex items-center gap-1.5 text-sm ${r.status === "received" ? "text-success" : "text-white/80"}`}
                      >
                        {r.status === "received" && (
                          <Icon name="check_circle" className="text-icon-sm shrink-0" />
                        )}
                        {statusLabel(r, t("rgbPhase.checkingBridge"))}
                        {r.status === "waiting" && r.expiresAt !== null && r.expiresAt <= now / 1000
                          ? " · Expired"
                          : ""}
                      </span>
                      <span className="block text-xs text-white/65">
                        {r.createdAt
                          ? new Date(r.createdAt * 1000).toLocaleString()
                          : "Earlier request"}
                      </span>
                    </span>
                    <Icon name="chevron_right" className="text-icon-sm shrink-0 text-white/60" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {busy && (
        <p role="status" aria-live="off" className="text-xs text-white/65">
          {`Synchronizing RGB… ${started ? Math.floor((now - started) / 1000) : 0}s`}
        </p>
      )}
    </section>
  );
}
