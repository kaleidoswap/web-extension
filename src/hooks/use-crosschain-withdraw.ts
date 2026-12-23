/**
 * Cross-chain Withdraw lifecycle (Spark USDB/BTC → USDT/USDC on EVM/Solana).
 *
 * This is the mirror of the inline logic in Bridge.tsx, but for the reverse
 * direction. The crucial difference: the quote's `depositAddress` is a *Spark*
 * address that WE pay from the user's own Spark wallet — so instead of showing
 * a QR for the user to fund externally, we auto-execute an internal Spark send
 * and submit the resulting transfer id to Orchestra. One user action ("Withdraw")
 * therefore drives: create quote → send from Spark → submit order → track.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { log } from "@/lib/log";
import { useWalletStore } from "@/store/wallet-store";
import { useBalance } from "@/hooks/use-balance";
import { usePolling } from "@/hooks/use-polling";
import { useToast } from "kaleido-ui";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type {
  OrchestraRoute,
  OrchestraEstimate,
  OrchestraQuote,
  OrchestraOrder,
  OrchestraOrderStatus,
} from "@/protocols/spark/orchestra-client";
import {
  ORCHESTRA_AUTH_ERROR_CODE,
  ORCHESTRA_ORIGIN_ERROR_CODE,
} from "@/protocols/spark/orchestra-client";
import {
  toFixedDecimalUnits,
  fromFixedDecimalUnits,
  formatSmallUnits,
  TERMINAL_STATUSES,
  POLL_FAILURES_BEFORE_SURFACING,
  describePollFailure,
} from "@/lib/bridge/orchestra-ui";
import { formatBitcoin, type BitcoinUnit } from "@/lib/assets/bitcoin-units";
import {
  CURATED_WITHDRAW_CHAINS,
  WITHDRAW_DEST_TOKENS,
  SOURCE_ASSET_SYMBOL,
  familyForChain,
  isValidRecipientForFamily,
  type CrossChainFamily,
  type CrossChainSourceKey,
} from "@/lib/transfers/crosschain";
import { USDB_DECIMALS, BTC_DECIMALS } from "@/protocols/types/flashnet";
import { getKnownAsset } from "@/lib/assets/known-assets";
import { BTC_ASSET_ID } from "@/types/wallet";
import { getErrorMessage } from "@/lib/error";
import { useTranslateCaughtError } from "@/lib/errors/translate-caught-error";
import {
  clearCrossChainWithdrawSession,
  loadCrossChainWithdrawSession,
  saveCrossChainWithdrawSession,
} from "@/lib/crosschain-withdraw-session";
import type {
  CrossChainWithdrawPending,
  CrossChainWithdrawSession,
} from "@/lib/crosschain-withdraw-session";
import { recordCrossChainOrder } from "@/lib/crosschain-order-history";
import type { UnifiedAssetView } from "@/types/wallet";

export type CrossChainWithdrawStep = "configure" | "review" | "processing" | "tracking";

export interface UseCrossChainWithdrawArgs {
  /** Pasted/normalized recipient address to seed the form (may be empty). */
  recipientAddress: string;
  /** Address family of the seeded address — seeds the initial destination. */
  family: CrossChainFamily;
}

/** Which side of the swap the user pinned. */
export type CrossChainAmountMode = "send" | "receive";

/** Pull a Spark transfer id out of a send result, whatever the field name is.
 * Orchestra's `submit` accepts a Spark UUID / 32-hex / 64-hex token tx hash. */
export function pickSparkTxHash(result: unknown): string {
  const r = (result ?? {}) as Record<string, unknown>;
  const candidate =
    r.txId ?? // SparkAdapter.sendAsset (USDB/token path) returns { txId }
    r.txHash ??
    r.txid ??
    r.transferId ??
    r.id ??
    r.paymentHash ??
    r.payment_hash ??
    r.transfer_id;
  return typeof candidate === "string" ? candidate : "";
}

function normalizePositiveRawAmount(raw: string | undefined): string {
  if (!raw || !/^\d+$/.test(raw)) return "0";
  const units = BigInt(raw);
  return units > 0n ? units.toString() : "0";
}

/** Canonicalize the number-typed wallet balance before any BigInt/string use. */
export function walletBalanceToRawString(balance: number): string {
  if (!Number.isFinite(balance) || balance <= 0) return "0";
  return BigInt(Math.floor(balance)).toString();
}

/** Format a nonnegative source raw amount without throwing on external junk. */
export function formatWithdrawSourceAmount(
  raw: string,
  sourceKey: CrossChainSourceKey,
  btcDisplayUnit: BitcoinUnit,
): string {
  if (!/^\d+$/.test(raw)) return "Amount unavailable";
  return sourceKey === "BTC"
    ? formatBitcoin(BigInt(raw), btcDisplayUnit)
    : `${formatSmallUnits(raw, USDB_DECIMALS)} USDB`;
}

/** Convert a typed decimal amount to an exact smallest-unit integer string. */
export function toWithdrawRawAmount(amount: string, decimals: number): string {
  return normalizePositiveRawAmount(toFixedDecimalUnits(amount, decimals));
}

/**
 * Select the source amount a quote requires without crossing through number.
 * Exact-out must use the quote's source requirement; exact-in may fall back to
 * the already-exact input amount when an older quote omits amountIn.
 */
export function resolveWithdrawDepositAmount(
  quote: Pick<OrchestraQuote, "amountIn" | "requiredAmountIn">,
  amountMode: CrossChainAmountMode,
  amountRaw: string,
): string {
  if (amountMode === "receive") {
    const requiredIn = normalizePositiveRawAmount(quote.requiredAmountIn ?? quote.amountIn);
    if (requiredIn === "0") {
      throw new Error(
        "The quote didn't return a source amount for this exact-receive withdrawal. Please try again.",
      );
    }
    return requiredIn;
  }

  const quotedAmount = normalizePositiveRawAmount(quote.amountIn);
  return quotedAmount !== "0" ? quotedAmount : normalizePositiveRawAmount(amountRaw);
}

/** How far a locked quote may move above the reviewed cost: the quote's default slippage. */
const COST_TOLERANCE_PERCENT = 1n;

/** Whether an exact-receive quote costs more than the user agreed to on the review. */
export function exceedsReviewedCost(depositRaw: string, reviewedRaw: string): boolean {
  const reviewed = BigInt(normalizePositiveRawAmount(reviewedRaw));
  return BigInt(depositRaw) * 100n > reviewed * (100n + COST_TOLERANCE_PERCENT);
}

/** Whether a quote still describes the withdrawal it was requested for. */
export function quoteMatchesRequest(
  quote: Pick<OrchestraQuote, "targetAmountOut" | "maxAcceptedAmountIn">,
  amountMode: CrossChainAmountMode,
  amountRaw: string,
  depositRaw: string,
): boolean {
  if (amountMode === "send") return BigInt(depositRaw) <= BigInt(amountRaw);
  if (quote.targetAmountOut && quote.targetAmountOut !== amountRaw) return false;
  const maxIn = normalizePositiveRawAmount(quote.maxAcceptedAmountIn);
  return maxIn === "0" || BigInt(depositRaw) <= BigInt(maxIn);
}

/**
 * Spark's public payment/sendAsset contracts take number amounts. Reject an
 * unsupported integer before that boundary instead of silently rounding it.
 */
export function toSafeSparkSendAmount(raw: string, sourceAsset: string): number {
  if (!/^\d+$/.test(raw) || BigInt(raw) <= 0n) {
    throw new Error("The quote returned an invalid Spark deposit amount. Please try again.");
  }

  const units = BigInt(raw);
  const unsupportedRangeMessage =
    `This ${sourceAsset} withdrawal amount is too large for the Spark wallet. ` +
    "Enter a smaller amount.";
  if (units > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(unsupportedRangeMessage);
  }

  const amount = Number(units);
  if (!Number.isSafeInteger(amount)) {
    throw new Error(unsupportedRangeMessage);
  }
  return amount;
}

const STUCK_POLL_THRESHOLD = 30; // ~90 s at 3 s/poll

export function useCrossChainWithdraw({
  recipientAddress: initialRecipientAddress,
  family: initialFamily,
}: UseCrossChainWithdrawArgs) {
  const { toast } = useToast();
  const { t } = useTranslation();
  const translateError = useTranslateCaughtError();
  const assetInventory = useWalletStore((s) => s.assetInventory);
  const loadAssets = useWalletStore((s) => s.loadAssets);
  const accounts = useWalletStore((s) => s.accounts);
  const bitcoinUnit = useWalletStore((s) => s.bitcoinUnit);
  const { refetch: refetchBalance } = useBalance({ enabled: true });

  const isSparkConnected = accounts.SPARK.connected;

  // ---- Step / lifecycle state ----
  const [step, setStep] = useState<CrossChainWithdrawStep>("configure");
  const [routes, setRoutes] = useState<OrchestraRoute[]>([]);
  const [routesLoading, setRoutesLoading] = useState(true);

  // ---- Selection ----
  const [sourceKey, setSourceKey] = useState<CrossChainSourceKey>("USDB");
  const [destChain, setDestChain] = useState<string>(
    initialFamily === "solana" ? "solana" : "base",
  );
  const [destToken, setDestToken] = useState<string>("USDC");
  const [amount, setAmount] = useState("");
  // "send" pins the source amount (BTC/USDB); "receive" pins the destination
  // amount (USDC/USDT) and the source needed is derived from the quote.
  const [amountMode, setAmountMode] = useState<CrossChainAmountMode>("send");
  // Recipient is route-first now: the pasted address only seeds it, and the
  // user can switch the destination chain (and address) freely.
  const [recipientAddress, setRecipientAddress] = useState(initialRecipientAddress);

  // The destination family follows the SELECTED chain, not the pasted address —
  // so picking Solana requires a Solana address, and vice-versa.
  const family: CrossChainFamily = familyForChain(destChain) ?? initialFamily;
  const recipientValid = isValidRecipientForFamily(recipientAddress, family);

  // ---- Estimate / quote / order ----
  const [estimate, setEstimate] = useState<OrchestraEstimate | null>(null);
  const [estimateLoading, setEstimateLoading] = useState(false);
  const [quote, setQuote] = useState<OrchestraQuote | null>(null);
  const [order, setOrder] = useState<OrchestraOrder | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Exact-receive cost taken from a locked quote that came out above the
  // estimate. It replaces the estimate until the withdrawal changes.
  const [quotedCost, setQuotedCost] = useState<{ key: string; raw: string } | null>(null);

  const processingRef = useRef(false);
  const [pollAttempts, setPollAttempts] = useState(0);
  // Status-poll health. Surface a poll failure once it stops looking
  // transient — a swallowed failure leaves the tracker on a stale status
  // while the order completes server-side.
  const [pollError, setPollError] = useState<string | null>(null);
  const pollFailuresRef = useRef(0);
  const [sessionRestored, setSessionRestored] = useState(false);
  // A Spark transfer that already left the wallet but whose Orchestra
  // submitOrder has not yet succeeded. While set, submitWithdraw resumes the
  // submit with this exact txHash instead of re-quoting and re-sending funds.
  const [pendingSubmit, setPendingSubmit] = useState<CrossChainWithdrawPending | null>(null);
  // Spark tx hash of the funded order, kept so a terminal order can be recorded
  // to history with a link back to the send (survives popup reopen via session).
  const [orderSparkTxHash, setOrderSparkTxHash] = useState<string | null>(null);

  // Make sure the wallet asset inventory is loaded (source balances + ids).
  useEffect(() => {
    void loadAssets();
  }, [loadAssets]);

  // ---- Load routes (Spark-source, curated) ----
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const all = await backgroundApi.orchestraGetRoutes();
        if (cancelled) return;
        setRoutes(all.filter((r) => r.sourceChain?.toLowerCase() === "spark"));
      } catch (err) {
        log.error("[CrossChainWithdraw] failed to load routes:", err);
      } finally {
        if (!cancelled) setRoutesLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Load a paid-but-unsubmitted withdrawal, so that the Withdraw action resumes
  // its submit (no re-send).
  const resumePending = useCallback(
    (saved: CrossChainWithdrawSession, pending: CrossChainWithdrawPending) => {
      setRecipientAddress(saved.recipientAddress);
      setSourceKey(saved.sourceKey);
      setDestChain(saved.destChain);
      setDestToken(saved.destToken);
      setPendingSubmit(pending);
      setStep("configure");
    },
    [],
  );

  // ---- Restore an in-flight order for THIS recipient ----
  useEffect(() => {
    if (sessionRestored) return;
    let cancelled = false;
    (async () => {
      const saved = await loadCrossChainWithdrawSession();
      if (cancelled) return;
      if (saved && saved.recipientAddress === recipientAddress) {
        setSourceKey(saved.sourceKey);
        setDestChain(saved.destChain);
        setDestToken(saved.destToken);
        if (saved.sparkTxHash) setOrderSparkTxHash(saved.sparkTxHash);
        if (saved.order) {
          setOrder(saved.order);
          setStep("tracking");
        } else if (saved.pending) {
          // Funds already left the wallet in a prior popup session but the
          // order never submitted.
          resumePending(saved, saved.pending);
          setError(
            "A previous withdrawal was paid but not submitted. Tap Withdraw to finish it — you won't be charged twice.",
          );
        }
      }
      setSessionRestored(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionRestored, recipientAddress, resumePending]);

  // ---- Derived: which chains/tokens are actually offered ----
  // ALL curated destination chains are offered (EVM + Solana), not just the
  // pasted address's family — the user picks the route first, then supplies a
  // matching address. A chain is shown when Orchestra has at least one
  // Spark-source route into it; until routes load we show the full curated set.
  const availableChains = useMemo(() => {
    if (routes.length === 0) return CURATED_WITHDRAW_CHAINS;
    const inRoutes = new Set(routes.map((r) => r.destinationChain?.toLowerCase()));
    const filtered = CURATED_WITHDRAW_CHAINS.filter((c) => inRoutes.has(c.chain));
    return filtered.length > 0 ? filtered : CURATED_WITHDRAW_CHAINS;
  }, [routes]);

  const availableTokens = useMemo<string[]>(() => {
    const fallback: string[] = [...WITHDRAW_DEST_TOKENS];
    if (routes.length === 0) return fallback;
    const tokens = new Set(
      routes
        .filter((r) => r.destinationChain?.toLowerCase() === destChain.toLowerCase())
        .map((r) => r.destinationAsset?.toUpperCase()),
    );
    const filtered = fallback.filter((t) => tokens.has(t));
    return filtered.length > 0 ? filtered : fallback;
  }, [routes, destChain]);

  // Keep destChain/destToken valid as availability changes.
  useEffect(() => {
    if (availableChains.length && !availableChains.some((c) => c.chain === destChain)) {
      setDestChain(availableChains[0].chain);
    }
  }, [availableChains, destChain]);
  useEffect(() => {
    if (availableTokens.length && !availableTokens.includes(destToken)) {
      setDestToken(availableTokens[0]);
    }
  }, [availableTokens, destToken]);

  // ---- Derived: source asset from the Spark inventory ----
  const sourceAsset: UnifiedAssetView | null = useMemo(() => {
    const spark = assetInventory.filter((a) => a.accountId === "SPARK");
    if (sourceKey === "BTC") {
      return spark.find((a) => a.isNativeBtc || a.asset_id === BTC_ASSET_ID) ?? null;
    }
    return (
      spark.find(
        (a) =>
          a.accountNetwork === accounts.SPARK.network &&
          getKnownAsset("SPARK", a.accountNetwork, a.asset_id)?.ticker === "USDB",
      ) ?? null
    );
  }, [accounts.SPARK.network, assetInventory, sourceKey]);

  const sourceDecimals = sourceKey === "BTC" ? BTC_DECIMALS : USDB_DECIMALS;
  const sourceSpendableRaw = sourceAsset?.balance.spendable ?? 0;
  const sourceSpendableRawString = walletBalanceToRawString(sourceSpendableRaw);

  // BTC amounts follow the wallet's unit preference instead of being hardcoded
  // to whole BTC — a sats-denominated wallet typing "5000" means 5000 sats, and
  // reading "0.00005 BTC" back is the kind of mismatch that gets a decimal place
  // wrong. Anything other than the BTC preference (sats / ₿-only / fiat) is
  // entered and shown in sats.
  const btcDisplayUnit: BitcoinUnit = bitcoinUnit === "BTC" ? "BTC" : "sats";
  const sourceUnitLabel = sourceKey === "BTC" ? btcDisplayUnit : "USDB";
  /** Decimals the *input field* is denominated in (sats → 0, BTC → 8). */
  const sourceInputDecimals =
    sourceKey === "BTC" ? (btcDisplayUnit === "BTC" ? BTC_DECIMALS : 0) : USDB_DECIMALS;

  /** Format a source amount (smallest units) with its unit label. */
  const formatSourceAmount = useCallback(
    (raw: string): string => formatWithdrawSourceAmount(raw, sourceKey, btcDisplayUnit),
    [sourceKey, btcDisplayUnit],
  );

  /** Value the "Max" button writes into the amount field, in input units. */
  const maxAmountInputValue =
    sourceInputDecimals === 0
      ? sourceSpendableRawString
      : fromFixedDecimalUnits(sourceSpendableRawString, sourceInputDecimals);

  const selectedRoute = useMemo(
    () =>
      routes.find(
        (r) =>
          r.destinationChain?.toLowerCase() === destChain.toLowerCase() &&
          r.destinationAsset?.toUpperCase() === destToken.toUpperCase() &&
          r.sourceAsset?.toUpperCase() === SOURCE_ASSET_SYMBOL[sourceKey],
      ) ?? null,
    [routes, destChain, destToken, sourceKey],
  );
  const destDecimals = selectedRoute?.destination?.decimals ?? 6;

  // Exact-out ("You receive") is a per-route capability the routes endpoint
  // advertises. Offering it on an ineligible route makes the quote 400 with
  // `unsupported_amount_mode`, so gate the UI on it.
  const receiveModeSupported = !!selectedRoute?.exactOutEligible;
  useEffect(() => {
    if (!receiveModeSupported && amountMode === "receive") setAmountMode("send");
  }, [receiveModeSupported, amountMode]);

  // The typed amount is in the pinned side's units: the source *input* unit
  // when the user pins "You send" (sats or BTC per preference), destination
  // decimals when they pin "You receive".
  const inputDecimals = amountMode === "send" ? sourceInputDecimals : destDecimals;
  const amountRaw = useMemo(
    () => toWithdrawRawAmount(amount, inputDecimals),
    [amount, inputDecimals],
  );

  // In exact-out ("receive") mode the source amount to spend isn't known until
  // the estimate/quote returns `requiredAmountIn`.
  const costKey = [sourceKey, destChain, destToken, amountRaw].join(":");
  const requiredSourceRaw =
    amountMode !== "receive"
      ? "0"
      : quotedCost?.key === costKey
        ? quotedCost.raw
        : estimateLoading
          ? "0"
          : normalizePositiveRawAmount(estimate?.requiredAmountIn);
  // An exact-receive withdrawal cannot be reviewed before its cost is known.
  const costKnown = amountMode === "send" || requiredSourceRaw !== "0";

  const exceedsBalance =
    amountMode === "send"
      ? amountRaw !== "0" && BigInt(amountRaw) > BigInt(sourceSpendableRawString)
      : requiredSourceRaw !== "0" && BigInt(requiredSourceRaw) > BigInt(sourceSpendableRawString);

  // ---- Live estimate (debounced) ----
  // "receive" mode must still estimate when the amount looks over-balance —
  // the source cost (requiredAmountIn) is only known from the estimate itself,
  // so gating on exceedsBalance there would be circular.
  // Kept alive through "review" too: the review screen renders the estimate, and
  // tearing it down on step change would blank the numbers being confirmed.
  const estimateEnabled =
    (step === "configure" || step === "review") &&
    amountRaw !== "0" &&
    !(amountMode === "send" && exceedsBalance);
  useEffect(() => {
    if (!estimateEnabled) {
      setEstimate(null);
      setEstimateLoading(false);
      return;
    }
    let cancelled = false;
    setEstimateLoading(true);
    const handle = setTimeout(async () => {
      try {
        const est = await backgroundApi.orchestraGetEstimate({
          sourceChain: "spark",
          sourceAsset: SOURCE_ASSET_SYMBOL[sourceKey],
          destinationChain: destChain,
          destinationAsset: destToken,
          amount: amountRaw,
          ...(amountMode === "receive"
            ? { amountMode: "exact_out" as const, targetAmountOut: amountRaw }
            : {}),
        });
        if (!cancelled) setEstimate(est);
      } catch {
        if (!cancelled) setEstimate(null);
      } finally {
        if (!cancelled) setEstimateLoading(false);
      }
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [estimateEnabled, amountRaw, amountMode, sourceKey, destChain, destToken]);

  const isOrchestraAuthError = (err: unknown): boolean =>
    err instanceof Error && err.message.includes(ORCHESTRA_AUTH_ERROR_CODE);

  // Submit (or re-submit) an already-paid transfer to Orchestra. This NEVER
  // moves funds — it only calls submitOrder with the existing sparkTxHash, so
  // it is safe to retry after a submit failure or a popup reopen.
  const finalizeSubmit = useCallback(
    async (pending: CrossChainWithdrawPending) => {
      const submitRes = await backgroundApi.orchestraSubmitOrder({
        quoteId: pending.quoteId,
        // Only send a tx hash when we actually captured one. An empty string is
        // not a valid hash and the API may reject it; omitting it lets Orchestra
        // auto-detect the deposit from quoteId + sourceSparkAddress instead.
        ...(pending.sparkTxHash ? { sparkTxHash: pending.sparkTxHash } : {}),
        sourceSparkAddress: pending.sourceSparkAddress,
      });

      const newOrder: OrchestraOrder = {
        id: submitRes.orderId,
        quoteId: pending.quoteId,
        status: submitRes.status as OrchestraOrderStatus,
        recipientAddress,
        // REQUIRED to read status later — client keys can't poll without it.
        readToken: submitRes.readToken,
      };
      setOrder(newOrder);
      setOrderSparkTxHash(pending.sparkTxHash);
      setPendingSubmit(null);
      setStep("tracking");
      void saveCrossChainWithdrawSession({
        recipientAddress,
        family,
        destChain,
        destToken,
        sourceKey,
        order: newOrder,
        sparkTxHash: pending.sparkTxHash,
        savedAt: Date.now(),
      });
      // Save the swap the moment the order exists, not when it settles: the
      // popup can be closed and the status endpoint can be unreadable, and in
      // either case the user must still be able to see that funds left.
      void recordCrossChainOrder({
        orderId: newOrder.id,
        direction: "withdraw",
        status: newOrder.status,
        sourceChain: "spark",
        sourceAsset: SOURCE_ASSET_SYMBOL[sourceKey],
        sourceKey,
        sourceAmountRaw: pending.sourceAmountRaw,
        sourceDecimals,
        destChain,
        destToken,
        destDecimals: selectedRoute?.destination?.decimals,
        destFamily: family,
        recipientAddress,
        sparkTxHash: pending.sparkTxHash || undefined,
        createdAt: Date.now(),
        completedAt: Date.now(),
      });
      setTimeout(() => refetchBalance(), 1500);
      toast({ title: "Withdrawal submitted", description: "Tracking your cross-chain transfer…" });
    },
    [
      recipientAddress,
      family,
      destChain,
      destToken,
      selectedRoute,
      sourceKey,
      sourceDecimals,
      refetchBalance,
      toast,
    ],
  );

  // ---- The single "Withdraw" action: quote → send → submit → track ----
  const submitWithdraw = useCallback(async () => {
    if (processingRef.current) return;
    // The resume path (funds already sent) doesn't need amount/balance checks.
    if (
      !pendingSubmit &&
      (!isSparkConnected ||
        amountRaw === "0" ||
        !costKnown ||
        exceedsBalance ||
        !sourceAsset ||
        !recipientValid)
    ) {
      return;
    }
    processingRef.current = true;
    setError(null);
    setStep("processing");
    // Local mirror of pendingSubmit so the catch block can tell whether funds
    // already left the wallet in THIS invocation (state updates aren't visible
    // in the current closure). If set, we must never re-send.
    let paid: CrossChainWithdrawPending | null = pendingSubmit;
    try {
      // Resume: a prior attempt already paid; just (re)submit that transfer.
      if (paid) {
        await finalizeSubmit(paid);
        return;
      }

      // One withdrawal is remembered at a time: paying another would drop the
      // only record that can finish the earlier one.
      const saved = await loadCrossChainWithdrawSession();
      if (saved?.pending) {
        resumePending(saved, saved.pending);
        setError(t("errors.crossChainFinishPending"));
        return;
      }

      const sparkAddr = await backgroundApi.getReceiveAddress("SPARK", "SPARK");
      const sourceSparkAddress = sparkAddr?.address ?? (sparkAddr as unknown as string);

      const createdQuote = await backgroundApi.orchestraCreateQuote({
        sourceChain: "spark",
        sourceAsset: SOURCE_ASSET_SYMBOL[sourceKey],
        destinationChain: destChain,
        destinationAsset: destToken,
        amount: amountRaw,
        recipientAddress,
        ...(amountMode === "receive"
          ? { amountMode: "exact_out" as const, targetAmountOut: amountRaw }
          : {}),
      });
      setQuote(createdQuote);

      // The amount to actually send, in SOURCE smallest-units.
      //  - send (exact-in): `amountRaw` is already in source units and should
      //    equal the quote's amountIn; falling back to it is safe.
      //  - receive (exact-out): the source amount is the quote's
      //    requiredAmountIn. Here `amountRaw` is the DESTINATION output in
      //    DESTINATION decimals, so it must NEVER be used as a source amount —
      //    doing so can send orders of magnitude too much (e.g. treating
      //    100 USDC as 100,000,000 sats). A missing/zero requiredAmountIn is a
      //    hard error, not a fallback.
      const depositAmountRaw = resolveWithdrawDepositAmount(createdQuote, amountMode, amountRaw);
      if (!quoteMatchesRequest(createdQuote, amountMode, amountRaw, depositAmountRaw)) {
        throw new Error(t("errors.crossChainQuoteMismatch"));
      }
      // The locked quote is what gets paid: a cost above the one on the review
      // goes back there for a new confirmation.
      if (amountMode === "receive" && exceedsReviewedCost(depositAmountRaw, requiredSourceRaw)) {
        setQuotedCost({ key: costKey, raw: depositAmountRaw });
        setError(
          t("errors.crossChainCostChanged", { amount: formatSourceAmount(depositAmountRaw) }),
        );
        setStep("review");
        return;
      }
      // Both public Spark send contracts take number amounts. This is the sole
      // raw-string → number conversion in the withdrawal execution path.
      const depositAmount = toSafeSparkSendAmount(depositAmountRaw, sourceKey);
      // Re-check against the live balance before moving funds — the quote can
      // price above the user's spendable.
      if (BigInt(depositAmountRaw) > BigInt(sourceSpendableRawString)) {
        throw new Error(
          `Quote needs ${formatSourceAmount(depositAmountRaw)} but only ` +
            `${formatSourceAmount(sourceSpendableRawString)} is spendable.`,
        );
      }

      // Refuse to pay an already-expired quote (or one with an invalid expiry
      // timestamp) or a quote requiring a deposit memo that Spark sends omit.
      const expiresAtMs = new Date(createdQuote.expiresAt).getTime();
      const priceValidUntilMs = createdQuote.priceValidUntil
        ? new Date(createdQuote.priceValidUntil).getTime()
        : null;
      const effectiveDeadlineMs =
        priceValidUntilMs !== null && Number.isFinite(priceValidUntilMs)
          ? Math.min(expiresAtMs, priceValidUntilMs)
          : expiresAtMs;
      if (!Number.isFinite(effectiveDeadlineMs) || effectiveDeadlineMs <= Date.now()) {
        throw new Error("Quote expired before payment was sent. Please request a fresh quote.");
      }
      if (createdQuote.depositMemo && createdQuote.depositMemo.trim().length > 0) {
        throw new Error("This withdrawal route requires a deposit memo, which is not supported.");
      }

      // Pay the quote's Spark deposit address from our own Spark wallet.
      let sparkTxHash = "";
      if (sourceKey === "USDB") {
        const res = await backgroundApi.sendRgbAsset({
          assetId: sourceAsset!.asset_id,
          amount: depositAmount,
          recipientId: createdQuote.depositAddress,
          assignment: { type: "Fungible", value: depositAmount },
          transportEndpoints: [],
          feeRate: 0,
          protocol: "SPARK",
        });
        sparkTxHash = pickSparkTxHash(res);
      } else {
        const res = await backgroundApi.sendPayment(
          { invoice: createdQuote.depositAddress, amount: depositAmount },
          "SPARK",
        );
        sparkTxHash = pickSparkTxHash(res);
      }

      // Funds have now left the wallet (the send above resolved without
      // throwing). Persist the paid transfer BEFORE the submit so a submit
      // failure — or the popup being closed — can resume by re-submitting
      // rather than paying again. Orchestra auto-detects the deposit from
      // quoteId + sourceSparkAddress, so a missing/unrecognized tx id is NOT a
      // reason to throw here: throwing would leave the sent funds with no
      // resume record (stranded). Persist and submit regardless.
      if (!sparkTxHash) {
        log.warn(
          "[CrossChainWithdraw] Spark transfer returned no recognizable tx id; " +
            "persisting paid record and submitting by quoteId",
        );
      }
      paid = {
        quoteId: createdQuote.quoteId,
        sparkTxHash,
        sourceSparkAddress,
        sourceAmountRaw: depositAmountRaw,
      };
      setPendingSubmit(paid);
      await saveCrossChainWithdrawSession({
        recipientAddress,
        family,
        destChain,
        destToken,
        sourceKey,
        pending: paid,
        savedAt: Date.now(),
      });

      await finalizeSubmit(paid);
    } catch (err: unknown) {
      log.error("[CrossChainWithdraw] submit failed:", err);
      setStep("configure");
      if (isOrchestraAuthError(err)) {
        setError("Cross-chain service is not configured or unavailable. Please try again later.");
        toast({
          title: "Withdrawal unavailable",
          description: "The cross-chain service is not configured or is temporarily unavailable.",
          variant: "destructive",
        });
      } else if (!paid && getErrorMessage(err).includes("unsupported_amount_mode")) {
        // Belt-and-suspenders: the route doesn't support exact-out (should be
        // gated in the UI). Revert to "send" and tell the user — no funds moved.
        setAmountMode("send");
        setError("This route can't target an exact received amount. Enter the amount to send.");
        toast({
          title: "Switch to send amount",
          description: "This route doesn't support a fixed received amount.",
          variant: "destructive",
        });
      } else {
        // Kept on the raw (untranslated) message: {{message}} inside
        // errors.crossChainSubmitFailedAfterPay is interpolated as-is, and
        // the toast description below is meant to show the technical detail.
        const msg = getErrorMessage(err);
        // `paid` set means the Spark transfer already succeeded and only the
        // submit failed — retrying resumes it without re-sending funds.
        setError(
          paid
            ? t("errors.crossChainSubmitFailedAfterPay", { message: translateError(err) })
            : translateError(err),
        );
        toast({
          title: paid ? "Submit failed — retry to finish" : "Withdrawal failed",
          description: msg,
          variant: "destructive",
        });
      }
    } finally {
      processingRef.current = false;
    }
  }, [
    pendingSubmit,
    finalizeSubmit,
    resumePending,
    isSparkConnected,
    amountRaw,
    requiredSourceRaw,
    costKey,
    costKnown,
    exceedsBalance,
    sourceAsset,
    sourceKey,
    destChain,
    destToken,
    recipientAddress,
    recipientValid,
    amountMode,
    sourceSpendableRawString,
    formatSourceAmount,
    family,
    toast,
    t,
    translateError,
  ]);

  // A cross-chain withdrawal is irreversible and priced by a third party, so it
  // gets an explicit review step: the configure screen's action lands here, and
  // only "Confirm" calls submitWithdraw(). The resume path (funds already sent,
  // submit outstanding) skips review — it moves no money.
  const beginReview = useCallback(() => {
    if (pendingSubmit) {
      void submitWithdraw();
      return;
    }
    if (
      !isSparkConnected ||
      amountRaw === "0" ||
      !costKnown ||
      exceedsBalance ||
      !sourceAsset ||
      !recipientValid
    ) {
      return;
    }
    setError(null);
    setStep("review");
  }, [
    pendingSubmit,
    submitWithdraw,
    isSparkConnected,
    amountRaw,
    costKnown,
    exceedsBalance,
    sourceAsset,
    recipientValid,
  ]);

  const cancelReview = useCallback(() => {
    setStep("configure");
  }, []);

  // ---- Poll order status while tracking ----
  const isPollingStatus = step === "tracking" && !!order && !TERMINAL_STATUSES.has(order.status);

  useEffect(() => {
    if (step !== "tracking") setPollAttempts(0);
  }, [step]);

  usePolling(
    async () => {
      if (!order) return;
      setPollAttempts((n) => n + 1);
      try {
        const updated = await backgroundApi.orchestraGetStatus({
          id: order.id,
          // Client keys can't read status without the per-order token.
          readToken: order.readToken,
        });
        pollFailuresRef.current = 0;
        setPollError(null);
        const incomingStatus = (updated?.status ?? "").toString().toLowerCase() as
          OrchestraOrderStatus | "";
        const merged: OrchestraOrder = {
          ...order,
          ...updated,
          status: (incomingStatus || order.status) as OrchestraOrderStatus,
        };
        setOrder(merged);
        // Keep the history entry (written at submit) in step with the live
        // status — a merging upsert, so a poll that reports no amounts can't
        // erase the ones captured earlier.
        void recordCrossChainOrder({
          orderId: merged.id,
          direction: "withdraw",
          status: merged.status,
          sourceChain: "spark",
          sourceAsset: SOURCE_ASSET_SYMBOL[sourceKey],
          sourceKey,
          sourceAmountRaw: merged.amountIn,
          sourceDecimals,
          destChain,
          destToken,
          destAmountRaw: merged.amountOut,
          destDecimals: selectedRoute?.destination?.decimals,
          destFamily: family,
          recipientAddress,
          sparkTxHash: orderSparkTxHash ?? undefined,
          completedAt: Date.now(),
        });
        if (TERMINAL_STATUSES.has(merged.status)) {
          // History is written above, so it's safe to drop the in-flight session.
          void clearCrossChainWithdrawSession();
          if (incomingStatus === "completed") {
            toast({
              title: "Withdrawal complete!",
              description: t("toasts.crossChainDelivered", { token: destToken, chain: destChain }),
            });
            setTimeout(() => refetchBalance(), 1500);
          } else {
            toast({
              title: t("toasts.orderStatus", { status: incomingStatus }),
              description: "Cross-chain withdrawal did not complete.",
              variant: "destructive",
            });
          }
        } else {
          void saveCrossChainWithdrawSession({
            recipientAddress,
            family,
            destChain,
            destToken,
            sourceKey,
            order: merged,
            sparkTxHash: orderSparkTxHash ?? undefined,
            savedAt: Date.now(),
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log.warn("[CrossChainWithdraw] status poll failed", msg);
        pollFailuresRef.current += 1;
        // A missing-Origin rejection is deterministic — no amount of retrying
        // fixes it, so report it on the first failure. Everything else gets a
        // few attempts before we bother the user.
        if (
          msg.includes(ORCHESTRA_ORIGIN_ERROR_CODE) ||
          pollFailuresRef.current >= POLL_FAILURES_BEFORE_SURFACING
        ) {
          setPollError(describePollFailure(msg));
        }
      }
    },
    3000,
    isPollingStatus,
  );

  const stuck = isPollingStatus && pollAttempts >= STUCK_POLL_THRESHOLD;

  const reset = useCallback(() => {
    void clearCrossChainWithdrawSession();
    setStep("configure");
    setQuote(null);
    setOrder(null);
    setPendingSubmit(null);
    setOrderSparkTxHash(null);
    setAmount("");
    setEstimate(null);
    setQuotedCost(null);
    setError(null);
  }, []);

  // With a pending (paid-but-unsubmitted) transfer, the action resumes the
  // submit and needs no amount/balance — otherwise it's the normal quote path,
  // which also requires a valid recipient for the chosen chain's family.
  const canSubmit =
    !!pendingSubmit ||
    (isSparkConnected &&
      amountRaw !== "0" &&
      costKnown &&
      !exceedsBalance &&
      !!sourceAsset &&
      !!selectedRoute &&
      recipientValid);

  return {
    step,
    routes,
    routesLoading,
    isSparkConnected,
    // selection
    sourceKey,
    setSourceKey,
    destChain,
    setDestChain,
    destToken,
    setDestToken,
    amount,
    setAmount,
    amountMode,
    setAmountMode,
    receiveModeSupported,
    // recipient (route-first: editable, family follows the chain)
    recipientAddress,
    setRecipientAddress,
    recipientValid,
    family,
    // derived
    availableChains,
    availableTokens,
    sourceAsset,
    sourceDecimals,
    sourceSpendableRaw,
    sourceSpendableRawString,
    destDecimals,
    exceedsBalance,
    amountRaw,
    requiredSourceRaw,
    // BTC-unit-aware presentation of the source side
    sourceUnitLabel,
    formatSourceAmount,
    maxAmountInputValue,
    /** Decimals the amount field accepts (0 → integers only, e.g. sats). */
    amountInputDecimals: inputDecimals,
    // async data
    estimate,
    estimateLoading,
    quote,
    order,
    error,
    // actions
    canSubmit,
    beginReview,
    cancelReview,
    submitWithdraw,
    reset,
    // true when funds were already sent and the action will resume the submit
    hasPendingSubmit: !!pendingSubmit,
    // tracking
    stuck,
    pollError,
    refetchBalance,
  };
}
