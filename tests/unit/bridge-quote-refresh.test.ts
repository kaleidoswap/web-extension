// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Bridge } from "@/components/Bridge";
import { MAX_QUOTE_REFRESHES } from "@/lib/bridge/orchestra-ui";

const api = vi.hoisted(() => ({
  orchestraGetRoutes: vi.fn(),
  orchestraGetEstimate: vi.fn(),
  orchestraCreateQuote: vi.fn(),
  orchestraSubmitOrder: vi.fn(),
  orchestraGetStatus: vi.fn(),
  getReceiveAddress: vi.fn(),
}));
const session = vi.hoisted(() => ({ load: vi.fn() }));
const stable = vi.hoisted(() => ({
  t: (key: string) => key,
  toast: vi.fn(),
  store: {
    accounts: { SPARK: { connected: true, network: "mainnet" } },
    goBack: () => undefined,
    setCurrentView: () => undefined,
    bitcoinUnit: "sats",
    currentCurrency: "USD",
    btcPrices: {},
    assetInventory: [],
  } as Record<string, unknown>,
}));
vi.mock("@/lib/runtime/background-api-protocol", () => api);
vi.mock("react-i18next", async (original) => ({
  ...(await original<object>()),
  useTranslation: () => ({ t: stable.t, i18n: { language: "en" } }),
}));
vi.mock("kaleido-ui", async (original) => ({
  ...(await original<object>()),
  useToast: () => ({ toast: stable.toast }),
}));
vi.mock("@/hooks/use-balance", () => ({ useBalance: () => ({ refetch: () => undefined }) }));
vi.mock("@/store/wallet-store", () => ({
  useWalletStore: (select: (state: unknown) => unknown) => select(stable.store),
}));
vi.mock("@/lib/crosschain-order-history", () => ({ recordCrossChainOrder: vi.fn() }));
vi.mock("@/lib/bridge-session", async (original) => ({
  ...(await original<object>()),
  loadBridgeSession: session.load,
  saveBridgeSession: vi.fn(async () => undefined),
  clearBridgeSession: vi.fn(async () => undefined),
}));

const quote = (id: string, expiresAt: number) => ({
  quoteId: id,
  depositAddress: `0x${id}`,
  amountIn: "10000000",
  estimatedOut: "9000",
  feeAmount: "0",
  feeBps: 0,
  totalFeeAmount: "0",
  feeAsset: "USDT",
  route: [],
  expiresAt: new Date(expiresAt).toISOString(),
});
const flush = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

describe("Bridge: refreshing an expired quote", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    vi.useFakeTimers();
    for (const mock of Object.values(api)) mock.mockReset();
    stable.toast.mockReset();
    api.orchestraGetRoutes.mockResolvedValue([
      {
        sourceChain: "polygon",
        sourceAsset: "USDT",
        destinationChain: "spark",
        destinationAsset: "BTC",
        source: { decimals: 6 },
        destination: { decimals: 8 },
      },
    ]);
    api.getReceiveAddress.mockResolvedValue({ address: "sp1me" });
    api.orchestraSubmitOrder.mockRejectedValue(new Error("txHash is required"));
    session.load.mockResolvedValue({
      step: "deposit",
      selectedChain: "polygon",
      selectedAsset: "USDT",
      destAsset: "BTC",
      amount: "10",
      quote: quote("old", Date.now() - 1_000),
      savedAt: Date.now(),
    });
    container = document.createElement("div");
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const mount = async () => {
    await act(async () => root.render(createElement(Bridge)));
    await flush();
    await flush();
  };

  it("backs off, stops after a few failures, and starts again on request", async () => {
    api.orchestraCreateQuote.mockRejectedValue(new Error("service down"));
    await mount();
    expect(api.orchestraCreateQuote).toHaveBeenCalledTimes(1);
    await flush(1_000);
    expect(api.orchestraCreateQuote).toHaveBeenCalledTimes(1);
    for (const wait of [1_000, 4_000, 8_000, 16_000]) await flush(wait);
    expect(api.orchestraCreateQuote).toHaveBeenCalledTimes(MAX_QUOTE_REFRESHES);
    await flush(60_000);
    expect(api.orchestraCreateQuote).toHaveBeenCalledTimes(MAX_QUOTE_REFRESHES);
    expect(stable.toast).not.toHaveBeenCalled();
    expect(container.textContent).toContain("errors.bridgeQuoteRefreshStopped");

    const retry = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "paymentsUx.retry",
    )!;
    api.orchestraCreateQuote.mockResolvedValue(quote("new", Date.now() + 600_000));
    await act(async () => retry.click());
    await flush();
    expect(container.textContent).toContain("0xnew");
  });

  it("stays on the detected order when a refresh answers late", async () => {
    let answer!: (value: unknown) => void;
    api.orchestraCreateQuote.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await mount();
    api.orchestraSubmitOrder.mockResolvedValue({ orderId: "o1", status: "processing" });
    api.orchestraGetStatus.mockResolvedValue({ status: "processing" });
    await flush(5_000);
    expect(container.textContent).not.toContain("0xold");

    await act(async () => answer(quote("late", Date.now() + 600_000)));
    await flush();
    expect(container.textContent).not.toContain("0xlate");
  });
});
