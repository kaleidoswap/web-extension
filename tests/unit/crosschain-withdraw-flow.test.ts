// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCrossChainWithdraw } from "@/hooks/use-crosschain-withdraw";
import {
  loadCrossChainWithdrawSession,
  saveCrossChainWithdrawSession,
} from "@/lib/crosschain-withdraw-session";
import { clearStorage } from "./setup";

const api = vi.hoisted(() => ({
  orchestraGetRoutes: vi.fn(),
  orchestraGetEstimate: vi.fn(),
  orchestraCreateQuote: vi.fn(),
  orchestraSubmitOrder: vi.fn(),
  orchestraGetStatus: vi.fn(),
  getReceiveAddress: vi.fn(),
  sendPayment: vi.fn(),
  sendRgbAsset: vi.fn(),
}));
const stable = vi.hoisted(() => ({
  t: (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
  toast: () => undefined,
  translate: (error: unknown) => (error as Error).message,
  refetch: () => undefined,
  store: {
    assetInventory: [
      {
        accountId: "SPARK",
        accountNetwork: "mainnet",
        asset_id: "BTC",
        isNativeBtc: true,
        balance: { spendable: 1_000_000 },
      },
    ],
    loadAssets: async () => undefined,
    accounts: { SPARK: { connected: true, network: "mainnet" } },
    bitcoinUnit: "sats",
  },
}));
vi.mock("@/lib/runtime/background-api-protocol", () => api);
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: stable.t }) }));
vi.mock("kaleido-ui", () => ({ useToast: () => ({ toast: stable.toast }) }));
vi.mock("@/hooks/use-balance", () => ({ useBalance: () => ({ refetch: stable.refetch }) }));
vi.mock("@/lib/errors/translate-caught-error", () => ({
  useTranslateCaughtError: () => stable.translate,
}));
vi.mock("@/store/wallet-store", () => ({
  useWalletStore: (select: (state: unknown) => unknown) => select(stable.store),
}));
vi.mock("@/lib/crosschain-order-history", () => ({ recordCrossChainOrder: vi.fn() }));

const ALICE = `0x${"a".repeat(40)}`;
const BOB = `0x${"b".repeat(40)}`;
const PENDING = { quoteId: "old", sparkTxHash: "paid", sourceSparkAddress: "sp1me" };

let root: Root;
let cc: ReturnType<typeof useCrossChainWithdraw>;

function Probe() {
  cc = useCrossChainWithdraw({ recipientAddress: ALICE, family: "evm" });
  return null;
}
const flush = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const run = (fn: () => unknown) => act(async () => void (await fn()));

async function open(mode: "send" | "receive", amount = "5000") {
  await act(async () => root.render(createElement(Probe)));
  await flush();
  await run(() => cc.setSourceKey("BTC"));
  await run(() => cc.setAmountMode(mode));
  await run(() => cc.setAmount(amount));
}
const quote = (over: Record<string, unknown>) => ({
  quoteId: "q1",
  depositAddress: "sp1deposit",
  expiresAt: "2099-01-01T00:00:00.000Z",
  ...over,
});

describe("cross-chain withdraw: what is paid is what was reviewed", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers();
    clearStorage();
    for (const mock of Object.values(api)) mock.mockReset();
    api.orchestraGetRoutes.mockResolvedValue([
      {
        sourceChain: "spark",
        sourceAsset: "BTC",
        destinationChain: "base",
        destinationAsset: "USDC",
        exactOutEligible: true,
        destination: { decimals: 6 },
      },
    ]);
    api.orchestraGetEstimate.mockResolvedValue({ estimatedOut: "1", requiredAmountIn: "10000" });
    api.getReceiveAddress.mockResolvedValue({ address: "sp1me" });
    api.sendPayment.mockResolvedValue({ txid: "spark-tx" });
    api.orchestraSubmitOrder.mockResolvedValue({ orderId: "o1", status: "processing" });
    root = createRoot(document.createElement("div"));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("does not open the review of an exact-receive withdrawal before its cost is known", async () => {
    await open("receive", "10");
    expect(cc.requiredSourceRaw).toBe("0");
    expect(cc.canSubmit).toBe(false);
    await run(() => cc.beginReview());
    expect(cc.step).toBe("configure");

    await flush(400);
    expect(cc.requiredSourceRaw).toBe("10000");
    await run(() => cc.beginReview());
    expect(cc.step).toBe("review");

    // A new amount: the previous cost no longer applies.
    await run(() => cc.setAmount("20"));
    expect(cc.canSubmit).toBe(false);
  });

  it("asks again when the locked cost is above the reviewed one, then pays it", async () => {
    await open("receive", "10");
    await flush(400);
    await run(() => cc.beginReview());
    api.orchestraCreateQuote.mockResolvedValue(quote({ requiredAmountIn: "10500" }));

    await run(() => cc.submitWithdraw());
    expect(api.sendPayment).not.toHaveBeenCalled();
    expect(cc.step).toBe("review");
    expect(cc.requiredSourceRaw).toBe("10500");
    expect(cc.error).toContain("crossChainCostChanged");

    await flush(400);
    await run(() => cc.submitWithdraw());
    expect(api.sendPayment).toHaveBeenCalledExactlyOnceWith(
      { invoice: "sp1deposit", amount: 10_500 },
      "SPARK",
    );
    expect(cc.step).toBe("tracking");
  });

  it("never pays more than the amount typed on an exact-send withdrawal", async () => {
    await open("send");
    api.orchestraCreateQuote.mockResolvedValue(quote({ amountIn: "5001" }));
    await run(() => cc.submitWithdraw());
    expect(api.sendPayment).not.toHaveBeenCalled();
    expect(cc.error).toBe("errors.crossChainQuoteMismatch");

    api.orchestraCreateQuote.mockResolvedValue(quote({ amountIn: "5000" }));
    await run(() => cc.submitWithdraw());
    expect(api.sendPayment).toHaveBeenCalledOnce();
  });

  it("does not pay an expired quote, or one that needs a deposit memo", async () => {
    await open("send");
    for (const over of [
      { expiresAt: "2000-01-01T00:00:00.000Z" },
      { expiresAt: undefined },
      { priceValidUntil: "2000-01-01T00:00:00.000Z" },
      { depositMemo: "memo-1" },
    ]) {
      api.orchestraCreateQuote.mockResolvedValue(quote({ amountIn: "5000", ...over }));
      await run(() => cc.submitWithdraw());
      expect(api.sendPayment).not.toHaveBeenCalled();
    }
  });

  it("finishes a paid withdrawal to another recipient before paying a new one", async () => {
    await saveCrossChainWithdrawSession({
      recipientAddress: BOB,
      family: "evm",
      destChain: "base",
      destToken: "USDC",
      sourceKey: "BTC",
      pending: PENDING,
      savedAt: 0,
    });
    await open("send");
    expect(cc.hasPendingSubmit).toBe(false);

    await run(() => cc.submitWithdraw());
    expect(api.orchestraCreateQuote).not.toHaveBeenCalled();
    expect(api.sendPayment).not.toHaveBeenCalled();
    expect(cc.recipientAddress).toBe(BOB);
    expect(cc.hasPendingSubmit).toBe(true);
    expect(await loadCrossChainWithdrawSession()).toMatchObject({ pending: PENDING });

    await run(() => cc.submitWithdraw());
    expect(api.orchestraSubmitOrder).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ quoteId: "old", sparkTxHash: "paid" }),
    );
    expect(api.sendPayment).not.toHaveBeenCalled();
  });
});
