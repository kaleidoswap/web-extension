import { decodeSparkAddress } from "@buildonspark/spark-sdk";
import type { IProtocolAdapter } from "@/protocols/base/IProtocolAdapter";
import * as orchestra from "@/protocols/spark/orchestra-client";
import { DEFAULT_SLIPPAGE_BPS, USDB_TOKEN_ADDRESS } from "@/protocols/types/flashnet";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { decodeSparkAddressNetwork } from "@/lib/transfers/spark-address";
import { recordCrossChainOrder } from "@/lib/crosschain-order-history";
import {
  SPARK_SWAP_ASSETS,
  sparkPrice,
  sparkRoute,
  sparkUnits,
  type SparkReview,
  type SparkSwapAsset,
  type SparkSwapState,
} from "@/lib/swap/orchestra-spark";

const REVIEW = STORAGE_KEYS.ORCHESTRA_SPARK_REVIEW;
const PENDING = STORAGE_KEYS.ORCHESTRA_SPARK_PENDING;

interface ReviewRecord extends SparkReview {
  sourceAsset: SparkSwapAsset;
  amountIn: number;
  address: string;
  depositAddress: string;
  quoteToken?: string;
}

interface PendingSwap extends SparkSwapState {
  address: string;
  createdAt: number;
  quoteToken?: string;
  orderToken?: string;
  sparkTxHash?: string;
  submitKey: string;
  sent: boolean;
}

// Fund and reconcile must never race a second popup or one another.
let queue = Promise.resolve();
function serialized<T>(work: () => Promise<T>): Promise<T> {
  const result = queue.then(work);
  queue = result.then(
    () => {},
    () => {},
  );
  return result;
}

async function sparkAddress(adapter: IProtocolAdapter): Promise<string> {
  const { address } = await adapter.getReceiveAddress("SPARK");
  if (decodeSparkAddressNetwork(address) !== "mainnet") throw new Error("Spark mainnet required");
  return address;
}

export async function prepareSparkSwap(
  adapter: IProtocolAdapter,
  sourceAsset: SparkSwapAsset,
  amount: number,
): Promise<SparkReview> {
  const address = await sparkAddress(adapter);
  const quote = await orchestra.createQuote({
    ...sparkRoute(sourceAsset),
    amount: String(amount),
    amountMode: "exact_in",
    recipientAddress: address,
    refundAddress: address,
    slippageBps: DEFAULT_SLIPPAGE_BPS,
  });
  const price = sparkPrice(sourceAsset, quote);
  // Allow the transfer time to reach Orchestra before its pricing window closes.
  const expiresAt =
    Math.min(
      Date.parse(quote.expiresAt),
      quote.priceValidUntil ? Date.parse(quote.priceValidUntil) : Infinity,
    ) - 5_000;
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now())
    throw new Error("Orchestra quote expired");
  if (
    !quote.quoteId ||
    quote.amountIn !== String(amount) ||
    quote.depositMemo ||
    decodeSparkAddressNetwork(quote.depositAddress) !== "mainnet" ||
    quote.depositAddress === address ||
    (quote.recipientAddress && quote.recipientAddress !== address) ||
    (quote.slippageBps != null && quote.slippageBps > DEFAULT_SLIPPAGE_BPS)
  ) {
    throw new Error("Unexpected Orchestra deposit instructions");
  }
  // The adapter dispatches invoices, Lightning and on-chain addresses via
  // different paths. Only a plain Spark deposit address is valid here.
  const destination = decodeSparkAddress(quote.depositAddress, "MAINNET");
  if (destination.sparkInvoiceFields || destination.network !== "MAINNET") {
    throw new Error("Expected a Spark deposit address");
  }
  const minimum = quote.lockedMinAmountOut ?? quote.minimumAmountOut ?? quote.minAmountOut;
  const minimumOut = minimum == null ? undefined : sparkUnits(minimum);
  if (minimumOut !== undefined && minimumOut > price.amountOut)
    throw new Error("Invalid Orchestra minimum");
  const review: SparkReview = { ...price, quoteId: quote.quoteId, expiresAt, minimumOut };
  const record: ReviewRecord = {
    ...review,
    sourceAsset,
    amountIn: amount,
    address,
    depositAddress: quote.depositAddress,
    quoteToken: quote.readToken,
  };
  await chrome.storage.session.set({ [REVIEW]: record });
  return review;
}

async function loadPending(): Promise<PendingSwap | undefined> {
  return (await chrome.storage.local.get(PENDING))[PENDING];
}

function savePending(swap: PendingSwap) {
  return chrome.storage.local.set({ [PENDING]: swap });
}

// Never return deposit instructions or read tokens to the popup or Activity.
function view(swap: PendingSwap): SparkSwapState {
  const { quoteId, sourceAsset, amountIn, orderId, status, amountOut } = swap;
  return { quoteId, sourceAsset, amountIn, orderId, status, amountOut };
}

async function record(swap: PendingSwap, destinationTxHash?: string) {
  const { destinationAsset } = sparkRoute(swap.sourceAsset);
  await recordCrossChainOrder({
    orderId: swap.orderId ?? swap.quoteId,
    direction: "swap",
    status: swap.status,
    sourceChain: "spark",
    sourceAsset: swap.sourceAsset,
    sourceAmountRaw: String(swap.amountIn),
    sourceDecimals: SPARK_SWAP_ASSETS[swap.sourceAsset].decimals,
    destChain: "spark",
    destToken: destinationAsset,
    destAmountRaw: swap.amountOut,
    destDecimals: SPARK_SWAP_ASSETS[destinationAsset].decimals,
    sparkTxHash: swap.sparkTxHash,
    destinationTxHash,
    createdAt: swap.createdAt,
    completedAt: Date.now(),
  });
}

async function submit(swap: PendingSwap) {
  const result = await orchestra.submitOrder(
    {
      quoteId: swap.quoteId,
      sourceSparkAddress: swap.address,
      ...(swap.sparkTxHash ? { sparkTxHash: swap.sparkTxHash } : {}),
    },
    swap.submitKey,
  );
  if (!result.orderId) throw new Error("Missing Orchestra order ID");
  swap.orderId = result.orderId;
  swap.orderToken = result.readToken;
  await savePending(swap);
  await record(swap);
}

export function fundSparkSwap(adapter: IProtocolAdapter, quoteId: string): Promise<SparkSwapState> {
  return serialized(async () => {
    const pending = await loadPending();
    if (pending) {
      if (pending.address !== (await sparkAddress(adapter)))
        throw new Error("Spark account changed");
      if (pending.quoteId === quoteId) return view(pending);
      throw new Error("An earlier Spark swap is still pending. Reopen Swap to check it.");
    }
    const review: ReviewRecord | undefined = (await chrome.storage.session.get(REVIEW))[REVIEW];
    if (!review || review.quoteId !== quoteId) throw new Error("Refresh the Orchestra quote");
    const { sourceAsset, amountIn, address, depositAddress } = review;
    const sendToken = adapter.sendAsset?.bind(adapter);
    if (sourceAsset === "USDB" && !sendToken) throw new Error("Spark token sends unavailable");
    const assetId = sourceAsset === "BTC" ? "BTC" : USDB_TOKEN_ADDRESS.mainnet;
    await adapter.refreshBalances();
    const available = (await adapter.getAssetBalance(assetId)).available;
    if (!Number.isSafeInteger(available) || amountIn > available)
      throw new Error("Insufficient Spark balance");
    if (address !== (await sparkAddress(adapter))) throw new Error("Spark account changed");
    if (review.expiresAt <= Date.now()) throw new Error("Orchestra quote expired");
    const swap: PendingSwap = {
      quoteId,
      sourceAsset,
      amountIn,
      address,
      status: "processing",
      createdAt: Date.now(),
      submitKey: `submit:${crypto.randomUUID()}`,
      quoteToken: review.quoteToken,
      sent: false,
    };
    // Consume the reviewed quote and journal the intent BEFORE dispatch. Even a
    // worker restart between the transfer and its receipt must never pay twice.
    await chrome.storage.session.remove(REVIEW);
    await savePending(swap);
    let rejected = false;
    try {
      if (sourceAsset === "BTC") {
        const payment = await adapter.sendPayment({ invoice: depositAddress, amount: amountIn });
        if (payment.status === "failed" || payment.status === "cancelled") {
          rejected = true;
          throw new Error("Spark rejected the transfer");
        }
        swap.sparkTxHash = payment.paymentHash;
      } else {
        const transfer = (await sendToken!({
          assetId,
          amount: amountIn,
          recipientId: depositAddress,
          assignment: { type: "Fungible", value: amountIn },
          transportEndpoints: [],
          feeRate: 0,
        })) as { txId?: string };
        swap.sparkTxHash = transfer?.txId;
      }
      swap.sent = true;
      await savePending(swap);
      await submit(swap);
      return view(swap);
    } catch (error) {
      if (rejected) {
        await chrome.storage.local.remove(PENDING);
        throw error;
      }
      // A transport error can follow a successful broadcast. Only look up the
      // quote or resubmit proof from here, never repeat the Spark transfer.
      return { ...view(swap), trackingDelayed: true };
    }
  });
}

export function refreshSparkSwap(adapter: IProtocolAdapter): Promise<SparkSwapState | null> {
  return serialized(async () => {
    const swap = await loadPending();
    if (!swap || swap.address !== (await sparkAddress(adapter))) return null;
    try {
      if (swap.sent && !swap.orderId) {
        try {
          await submit(swap);
        } catch {
          // A deposit can be detected independently of /submit.
          if (!swap.quoteToken) throw new Error("Waiting for deposit confirmation");
        }
      }
      const order = await orchestra.getStatus(
        swap.orderId && (swap.orderToken || !swap.quoteToken)
          ? { id: swap.orderId, readToken: swap.orderToken }
          : { quoteId: swap.quoteId, readToken: swap.quoteToken },
      );
      if (
        !order?.id ||
        !order.status ||
        (order.quoteId && order.quoteId !== swap.quoteId) ||
        (swap.orderId && order.id !== swap.orderId) ||
        (order.recipientAddress && order.recipientAddress !== swap.address)
      ) {
        throw new Error("Unexpected Orchestra order");
      }
      if (order.status === "completed") {
        if (!order.amountOut || !/^\d+$/.test(order.amountOut) || BigInt(order.amountOut) === 0n)
          throw new Error("Waiting for settlement amount");
        swap.amountOut = order.amountOut;
      }
      swap.orderId = order.id;
      swap.sparkTxHash ??= order.sourceTxHash;
      swap.status = order.status;
      await record(swap, order.destinationTxHash);
      if (["completed", "failed", "refunded", "expired"].includes(swap.status)) {
        await chrome.storage.local.remove(PENDING);
        await adapter.refreshBalances().catch(() => {});
      } else {
        await savePending(swap);
      }
      return view(swap);
    } catch {
      return { ...view(swap), trackingDelayed: true };
    }
  });
}
