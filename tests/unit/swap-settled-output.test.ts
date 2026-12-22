import { beforeEach, describe, expect, it, vi } from "vitest";

import { formatSettledOutputAmount, type SwapQuoteView } from "@/components/swap/swap-model";

const mocks = vi.hoisted(() => ({
  orchestraSparkFund: vi.fn(),
  stateSetters: [] as Array<ReturnType<typeof vi.fn>>,
  toast: vi.fn(),
}));

vi.mock("react", () => ({
  useCallback: <T>(callback: T) => callback,
  useRef: <T>(initialValue: T) => ({ current: initialValue }),
  useState: <T>(initialValue: T) => {
    const setter = vi.fn();
    mocks.stateSetters.push(setter);
    return [initialValue, setter];
  },
}));

vi.mock("kaleido-ui", () => ({
  useToast: () => ({ toast: mocks.toast }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      const templates: Record<string, string> = {
        "toasts.swapSummary": "{{fromAmount}} {{fromTicker}} → {{toAmount}} {{toTicker}}",
      };
      let text = templates[key] ?? key;
      for (const [name, value] of Object.entries(options ?? {})) {
        text = text.replaceAll(`{{${name}}}`, String(value));
      }
      return text;
    },
  }),
}));

vi.mock("@/lib/runtime/background-api-protocol", () => ({
  orchestraSparkFund: mocks.orchestraSparkFund,
}));

vi.mock("@/lib/runtime/query-cache", () => ({
  invalidate: vi.fn(),
}));

vi.mock("@/store/slices/assets.slice", () => ({
  resetAssetsCacheLatch: vi.fn(),
}));

vi.mock("@/lib/log", () => ({
  log: { error: vi.fn() },
}));

import { useSwapExecution } from "@/hooks/use-swap-execution";

beforeEach(() => {
  mocks.orchestraSparkFund.mockReset();
  mocks.stateSetters.length = 0;
  mocks.toast.mockReset();
});

describe("formatSettledOutputAmount", () => {
  it("formats exact settled token outputs beyond Number.MAX_SAFE_INTEGER", () => {
    const integerDisplay = formatSettledOutputAmount(
      "9007199254740993",
      { ticker: "WHOLE", precision: 0 },
      "sats",
    );
    const decimalDisplay = formatSettledOutputAmount(
      9007199254740993n,
      { ticker: "CENTS", precision: 2 },
      "sats",
    );

    expect(integerDisplay).toBe("9,007,199,254,740,993");
    expect(decimalDisplay).toBe("90,071,992,547,409.93");
    expect(integerDisplay).not.toContain("9,007,199,254,740,992");
    expect(decimalDisplay).not.toContain("90,071,992,547,409.92");
  });

  it("formats exact settled BTC outputs in the selected bitcoin unit", () => {
    const btcAsset = { ticker: "BTC", precision: 8 };
    const satsDisplay = formatSettledOutputAmount("9007199254740993", btcAsset, "sats");
    const btcDisplay = formatSettledOutputAmount("9007199254740993", btcAsset, "BTC");
    const milliBtcDisplay = formatSettledOutputAmount(9007199254740993n, btcAsset, "mBTC");

    expect(satsDisplay).toBe("9,007,199,254,740,993");
    expect(btcDisplay).toBe("90,071,992.54740993");
    expect(milliBtcDisplay).toBe("90,071,992,547.40993");
    expect([satsDisplay, btcDisplay, milliBtcDisplay].join(" ")).not.toContain(
      "9,007,199,254,740,992",
    );
  });
});

describe("useSwapExecution", () => {
  it("preserves the exact Orchestra settlement in the success summary and toast", async () => {
    mocks.orchestraSparkFund.mockResolvedValue({
      status: "processing",
      quoteId: "q1",
      orderId: "order-1",
      sourceAsset: "BTC",
      amountIn: 10000,
    });

    const quote: SwapQuoteView = {
      rfq_id: "q1",
      timestamp: Date.now() / 1000,
      expires_at: Date.now() / 1000 + 60,
      price: 1,
      fee: { final_fee: 0, fee_asset_precision: 6 },
      from_asset: { asset_id: "BTC", ticker: "BTC", amount: 10000, precision: 8 },
      to_asset: { asset_id: "USDB", ticker: "USDB", amount: 1, precision: 6 },
      protocolData: { engine: "flashnet", orchestraQuoteId: "q1" },
    };

    const execution = useSwapExecution({
      bitcoinUnit: "sats",
      nodePubkey: "",
      onNodePubkeyChange: vi.fn(),
    });

    await expect(
      execution.executeSwap({
        quote,
        fromInput: "10000",
        fromTicker: "BTC",
        toTicker: "USDB",
      }),
    ).resolves.toBe("processing");
    expect(mocks.orchestraSparkFund).toHaveBeenCalledWith("q1");
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(
      execution.applySparkStatus({
        quoteId: "q1",
        orderId: "order-1",
        status: "completed",
        sourceAsset: "BTC",
        amountIn: 10000,
        amountOut: "9007199254740993",
      }),
    ).toBe("success");
    expect(mocks.stateSetters[2]).toHaveBeenLastCalledWith({
      fromAmount: "10,000",
      fromTicker: "BTC",
      fromUnit: "sats",
      toAmount: "9,007,199,254.740993",
      toTicker: "USDB",
      toUnit: "USDB",
      paymentHash: "order-1",
    });
    expect(mocks.toast).toHaveBeenLastCalledWith({
      title: "Swap completed!",
      description: "10,000 sats → 9,007,199,254.740993 USDB",
    });
    expect(JSON.stringify(mocks.stateSetters[2].mock.calls)).not.toContain("9,007,199,254.740992");
    expect(JSON.stringify(mocks.toast.mock.calls)).not.toContain("9,007,199,254.740992");
  });
});
