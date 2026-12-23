import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { Spinner } from "@/components/shared/spinner";
import { useTranslation } from "react-i18next";
import { log } from "@/lib/log";
import { useWalletStore } from "@/store/wallet-store";
import { useBalance } from "@/hooks/use-balance";
import { useCopy } from "@/hooks/use-copy";
import { usePolling } from "@/hooks/use-polling";
import { useBitcoinFormat } from "@/hooks/use-bitcoin-format";
import { isFiatValuedNetwork } from "@/lib/portfolio/fiat-valuation";
import { bottomNavItems } from "./shared/bottom-nav-items";
import {
  cn,
  useToast,
  PageHeader,
  ScrollArea,
  Icon,
  BottomNav,
  SwapInputCard,
  type AssetSelectorOption,
  type AssetSelectorNetworkOption,
  type AssetSelectorQuickAsset,
} from "kaleido-ui";
import { ResponsiveQrCode as QrCode } from "@/components/shared/ResponsiveQrCode";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type {
  OrchestraRoute,
  OrchestraQuote,
  OrchestraEstimate,
  OrchestraOrder,
  OrchestraOrderStatus,
} from "@/protocols/spark/orchestra-client";
import {
  ORCHESTRA_AUTH_ERROR_CODE,
  ORCHESTRA_ORIGIN_ERROR_CODE,
} from "@/protocols/spark/orchestra-client";
import {
  clearBridgeSession,
  loadBridgeSession,
  resolveBridgeSessionDecimals,
  saveBridgeSession,
  type BridgeSession,
} from "@/lib/bridge-session";
import { recordCrossChainOrder } from "@/lib/crosschain-order-history";
import {
  assetIconUrl,
  chainColor,
  chainIconUrl,
  chainIconUrlIfKnown,
  chainLabel,
  formatSmallUnits,
  fromFixedDecimalUnits,
  describeOrchestraFee,
  routeHops,
  toChecksumAddress,
  toFixedDecimalUnits,
  TERMINAL_STATUSES,
  POLL_FAILURES_BEFORE_SURFACING,
  describePollFailure,
  MAX_QUOTE_REFRESHES,
  quoteRefreshDelayMs,
} from "@/lib/bridge/orchestra-ui";
import { OrchestraOrderTracker } from "@/components/shared/OrchestraOrderTracker";
import { OrchestraRoutePath } from "@/components/shared/OrchestraRoutePath";
import { formatBitcoin } from "@/lib/assets/bitcoin-units";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

type BridgeStep = "select" | "quote" | "deposit" | "tracking";

const DESTINATION_ASSETS = ["BTC", "USDB"] as const;

// Source assets pinned as quick-filter chips inside the asset picker. Only
// the ones actually present in the live route list are rendered.
const QUICK_ASSETS = ["BTC", "USDT", "USDC"] as const;

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

function BridgeInner() {
  const setCurrentView = useWalletStore((state) => state.setCurrentView);
  const goBack = useWalletStore((state) => state.goBack);
  const accounts = useWalletStore((state) => state.accounts);
  const { toast } = useToast();
  const { t } = useTranslation();
  const { refetch: refetchBalance } = useBalance({ enabled: true });
  const sparkFiatValued = isFiatValuedNetwork(accounts.SPARK.network);
  const { formatFiatValue, unit: bitcoinUnit } = useBitcoinFormat({ fiat: sparkFiatValued });

  const isSparkConnected = accounts.SPARK.connected;

  // Step state
  const [step, setStep] = useState<BridgeStep>("select");

  // Route selection
  const [routes, setRoutes] = useState<OrchestraRoute[]>([]);
  const [routesLoading, setRoutesLoading] = useState(true);
  const [selectedChain, setSelectedChain] = useState("");
  const [selectedAsset, setSelectedAsset] = useState("");
  const [destAsset, setDestAsset] = useState<(typeof DESTINATION_ASSETS)[number]>("BTC");
  const [amount, setAmount] = useState("");

  // Live estimate (step 1, before committing to a quote)
  const [estimate, setEstimate] = useState<OrchestraEstimate | null>(null);
  const [estimateLoading, setEstimateLoading] = useState(false);

  // Quote
  const [quote, setQuote] = useState<OrchestraQuote | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);

  // Only the latest request may set the quote: the route can change, or the
  // deposit can land, while one is still loading.
  const quoteRequestRef = useRef(0);
  const [refreshFailures, setRefreshFailures] = useState(0);

  // Ticking clock for the quote expiry countdown (deposit step only).
  const [now, setNow] = useState(() => Date.now());

  // Order tracking
  const [order, setOrder] = useState<OrchestraOrder | null>(null);
  const [orderDetected, setOrderDetected] = useState(false);

  // Manual submit
  const [txHash, setTxHash] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // Ref-based double-submit guard — the React state set lags one render and
  // a rapid double-tap could fire two orchestra submits.
  const submittingRef = useRef(false);

  const { copied, copy } = useCopy();

  // Track whether we've already attempted to restore a persisted session.
  // Restore runs once after the routes load, so the route picker has data to
  // bind the saved selectedChain/selectedAsset against.
  const [sessionRestored, setSessionRestored] = useState(false);
  const [restoredSession, setRestoredSession] = useState<BridgeSession | null>(null);

  // ---- Load routes on mount ----
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const allRoutes = await backgroundApi.orchestraGetRoutes();
        if (cancelled) return;
        // Filter: only routes whose destination is Spark
        const sparkRoutes = allRoutes.filter((r) => r.destinationChain?.toLowerCase() === "spark");
        setRoutes(sparkRoutes);
        // Default to USDT on Polygon — the most familiar "deposit from
        // another chain" pair for someone bridging in for the first time.
        // Falls back to whatever route the API listed first when that
        // specific pair isn't offered.
        if (sparkRoutes.length > 0) {
          const preferredRoute =
            sparkRoutes.find(
              (r) =>
                r.sourceAsset?.toUpperCase() === "USDT" &&
                r.sourceChain?.toLowerCase() === "polygon",
            ) ?? sparkRoutes[0];
          setSelectedChain(preferredRoute.sourceChain);
          setSelectedAsset(preferredRoute.sourceAsset);
        }
      } catch (err) {
        log.error("Failed to load Orchestra routes:", err);
        toast({
          title: "Error",
          description: "Failed to load cross-chain routes",
          variant: "destructive",
        });
      } finally {
        if (!cancelled) setRoutesLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Restore in-flight bridge session on mount ----
  // The popup is destroyed every time the user closes it, but a Flashnet order
  // is still alive on the server. Re-hydrate the deposit/tracking view from
  // chrome.storage.local so the user can pick up where they left off.
  useEffect(() => {
    if (sessionRestored || routesLoading) return;
    let cancelled = false;
    (async () => {
      const saved = await loadBridgeSession().catch(() => null);
      if (cancelled) {
        return;
      }
      if (!saved) {
        setSessionRestored(true);
        return;
      }
      setRestoredSession(saved);
      setSelectedChain(saved.selectedChain);
      setSelectedAsset(saved.selectedAsset);
      setDestAsset(saved.destAsset);
      setAmount(saved.amount);
      if (saved.quote) setQuote(saved.quote);
      if (saved.order) {
        setOrder(saved.order);
        setOrderDetected(true);
      }
      setStep(saved.step);
      setSessionRestored(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [routesLoading, sessionRestored]);

  const selectedRoute = useMemo(() => {
    return routes.find(
      (r) =>
        r.sourceChain === selectedChain &&
        r.sourceAsset === selectedAsset &&
        r.destinationAsset?.toUpperCase() === destAsset,
    );
  }, [routes, selectedChain, selectedAsset, destAsset]);

  const { sourceDecimals: resolvedSourceDecimals, destDecimals: resolvedDestDecimals } =
    resolveBridgeSessionDecimals(restoredSession, selectedRoute, selectedAsset, destAsset);
  const precisionAvailable =
    resolvedSourceDecimals !== undefined && resolvedDestDecimals !== undefined;
  // Numeric fallbacks are render-only. Estimate and quote requests are gated
  // on both resolved signals and use the optional source value after that guard.
  const sourceDecimals = resolvedSourceDecimals ?? 0;
  const destDecimals = resolvedDestDecimals ?? 0;

  // ---- Persist bridge session whenever the in-flight state changes ----
  // Skipped while we haven't yet attempted a restore (avoids overwriting a
  // good saved session with the empty initial state on a fresh mount).
  useEffect(() => {
    if (!sessionRestored) return;
    if (step === "select") {
      void clearBridgeSession();
      return;
    }
    void saveBridgeSession({
      step,
      selectedChain,
      selectedAsset,
      destAsset,
      amount,
      quote,
      order,
      sourceDecimals: resolvedSourceDecimals,
      destDecimals: resolvedDestDecimals,
      savedAt: Date.now(),
    });
  }, [
    sessionRestored,
    step,
    selectedChain,
    selectedAsset,
    destAsset,
    amount,
    quote,
    order,
    resolvedSourceDecimals,
    resolvedDestDecimals,
  ]);

  // ---- Derived data ----
  // ---- SwapInputCard bindings (select step) ----
  // The Bridge reuses the exact same kaleido-ui SwapInputCard the Swap screen
  // composes: one selector option per (source chain, source asset) route, with
  // the chain exposed through the picker's network filter slider.
  const fromOptions = useMemo<AssetSelectorOption[]>(() => {
    const byId = new Map<string, AssetSelectorOption>();
    for (const route of routes) {
      const id = `${route.sourceChain}:${route.sourceAsset}`;
      if (byId.has(id)) continue;
      byId.set(id, {
        id,
        ticker: route.sourceAsset,
        name: route.sourceAsset,
        icon: assetIconUrl(route.sourceAsset),
        networkIconUrl: chainIconUrlIfKnown(route.sourceChain),
        // Matched against the picker's network filter slider.
        networkId: route.sourceChain.toLowerCase(),
        networkTag: {
          label: chainLabel(route.sourceChain),
          color: chainColor(route.sourceChain),
        },
      });
    }
    return Array.from(byId.values()).sort((a, b) => a.ticker.localeCompare(b.ticker));
  }, [routes]);

  // One network-slider chip per source chain present in the route list.
  const chainNetworks = useMemo<AssetSelectorNetworkOption[]>(() => {
    const byId = new Map<string, AssetSelectorNetworkOption>();
    for (const route of routes) {
      const id = route.sourceChain.toLowerCase();
      if (!byId.has(id)) {
        byId.set(id, {
          id,
          label: chainLabel(route.sourceChain),
          iconUrl: chainIconUrlIfKnown(route.sourceChain),
        });
      }
    }
    return Array.from(byId.values()).sort((a, b) => a.label.localeCompare(b.label));
  }, [routes]);

  // Quick-asset chips inside the picker, limited to tickers the routes offer.
  const quickAssets = useMemo<AssetSelectorQuickAsset[]>(
    () =>
      QUICK_ASSETS.filter((t) => routes.some((r) => r.sourceAsset.toUpperCase() === t)).map(
        (ticker) => ({ ticker, iconUrl: assetIconUrl(ticker) }),
      ),
    [routes],
  );

  // Destination is always Spark — either BTC (sats) or USDB.
  const toOptions = useMemo<AssetSelectorOption[]>(
    () =>
      DESTINATION_ASSETS.map((asset) => ({
        id: `spark:${asset}`,
        ticker: asset,
        name: asset === "BTC" ? "Bitcoin on Spark" : "USDB on Spark",
        icon: assetIconUrl(asset),
        network: "Spark",
      })),
    [],
  );

  // ---- Live estimate (debounced) ----
  // Show the expected delivery amount as the user types, before they commit to
  // a durable quote. The estimate endpoint is cheap and read-only — debounced
  // 400ms so we don't fire on every keystroke.
  useEffect(() => {
    if (
      step !== "select" ||
      !selectedRoute ||
      !precisionAvailable ||
      !amount ||
      parseFloat(amount) <= 0
    ) {
      setEstimate(null);
      setEstimateLoading(false);
      return;
    }
    let cancelled = false;
    // The estimate on screen was priced for the previous inputs. Shown beside
    // the new amount it gives a rate and fee that belong to neither.
    setEstimate(null);
    setEstimateLoading(true);
    const handle = setTimeout(async () => {
      try {
        const rawAmount = toFixedDecimalUnits(amount, resolvedSourceDecimals);
        const est = await backgroundApi.orchestraGetEstimate({
          sourceChain: selectedChain,
          sourceAsset: selectedAsset,
          destinationChain: "spark",
          destinationAsset: destAsset,
          amount: rawAmount,
        });
        if (!cancelled) setEstimate(est);
      } catch {
        // Transient/invalid-amount errors just clear the preview — the real
        // error surfaces on Get Quote.
        if (!cancelled) setEstimate(null);
      } finally {
        if (!cancelled) setEstimateLoading(false);
      }
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [
    step,
    amount,
    selectedChain,
    selectedAsset,
    destAsset,
    selectedRoute,
    precisionAvailable,
    resolvedSourceDecimals,
  ]);

  // ---- Tick the expiry countdown once per second while on the deposit step ----
  useEffect(() => {
    if (step !== "deposit") return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [step]);

  // ---- Drop a quote still loading for another route, or after the deposit ----
  const dropQuoteRequest = () => {
    quoteRequestRef.current += 1;
    setQuoteLoading(false);
    setRefreshFailures(0);
  };
  useEffect(() => {
    dropQuoteRequest();
  }, [selectedChain, selectedAsset, destAsset, amount, orderDetected]);

  // ---- Handlers ----

  const handleFromOptionChange = (optionId: string) => {
    const sep = optionId.indexOf(":");
    if (sep === -1) return;
    setSelectedChain(optionId.slice(0, sep));
    setSelectedAsset(optionId.slice(sep + 1));
  };

  const handleToOptionChange = (optionId: string) => {
    const next = optionId.replace(/^spark:/, "");
    if ((DESTINATION_ASSETS as readonly string[]).includes(next)) {
      setDestAsset(next as (typeof DESTINATION_ASSETS)[number]);
    }
  };

  // The bridge is one-way (external chain → Spark). The flip affordance is
  // part of the shared SwapInputCard, so explain instead of swapping sides.
  // One-way flow: the flip control is replaced by a static indicator (oneWay),
  // so this is a required-prop no-op.
  const handleFlip = () => {};

  // The Orchestra auth error only survives the SW boundary as a message
  // string, so detect the embedded marker (see ORCHESTRA_AUTH_ERROR_CODE).
  const isOrchestraAuthError = (err: unknown): boolean =>
    err instanceof Error && err.message.includes(ORCHESTRA_AUTH_ERROR_CODE);

  const handleGetQuote = async () => {
    if (!amount || !selectedRoute || !isSparkConnected || !precisionAvailable) return;
    const request = ++quoteRequestRef.current;
    const isRefresh = step === "deposit";
    setQuoteLoading(true);
    try {
      // Get Spark address for delivery
      const sparkAddr = await backgroundApi.getReceiveAddress("SPARK", "SPARK");
      const recipientAddress = sparkAddr?.address ?? (sparkAddr as unknown as string);

      // Convert amount to smallest units via fixed-decimal string parsing.
      // `parseFloat(amount) * 10^decimals` loses precision at 18-decimal
      // assets (ETH), which can silently mis-amount the deposit.
      const rawAmount = toFixedDecimalUnits(amount, resolvedSourceDecimals);

      const q = await backgroundApi.orchestraCreateQuote({
        sourceChain: selectedChain,
        sourceAsset: selectedAsset,
        destinationChain: "spark",
        destinationAsset: destAsset,
        amount: rawAmount,
        recipientAddress,
      });
      if (request !== quoteRequestRef.current) return;
      if (q.depositMemo && q.depositMemo.trim().length > 0) {
        throw new Error("This deposit route requires a memo, which is not supported yet.");
      }
      setQuote(q);
      setRefreshFailures(0);
      setStep("deposit");
    } catch (err: unknown) {
      log.error("Quote failed:", err);
      if (request !== quoteRequestRef.current) return;
      if (isRefresh) {
        // The expired notice reports it, without a toast for every attempt.
        setRefreshFailures((n) => (isOrchestraAuthError(err) ? MAX_QUOTE_REFRESHES : n + 1));
        return;
      }
      if (isOrchestraAuthError(err)) {
        toast({
          title: "Bridge unavailable",
          description:
            "The cross-chain bridge is not configured or is temporarily unavailable. " +
            "Please try again later or contact support.",
          variant: "destructive",
        });
      } else {
        toast({
          title: "Quote failed",
          description: err instanceof Error ? err.message : "Could not create quote",
          variant: "destructive",
        });
      }
    } finally {
      if (request === quoteRequestRef.current) setQuoteLoading(false);
    }
  };

  // ---- Swap history ----
  // A bridge deposit is an Orchestra order, not a transfer any protocol adapter
  // reports, so nothing would remember it once this popup closes. Record it as
  // soon as the order exists and update it as the status moves; the upsert
  // merges, so a status-only write keeps the route/amounts captured here.
  const saveBridgeSwap = useCallback(
    (o: {
      id: string;
      status: OrchestraOrderStatus;
      amountIn?: string;
      amountOut?: string;
      externalTxHash?: string;
    }) => {
      if (!o.id) return;
      void recordCrossChainOrder({
        orderId: o.id,
        direction: "bridge",
        status: o.status,
        sourceChain: selectedChain,
        sourceAsset: selectedAsset,
        sourceAmountRaw: o.amountIn ?? quote?.amountIn,
        sourceDecimals: resolvedSourceDecimals,
        // A bridge delivers onto Spark — that's the destination "chain".
        destChain: "spark",
        destToken: destAsset,
        destAmountRaw: o.amountOut,
        destDecimals: resolvedDestDecimals,
        externalTxHash: o.externalTxHash,
        completedAt: Date.now(),
      });
    },
    [
      selectedChain,
      selectedAsset,
      resolvedSourceDecimals,
      destAsset,
      resolvedDestDecimals,
      quote?.amountIn,
    ],
  );

  // ---- Manual submit (paste txHash) ----
  const handleManualSubmit = async () => {
    if (!txHash.trim() || !quote) return;
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const result = await backgroundApi.orchestraSubmitOrder({
        quoteId: quote.quoteId,
        txHash: txHash.trim(),
        sourceAddress: undefined,
      });
      setOrder({
        id: result.orderId,
        quoteId: quote.quoteId,
        status: result.status as OrchestraOrderStatus,
        // Client keys need this to read status; without it the poll 403s.
        readToken: result.readToken,
      });
      dropQuoteRequest();
      setOrderDetected(true);
      setStep("tracking");
      saveBridgeSwap({
        id: result.orderId,
        status: result.status as OrchestraOrderStatus,
        externalTxHash: txHash.trim(),
      });
      toast({ title: "Order submitted", description: "Tracking your cross-chain swap..." });
    } catch (err: unknown) {
      log.error("Submit failed:", err);
      if (isOrchestraAuthError(err)) {
        toast({
          title: "Bridge unavailable",
          description:
            "The cross-chain bridge is not configured or is temporarily unavailable. " +
            "Please try again later or contact support.",
          variant: "destructive",
        });
      } else {
        toast({
          title: "Submit failed",
          description: err instanceof Error ? err.message : "Could not submit deposit",
          variant: "destructive",
        });
      }
    } finally {
      setSubmitting(false);
      submittingRef.current = false;
    }
  };

  // ---- Poll for order detection (deposit step) ----
  const isPollingForOrder = step === "deposit" && !!quote && !orderDetected;

  usePolling(
    async () => {
      // Client-key deposit auto-detect. The `/order` and read-by-quoteId routes
      // are forbidden for client keys, but `submit({quoteId})` (no txHash) is
      // the sanctioned path: it 400s "txHash is required" until the on-chain
      // deposit is detected, then returns the order + readToken. So we poll
      // submit — errors mean "not funded yet, keep showing the address"; the
      // first success means the deposit landed, and we switch to tracking.
      if (!quote || submittingRef.current) return;
      submittingRef.current = true;
      try {
        const result = await backgroundApi.orchestraSubmitOrder({ quoteId: quote.quoteId });
        setOrder({
          id: result.orderId,
          quoteId: quote.quoteId,
          status: result.status as OrchestraOrderStatus,
          readToken: result.readToken,
        });
        dropQuoteRequest();
        setOrderDetected(true);
        setStep("tracking");
        saveBridgeSwap({ id: result.orderId, status: result.status as OrchestraOrderStatus });
      } catch {
        // Deposit not detected on-chain yet — keep polling.
      } finally {
        submittingRef.current = false;
      }
    },
    5000,
    isPollingForOrder,
  );

  // ---- Poll for order status (tracking step) ----
  const isPollingStatus = step === "tracking" && !!order && !TERMINAL_STATUSES.has(order.status);

  // Count poll attempts since entering the tracking step so the UI can
  // surface a "stuck?" hint when the orchestrator's status genuinely lags
  // the on-chain delivery (the server's /status can stay on `swapping`
  // for a while after the funds have already landed on Spark). Counter
  // resets when the user leaves tracking.
  const [pollAttempts, setPollAttempts] = useState(0);
  // Status-poll health, surfaced in the tracker so a rejected poll can't
  // masquerade as an in-progress order.
  const [statusPollError, setStatusPollError] = useState<string | null>(null);
  const statusPollFailuresRef = useRef(0);
  useEffect(() => {
    if (step !== "tracking") {
      setPollAttempts(0);
      setStatusPollError(null);
      statusPollFailuresRef.current = 0;
    }
  }, [step]);

  const statusFetchInFlightRef = useRef(false);
  const fetchOrderStatus = async () => {
    if (!order || statusFetchInFlightRef.current) return;
    statusFetchInFlightRef.current = true;
    setPollAttempts((n) => n + 1);
    try {
      const updated = await backgroundApi.orchestraGetStatus({
        id: order.id,
        readToken: order.readToken,
      });
      // Defensive normalisation: the orchestrator has historically used
      // mixed-case status strings (e.g. "Completed") under load. Lowercase
      // before comparing so a casing change can't strand the UI.
      const incomingStatus = (updated?.status ?? "").toString().toLowerCase() as
        OrchestraOrderStatus | "";
      // Log every poll response so the diagnostics ring buffer captures
      // the actual status transition timeline. Non-fatal but invaluable
      // when a "stuck" report comes in — without this we have nothing.
      log.info(
        "[Bridge] orchestra status poll",
        "id=",
        order.id,
        "prev=",
        order.status,
        "next=",
        incomingStatus || "(missing)",
        "amountOut=",
        updated?.amountOut ?? "(missing)",
      );
      setOrder((prev) =>
        prev
          ? {
              ...prev,
              ...updated,
              status: (incomingStatus || prev.status) as OrchestraOrderStatus,
            }
          : updated,
      );

      statusPollFailuresRef.current = 0;
      setStatusPollError(null);
      saveBridgeSwap({
        id: order.id,
        status: (incomingStatus || order.status) as OrchestraOrderStatus,
        amountIn: updated?.amountIn,
        amountOut: updated?.amountOut,
      });

      if (incomingStatus === "completed") {
        toast({
          title: "Bridge complete!",
          description: t("toasts.bridgeDelivered", { asset: destAsset }),
        });
        setTimeout(() => refetchBalance(), 1500);
      } else if (incomingStatus && TERMINAL_STATUSES.has(incomingStatus)) {
        toast({
          title: t("toasts.orderStatus", { status: incomingStatus }),
          description: "Cross-chain swap did not complete.",
          variant: "destructive",
        });
      }
    } catch (err) {
      // Don't go silent — log so the diagnostics export shows whether
      // the orchestrator is rejecting our poll vs simply not advancing,
      // and tell the user once the failures stop looking transient. A
      // swallowed failure here reads as "still bridging" forever even
      // though the order completed.
      const msg = err instanceof Error ? err.message : String(err);
      log.warn("[Bridge] orchestra status poll failed", msg);
      statusPollFailuresRef.current += 1;
      if (
        msg.includes(ORCHESTRA_ORIGIN_ERROR_CODE) ||
        statusPollFailuresRef.current >= POLL_FAILURES_BEFORE_SURFACING
      ) {
        setStatusPollError(describePollFailure(msg));
      }
    } finally {
      statusFetchInFlightRef.current = false;
    }
  };
  const fetchOrderStatusRef = useRef(fetchOrderStatus);
  fetchOrderStatusRef.current = fetchOrderStatus;

  usePolling(fetchOrderStatus, 3000, isPollingStatus);

  // usePolling waits one interval before its first call; a restored tracker
  // would show the saved status until then.
  const restoredStatusFetchedRef = useRef(false);
  useEffect(() => {
    if (!restoredSession?.order || !isPollingStatus || restoredStatusFetchedRef.current) return;
    restoredStatusFetchedRef.current = true;
    void fetchOrderStatusRef.current();
  }, [restoredSession, isPollingStatus]);

  // Delivery can precede the final status update. After 30 polls at three
  // seconds each, let the user mark the bridge as done. Counting polls keeps
  // the render independent of the wall clock.
  const STUCK_POLL_THRESHOLD = 30;
  const stuckOnNonTerminal = isPollingStatus && pollAttempts >= STUCK_POLL_THRESHOLD;

  // ---- Copy ----
  const copyAddress = useCallback(
    async (text: string) => {
      if (await copy(text)) {
        toast({ title: "Copied", description: "Deposit address copied" });
      } else {
        toast({ title: "Copy failed", description: "Could not copy", variant: "destructive" });
      }
    },
    [copy, toast],
  );

  // ---- Navigation ----
  const handleBack = () => {
    if (step === "tracking") {
      // Terminal states → drop the saved session, the order is done.
      // In-progress → keep it so the user can resume by reopening Bridge.
      if (order && TERMINAL_STATUSES.has(order.status)) {
        void clearBridgeSession();
      }
      goBack("dashboard");
    } else if (step === "deposit") {
      // User explicitly abandoning the deposit — drop the saved session too.
      void clearBridgeSession();
      dropQuoteRequest();
      setStep("select");
      setRestoredSession(null);
      setQuote(null);
      setOrderDetected(false);
      setOrder(null);
    } else {
      goBack("deposit");
    }
  };

  // ---- Quote expiry countdown (deposit step) ----
  const expiryMsLeft = (() => {
    if (!quote) return 0;
    const expiresAtMs = new Date(quote.expiresAt).getTime();
    const priceValidUntilMs = quote.priceValidUntil
      ? new Date(quote.priceValidUntil).getTime()
      : null;
    const deadlineMs =
      priceValidUntilMs !== null && Number.isFinite(priceValidUntilMs)
        ? Math.min(expiresAtMs, priceValidUntilMs)
        : expiresAtMs;
    if (!Number.isFinite(deadlineMs)) return 0;
    return deadlineMs - now;
  })();
  const quoteExpired = !!quote && expiryMsLeft <= 0;
  const expiryCountdown = (() => {
    const totalSec = Math.max(0, Math.floor(expiryMsLeft / 1000));
    const mm = Math.floor(totalSec / 60);
    const ss = totalSec % 60;
    return `${mm}:${ss.toString().padStart(2, "0")}`;
  })();

  // ---- Auto-refresh the quote once it expires ----
  // No funds have been detected against the current deposit address yet
  // (orderDetected is false), so silently swapping in a fresh quote here is
  // safe — the user never has to notice the countdown hit zero and press a
  // button themselves.
  useEffect(() => {
    if (step !== "deposit" || !quoteExpired || orderDetected || quoteLoading || !precisionAvailable)
      return;
    const delay = quoteRefreshDelayMs(refreshFailures);
    if (delay === null) return;
    const handle = setTimeout(() => void handleGetQuote(), delay);
    return () => clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, quoteExpired, orderDetected, quoteLoading, precisionAvailable, refreshFailures]);
  const refreshStopped = quoteRefreshDelayMs(refreshFailures) === null;

  // BTC amounts follow the wallet's unit preference rather than being pinned to
  // sats. Preferences without a plain integer/decimal form to type or read back
  // (₿-only, mBTC, fiat) fall back to sats.
  const btcDisplayUnit: "sats" | "BTC" = bitcoinUnit === "BTC" ? "BTC" : "sats";
  const destUnitLabel = destAsset === "BTC" ? btcDisplayUnit : "USDB";

  /** Destination amount, number only, in the unit `destUnitLabel` names. */
  const formatDestNumber = (raw: string): string =>
    destAsset === "BTC"
      ? btcDisplayUnit === "BTC"
        ? fromFixedDecimalUnits(raw, 8)
        : parseInt(raw, 10).toLocaleString("en-US")
      : formatSmallUnits(raw, destDecimals);

  // Format a destination amount (BTC or USDB smallest units) with its unit.
  const formatDestOut = (raw: string) =>
    destAsset === "BTC"
      ? formatBitcoin(parseInt(raw, 10) || 0, btcDisplayUnit)
      : `${formatSmallUnits(raw, destDecimals)} USDB`;

  // Approximate USD value of a destination amount, where we actually have a
  // price source. BTC → via the wallet's BTC price; USDB ≈ $1. Returns "" when
  // we can't price it honestly.
  const destFiat = (raw: string): string => {
    if (destAsset === "BTC") return formatFiatValue(parseInt(raw, 10));
    if (!sparkFiatValued) return "";
    const usdb = parseFloat(raw) / Math.pow(10, destDecimals);
    return Number.isFinite(usdb)
      ? `~$${usdb.toLocaleString("en-US", { maximumFractionDigits: 2 })}`
      : "";
  };

  // Per-unit rate string, e.g. "1 USDC ≈ 1,659 sats".
  //
  // Derived from the QUOTE once one exists and from the live estimate before
  // that — the estimate is cleared when we leave the select step, so keying this
  // off the estimate alone left the deposit screen with no rate at all.
  const rateLine = (() => {
    const inRaw = quote?.amountIn ?? (amount ? toFixedDecimalUnits(amount, sourceDecimals) : null);
    const outRaw = quote?.estimatedOut ?? estimate?.estimatedOut ?? null;
    if (!inRaw || !outRaw) return "";
    const inHuman = parseFloat(inRaw) / Math.pow(10, sourceDecimals);
    // Must be expressed in the unit the rate line labels, or a BTC-preference
    // wallet reads a sats-magnitude number tagged "BTC".
    const outHuman =
      destAsset === "BTC"
        ? (parseInt(outRaw, 10) || 0) / (btcDisplayUnit === "BTC" ? 1e8 : 1)
        : parseFloat(outRaw) / Math.pow(10, destDecimals);
    const perUnit = outHuman / inHuman;
    if (!Number.isFinite(perUnit) || perUnit <= 0) return "";
    // Whole sats read fine at 0 decimals; BTC and the stablecoins need more.
    const maximumFractionDigits = destUnitLabel === "sats" ? 0 : 8;
    return `1 ${selectedAsset} ≈ ${perUnit.toLocaleString("en-US", { maximumFractionDigits })} ${destUnitLabel}`;
  })();

  // Real fee the API quoted (absolute amount in its own fee asset, plus rate) —
  // `feeBps` alone hides the rounding component and the fee's denomination.
  // Measured against the real legs of this swap, so the percentage reflects what
  // the user is actually charged (the API's flat-floor fee makes its nominal
  // feeBps wrong for small amounts).
  const estimateFee = describeOrchestraFee(estimate, {
    sourceAmountRaw: amount ? toFixedDecimalUnits(amount, sourceDecimals) : undefined,
    sourceAsset: selectedAsset,
    destAmountRaw: estimate?.estimatedOut,
    destAsset: destAsset,
  });
  const quoteFee = describeOrchestraFee(quote, {
    sourceAmountRaw: quote?.amountIn,
    sourceAsset: selectedAsset,
    destAmountRaw: quote?.estimatedOut,
    destAsset: destAsset,
  });
  /** Hop path of the swap, e.g. USDT → USDC → USDB → BTC. */
  const quoteRouteHops = routeHops(quote?.route ?? estimate?.route);

  // ---- SwapInputCard receive-side texts (select step) ----
  // Number-only amount — the unit lives in receiveUnitLabel, mirroring how the
  // Swap screen feeds the shared card.
  const receiveAmountText = estimate ? formatDestNumber(estimate.estimatedOut) : null;
  const receiveFiatText = estimate ? destFiat(estimate.estimatedOut) : "";
  const receiveUnitLabel = `${destUnitLabel} on Spark${
    receiveFiatText ? ` · ${receiveFiatText}` : ""
  }`;

  // =========================================================================
  // Render
  // =========================================================================

  return (
    <div className="h-screen bg-background flex flex-col overflow-hidden">
      {/* titleAlign="start" keeps "Bridge" inline with the back button rather
          than centred (PageHeader's default), per the reviewed layout. */}
      <PageHeader title="Bridge" titleAlign="start" onBack={handleBack} />

      <ScrollArea className="flex-1" viewportClassName="px-4 pt-4 pb-28">
        {/* ================================================================
            Step 1: Route Selection
        ================================================================= */}
        {step === "select" && (
          <div className="space-y-2">
            {routesLoading || !sessionRestored ? (
              <div className="flex flex-col items-center space-y-4 py-16">
                <Spinner size="xl" />
                <p className="text-sm text-white/40">Loading bridge routes…</p>
              </div>
            ) : fromOptions.length === 0 ? (
              <div className="flex flex-col items-center space-y-4 py-16">
                <div className="flex size-16 items-center justify-center rounded-full bg-card">
                  <Icon name="swap_horiz" className="text-4xl text-white/25" />
                </div>
                <div className="space-y-1 text-center">
                  <p className="text-sm font-medium text-white/60">No bridge routes available</p>
                  <p className="text-xs text-white/30">
                    Cross-chain routes are temporarily unavailable. Try again later.
                  </p>
                </div>
              </div>
            ) : (
              <SwapInputCard
                fromTicker={selectedAsset}
                toTicker={destAsset}
                fromSelectedId={
                  selectedChain && selectedAsset ? `${selectedChain}:${selectedAsset}` : undefined
                }
                toSelectedId={`spark:${destAsset}`}
                fromInput={amount}
                fromOptions={fromOptions}
                toOptions={toOptions}
                fromNetworks={chainNetworks}
                fromQuickAssets={quickAssets}
                availableText="external wallet"
                hidePercentages
                oneWay
                fromUnitLabel={
                  selectedAsset ? `${selectedAsset} on ${chainLabel(selectedChain)}` : "—"
                }
                fromDisplayUnit="token"
                receiveAmount={receiveAmountText}
                receiveUnitLabel={receiveUnitLabel}
                receiveDisplayUnit={destAsset === "BTC" ? "sats" : "token"}
                isLoadingQuote={estimateLoading}
                quoteRateText={rateLine || null}
                quoteVenueText={estimate ? "Flashnet Bridge" : null}
                quoteVenueTone="spark"
                // Marked "est." because /estimate omits the settlement cost that
                // the firm /quote includes — the two genuinely differ (a 10 USDC
                // bridge estimates 0.01 USDC but locks at ~0.06). Labelling it
                // stops the deposit screen's higher figure reading as a bug.
                quoteFeeText={estimateFee ? `est. ${estimateFee.text}` : null}
                warning={
                  !precisionAvailable
                    ? "Asset precision is unavailable for this bridge route. Choose another route or try again later."
                    : !isSparkConnected
                      ? "Spark wallet must be connected to receive cross-chain deposits."
                      : null
                }
                submitVariant={!estimate && !estimateLoading ? "default" : "cta"}
                submitDisabled={
                  !amount ||
                  !selectedRoute ||
                  !precisionAvailable ||
                  !isSparkConnected ||
                  quoteLoading
                }
                submitLabel={
                  quoteLoading
                    ? "Getting Quote…"
                    : !isSparkConnected
                      ? "Connect Spark Wallet First"
                      : "Get Quote"
                }
                submitIcon={
                  <Icon
                    name={quoteLoading ? "hourglass_top" : "receipt_long"}
                    className="text-icon-lg"
                  />
                }
                onFromTickerChange={handleFromOptionChange}
                onToTickerChange={handleToOptionChange}
                onFromInputChange={(raw) => setAmount(raw.replace(/[^0-9.]/g, ""))}
                onPercentageClick={() => {}}
                onFlip={handleFlip}
                onSubmit={() => void handleGetQuote()}
              />
            )}
          </div>
        )}

        {/* ================================================================
            Step 2: Deposit (show address + QR)
        ================================================================= */}
        {step === "deposit" && quote && (
          <div className="space-y-5">
            {/* Summary */}
            <div className="bg-card/70 rounded-xl p-4 space-y-3">
              {/* The swap itself, stated in full: real amounts, real tickers,
                  and the network each side lives on. */}
              <div className="flex items-stretch gap-2">
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-xxs uppercase tracking-wider text-white/35">You send</p>
                  <p className="flex items-center gap-1.5 text-sm font-semibold text-white">
                    {assetIconUrl(selectedAsset) && (
                      <img
                        src={assetIconUrl(selectedAsset)}
                        alt=""
                        className="size-4 shrink-0 rounded-full"
                      />
                    )}
                    <span className="truncate">
                      {formatSmallUnits(quote.amountIn, sourceDecimals)} {selectedAsset}
                    </span>
                  </p>
                  <p className="flex items-center gap-1 text-xxs text-white/40">
                    <img
                      src={chainIconUrl(selectedChain)}
                      alt=""
                      className="size-3 shrink-0 rounded-full"
                    />
                    {chainLabel(selectedChain)}
                  </p>
                </div>
                <div className="flex items-center px-1">
                  <Icon name="arrow_forward" className="text-base text-white/25" />
                </div>
                <div className="min-w-0 flex-1 space-y-1 text-right">
                  <p className="text-xxs uppercase tracking-wider text-white/35">
                    You receive (est.)
                  </p>
                  <p className="flex items-center justify-end gap-1.5 text-sm font-semibold text-primary">
                    <span className="truncate">~{formatDestOut(quote.estimatedOut)}</span>
                    {assetIconUrl(destAsset) && (
                      <img
                        src={assetIconUrl(destAsset)}
                        alt=""
                        className="size-4 shrink-0 rounded-full"
                      />
                    )}
                  </p>
                  <p className="flex items-center justify-end gap-1 text-xxs text-white/40">
                    <img
                      src={chainIconUrl("spark")}
                      alt=""
                      className="size-3 shrink-0 rounded-full"
                    />
                    Spark
                    {destFiat(quote.estimatedOut) ? ` · ${destFiat(quote.estimatedOut)}` : ""}
                  </p>
                </div>
              </div>

              <div className="h-px bg-white/8" />

              {rateLine && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">Rate</span>
                  <span className="truncate text-xs text-white/60 tabular-nums">{rateLine}</span>
                </div>
              )}
              {quoteRouteHops.length > 1 && (
                <div className="flex items-start justify-between gap-2">
                  <span className="shrink-0 text-xs text-muted-foreground">Route</span>
                  <OrchestraRoutePath
                    hops={quoteRouteHops}
                    sourceChain={selectedChain}
                    destChain="spark"
                  />
                </div>
              )}
              {quoteFee && (
                <div className="flex items-start justify-between gap-2">
                  {/* The real fee from the quote: absolute amount in the asset it
                      is actually charged in, and a share computed from this
                      swap's own amounts rather than the nominal bps. */}
                  <span className="text-xs text-muted-foreground">Bridge fee (locked)</span>
                  <span className="flex flex-col items-end leading-tight">
                    <span className="text-xs text-white/60 tabular-nums">{quoteFee.text}</span>
                    {quoteFee.note && (
                      <span className="text-xxs text-white/35">{quoteFee.note}</span>
                    )}
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">Expires in</span>
                <span
                  className={cn(
                    "text-sm font-medium tabular-nums",
                    quoteExpired
                      ? "text-danger"
                      : expiryMsLeft < 60_000
                        ? "text-warning"
                        : "text-white/60",
                  )}
                >
                  {quoteExpired ? "Expired" : expiryCountdown}
                </span>
              </div>
            </div>

            {/* Chain + asset label */}
            <p className="text-xs text-muted-foreground text-center flex items-center justify-center gap-1.5 flex-wrap">
              Send
              {assetIconUrl(selectedAsset) && (
                <img
                  src={assetIconUrl(selectedAsset)}
                  alt=""
                  className="size-4 rounded-full inline-block"
                />
              )}
              <span className="font-semibold text-muted-foreground">{selectedAsset}</span>
              on
              <img
                src={chainIconUrl(selectedChain)}
                alt=""
                className="size-4 rounded-full inline-block"
              />
              <span className="font-semibold text-muted-foreground">
                {chainLabel(selectedChain)}
              </span>
              to:
            </p>

            {/* QR Code */}
            <div className="flex flex-col items-center gap-3">
              <div className="relative flex flex-col items-center rounded-2xl border-2 border-transparent bg-white p-2">
                <QrCode value={toChecksumAddress(quote.depositAddress)} />
              </div>
            </div>

            {/* Address + copy */}
            <div className="flex items-center gap-2">
              <div className="flex-1 bg-card/70 rounded-xl px-3 py-2.5 overflow-hidden">
                <p className="text-xs text-white/80 font-mono break-all">
                  {toChecksumAddress(quote.depositAddress)}
                </p>
              </div>
              <button
                onClick={() => copyAddress(toChecksumAddress(quote.depositAddress))}
                className="shrink-0 p-2.5 rounded-xl bg-white/8 hover:bg-white/15 transition-colors"
              >
                <Icon
                  name={copied ? "check" : "content_copy"}
                  className="text-base text-white/60"
                />
              </button>
            </div>

            {/* Waiting indicator / expired notice */}
            {quoteExpired && refreshStopped ? (
              <div className="rounded-xl bg-danger/10 p-3 space-y-2.5">
                <p className="text-xs text-danger leading-snug">
                  {t("errors.bridgeQuoteRefreshStopped")}
                </p>
                <button
                  onClick={() => setRefreshFailures(0)}
                  className="w-full rounded-lg bg-white/8 py-2 text-xs font-semibold text-white/80 transition-colors hover:bg-white/15"
                >
                  {t("paymentsUx.retry")}
                </button>
              </div>
            ) : quoteExpired ? (
              <div className="rounded-xl bg-danger/10 p-3 space-y-2.5">
                <p className="text-xs text-danger leading-snug">
                  This quote has expired. Do not send to the address above — a fresh quote is on its
                  way.
                </p>
                <div className="flex items-center justify-center gap-2 py-1 text-danger/80">
                  <Spinner size="sm" tone="current" />
                  <span className="text-xs font-medium">Getting a new quote…</span>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-center gap-2 py-3 text-warning/80">
                <Spinner size="sm" tone="current" />
                <span className="text-sm font-medium">Waiting for deposit...</span>
              </div>
            )}

            {/* Manual txHash submit — optional speedup. Auto-detect polls
                submit({quoteId}) and picks the deposit up on its own; pasting
                the hash just confirms it immediately. */}
            <div className="bg-card/70 rounded-xl p-3 space-y-2.5">
              <p className="text-xxs text-white/40">
                Already sent? Paste your transaction hash to speed things up:
              </p>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={txHash}
                  onChange={(e) => setTxHash(e.target.value.trim())}
                  placeholder="0x..."
                  className="flex-1 bg-white/5 border border-transparent rounded-lg px-3 py-2 text-xs text-white font-mono placeholder:text-white/20 focus:outline-none focus:border-primary/25 transition-colors"
                />
                <button
                  onClick={handleManualSubmit}
                  disabled={!txHash || submitting}
                  className={cn(
                    "shrink-0 px-3 py-2 rounded-lg text-xs font-semibold transition-all",
                    !txHash || submitting
                      ? "bg-white/5 text-white/30 cursor-not-allowed"
                      : "bg-primary/20 text-primary hover:bg-primary/30",
                  )}
                >
                  {submitting ? "Submitting..." : "Submit"}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ================================================================
            Step 3: Order Tracking
        ================================================================= */}
        {step === "tracking" && order && (
          <OrchestraOrderTracker
            order={order}
            from={{
              ticker: selectedAsset,
              assetIconUrl: assetIconUrl(selectedAsset),
              chainIconUrl: chainIconUrl(selectedChain),
            }}
            to={{
              ticker: destAsset,
              assetIconUrl: assetIconUrl(destAsset),
              chainIconUrl: chainIconUrl("spark"),
            }}
            completionTitle="Bridge Complete!"
            completionSubtitle={`${destAsset} delivered to your Spark wallet`}
            receivedText={order.amountOut ? formatDestOut(order.amountOut) : undefined}
            stuck={stuckOnNonTerminal}
            pollError={statusPollError}
            onRefreshBalance={() => {
              refetchBalance();
              toast({
                title: "Refreshing balance",
                description: "Check the dashboard in a moment.",
              });
            }}
            onDone={() => {
              void clearBridgeSession();
              setCurrentView("dashboard");
            }}
          />
        )}
      </ScrollArea>

      <BottomNav
        activeView="dashboard"
        items={bottomNavItems}
        onChange={setCurrentView}
        className="[&>div]:justify-between [&>div]:px-2"
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Export (with error boundary wrapper pattern from Deposit)
// ---------------------------------------------------------------------------

export function Bridge() {
  return <BridgeInner />;
}
