import { bech32m } from "@scure/base";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fundSparkSwap, prepareSparkSwap, refreshSparkSwap } from "@/background/orchestra-spark";
import type { IProtocolAdapter } from "@/protocols/base/IProtocolAdapter";
import { getSparkSwapRoutes } from "@/protocols/spark/orchestra-client";
import { USDB_TOKEN_ADDRESS } from "@/protocols/types/flashnet";
import { loadCrossChainOrders } from "@/lib/crosschain-order-history";
import {
  buildOrchestraPairs,
  buildOrchestraQuote,
  formatQuoteFee,
  formatQuotePrice,
  isQuoteValid,
} from "@/components/swap/swap-model";
import { sparkRoute } from "@/lib/swap/orchestra-spark";
import { clearStorage } from "./setup";

const owner = bech32m.encode("spark", [1, 2, 3]);
const deposit = "spark1pgssy7d7vel0nh9m4326qc54e6rskpczn07dktww9rv4nu5ptvt0s9uc489gg2";
const btc = { chain: "spark", asset: "BTC", decimals: 8 };
const usdb = {
  chain: "spark",
  asset: "USDB",
  decimals: 6,
  contractAddress: USDB_TOKEN_ADDRESS.mainnet,
};
const wallet = {
  getReceiveAddress: vi.fn(),
  getAssetBalance: vi.fn(),
  sendPayment: vi.fn(),
  sendAsset: vi.fn(),
  refreshBalances: vi.fn(),
};
const adapter = wallet as unknown as IProtocolAdapter;
const api = vi.fn();
function respond(value: unknown) {
  api.mockResolvedValueOnce({ ok: true, json: async () => value });
}
const body = (i: number) => JSON.parse(api.mock.calls[i][1].body);
const key = (i: number) => api.mock.calls[i][1].headers["X-Idempotency-Key"];
const quote = () => ({
  quoteId: "q1",
  depositAddress: deposit,
  readToken: "quote-read",
  amountIn: "10000",
  estimatedOut: "4570000",
  route: ["BTC", "USDB"],
  source: btc,
  destination: usdb,
  feeAmount: "10000",
  totalFeeAmount: "16811",
  feeAsset: "USDB",
  expiresAt: new Date(Date.now() + 120000).toISOString(),
});
const order = {
  id: "ord1",
  quoteId: "q1",
  status: "completed",
  amountOut: "4560000",
  destinationTxHash: "delivery",
};

beforeEach(() => {
  clearStorage();
  vi.clearAllMocks();
  api.mockReset();
  vi.stubGlobal("fetch", api);
  wallet.getReceiveAddress.mockResolvedValue({ address: owner });
  wallet.getAssetBalance.mockResolvedValue({ available: 10000000 });
  wallet.refreshBalances.mockResolvedValue(undefined);
  wallet.sendPayment.mockResolvedValue({ paymentHash: "btc-transfer" });
  wallet.sendAsset.mockResolvedValue({ txId: "token-transfer" });
});
afterEach(() => {
  clearStorage();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Orchestra on Spark", () => {
  it("only lists the canonical Spark pair and preserves each direction's limits", async () => {
    const route = {
      ...sparkRoute("BTC"),
      source: btc,
      destination: usdb,
      limits: { exactIn: { supported: true, requestAmount: { minAmountSmallest: "1200" } } },
    };
    respond({
      routes: [
        route,
        { ...sparkRoute("USDB"), source: usdb, destination: btc, limits: route.limits },
        { ...route, destination: { ...usdb, contractAddress: "spoof" } },
        { ...route, source: { ...btc, decimals: 11 } },
        { ...route, sourceChain: "bitcoin" },
        { ...route, limits: { exactIn: { supported: false } } },
      ],
    });
    const pairs = buildOrchestraPairs(await getSparkSwapRoutes());
    expect(api.mock.calls[0][0]).toContain("/limits?sourceChain=spark&destinationChain=spark");
    expect(pairs).toHaveLength(1);
    expect(pairs[0].sparkRoutes?.map((r) => r.sourceAsset)).toEqual(["BTC", "USDB"]);
    expect(pairs[0].quote.protocol_ids.SPARK).toBe(USDB_TOKEN_ADDRESS.mainnet);
  });

  it("pins the reviewed quote, sends once on duplicate confirm and settles after a popup restart", async () => {
    vi.useFakeTimers();
    respond(quote());
    const review = await prepareSparkSwap(adapter, "BTC", 10000);
    expect(body(0)).toEqual({
      ...sparkRoute("BTC"),
      amount: "10000",
      amountMode: "exact_in",
      recipientAddress: owner,
      refundAddress: owner,
      slippageBps: 100,
    });
    expect(review).not.toHaveProperty("depositAddress");
    expect(review).not.toHaveProperty("readToken");
    const display = buildOrchestraQuote("BTC", 10000, review);
    expect(formatQuoteFee(display)).toBe("0.016811 USDB");
    expect(formatQuotePrice(display)).toBe("45,700.00");
    vi.advanceTimersByTime(45000);
    expect(isQuoteValid(display)).toBe(true);
    expect(wallet.sendPayment).not.toHaveBeenCalled();
    respond({ orderId: "ord1", status: "processing", readToken: "order-read" });
    const states = await Promise.all([fundSparkSwap(adapter, "q1"), fundSparkSwap(adapter, "q1")]);
    expect(states[0]).toEqual(states[1]);
    expect(wallet.sendPayment).toHaveBeenCalledTimes(1);
    expect(wallet.sendPayment).toHaveBeenCalledWith({ invoice: deposit, amount: 10000 });
    expect(wallet.sendAsset).not.toHaveBeenCalled();
    expect(body(1)).toEqual({
      quoteId: "q1",
      sourceSparkAddress: owner,
      sparkTxHash: "btc-transfer",
    });
    expect(await loadCrossChainOrders()).toMatchObject([
      { direction: "swap", status: "processing" },
    ]);
    await chrome.storage.session.clear();
    respond({ order: { ...order, status: "delivering", amountOut: null } });
    expect(await refreshSparkSwap(adapter)).toMatchObject({ status: "delivering" });
    expect(api.mock.calls[2][0]).toContain("id=ord1&readToken=order-read");
    respond({ order });
    expect(await refreshSparkSwap(adapter)).toMatchObject({
      status: "completed",
      amountOut: "4560000",
    });
    expect(await refreshSparkSwap(adapter)).toBeNull();
    await expect(fundSparkSwap(adapter, "q1")).rejects.toThrow(/Refresh/);
    const history = await loadCrossChainOrders();
    expect(history).toMatchObject([
      {
        orderId: "ord1",
        direction: "swap",
        sourceAsset: "BTC",
        destToken: "USDB",
        destAmountRaw: "4560000",
        sparkTxHash: "btc-transfer",
        destinationTxHash: "delivery",
      },
    ]);
    expect(JSON.stringify(history)).not.toContain("order-read");
    expect(wallet.sendPayment).toHaveBeenCalledTimes(1);
  });

  it("sells only canonical USDB and retries the same proof after a timeout", async () => {
    respond({
      ...quote(),
      amountIn: "10000000",
      estimatedOut: "21755",
      source: usdb,
      destination: btc,
      route: ["USDB", "BTC"],
    });
    const review = await prepareSparkSwap(adapter, "USDB", 10000000);
    expect(formatQuotePrice(buildOrchestraQuote("USDB", 10000000, review))).toBe("0.00002176");
    api.mockRejectedValueOnce(new Error("lost submit response"));
    expect(await fundSparkSwap(adapter, "q1")).toMatchObject({
      status: "processing",
      trackingDelayed: true,
    });
    expect(wallet.getAssetBalance).toHaveBeenCalledWith(USDB_TOKEN_ADDRESS.mainnet);
    expect(wallet.sendAsset).toHaveBeenCalledWith(
      expect.objectContaining({
        assetId: USDB_TOKEN_ADDRESS.mainnet,
        amount: 10000000,
        recipientId: deposit,
      }),
    );
    expect(wallet.sendPayment).not.toHaveBeenCalled();
    respond({ orderId: "ord1", readToken: "order-read" });
    respond({ ...order, status: "refunded", amountOut: null });
    expect(await refreshSparkSwap(adapter)).toMatchObject({ status: "refunded" });
    expect(body(1)).toEqual({
      quoteId: "q1",
      sourceSparkAddress: owner,
      sparkTxHash: "token-transfer",
    });
    expect(body(2)).toEqual(body(1));
    expect(key(2)).toBe(key(1));
    expect(wallet.sendAsset).toHaveBeenCalledTimes(1);
    expect(await refreshSparkSwap(adapter)).toBeNull();
  });

  it("does not report a missing settlement amount as success", async () => {
    respond(quote());
    await prepareSparkSwap(adapter, "BTC", 10000);
    respond({ orderId: "ord1", readToken: "order-read" });
    await fundSparkSwap(adapter, "q1");
    respond({ order: { ...order, amountOut: null } });
    expect(await refreshSparkSwap(adapter)).toMatchObject({
      status: "processing",
      trackingDelayed: true,
    });
    respond(order);
    expect(await refreshSparkSwap(adapter)).toMatchObject({
      status: "completed",
      amountOut: "4560000",
    });
  });

  it("does not submit a failed Spark payment or reuse the rejected quote", async () => {
    respond(quote());
    await prepareSparkSwap(adapter, "BTC", 10000);
    wallet.sendPayment.mockResolvedValueOnce({ status: "failed" });
    await expect(fundSparkSwap(adapter, "q1")).rejects.toThrow(/rejected/);
    await expect(fundSparkSwap(adapter, "q1")).rejects.toThrow(/Refresh/);
    expect(await refreshSparkSwap(adapter)).toBeNull();
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("resolves uncertain dispatch by quote token without another transfer", async () => {
    respond(quote());
    await prepareSparkSwap(adapter, "BTC", 10000);
    wallet.sendPayment.mockRejectedValueOnce(new Error("lost receipt"));
    expect(await fundSparkSwap(adapter, "q1")).toMatchObject({ trackingDelayed: true });
    respond({ order: { ...order, quoteId: "a-different-quote" } });
    expect(await refreshSparkSwap(adapter)).toMatchObject({
      trackingDelayed: true,
      status: "processing",
    });
    respond({ order });
    expect(await refreshSparkSwap(adapter)).toMatchObject({ status: "completed" });
    expect(api.mock.calls[1][0]).toContain("quoteId=q1&readToken=quote-read");
    expect(wallet.sendPayment).toHaveBeenCalledTimes(1);
  });

  it.each([
    { amountIn: "10001" },
    { estimatedOut: "0" },
    { estimatedOut: "9007199254740993" },
    { amountMode: "exact_out" },
    { route: ["BTC", "USDC"] },
    { feeAsset: "ETH" },
    { depositAddress: bech32m.encode("sparkrt", [4, 5, 6]) },
    { depositAddress: "lnbc1invalid" },
    { destination: { ...usdb, contractAddress: "spoof" } },
    { expiresAt: "not a date" },
    { depositMemo: "unsupported" },
  ])("rejects inconsistent deposit terms %o", async (override) => {
    respond({ ...quote(), ...override });
    await expect(prepareSparkSwap(adapter, "BTC", 10000)).rejects.toThrow();
    await expect(fundSparkSwap(adapter, "q1")).rejects.toThrow();
    expect(wallet.sendPayment).not.toHaveBeenCalled();
  });

  it("rechecks the wallet, balance and expiration before dispatch", async () => {
    vi.useFakeTimers();
    respond(quote());
    await prepareSparkSwap(adapter, "BTC", 10000);
    await expect(fundSparkSwap(adapter, "wrong")).rejects.toThrow(/Refresh/);
    wallet.getAssetBalance.mockResolvedValueOnce({ available: 9999 });
    await expect(fundSparkSwap(adapter, "q1")).rejects.toThrow(/Insufficient/);
    wallet.getReceiveAddress.mockResolvedValueOnce({ address: deposit });
    await expect(fundSparkSwap(adapter, "q1")).rejects.toThrow(/account changed/);
    vi.advanceTimersByTime(120000);
    await expect(fundSparkSwap(adapter, "q1")).rejects.toThrow(/expired/);
    expect(wallet.sendPayment).not.toHaveBeenCalled();
  });
});
