// @vitest-environment jsdom
import { act, createElement, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { useDepositDetection } from "@/hooks/deposit/use-deposit-detection";
import { useInvoiceStatus } from "@/hooks/deposit/use-invoice-status";
import { useSparkAutoClaim } from "@/hooks/deposit/use-spark-auto-claim";
import { BTC_ASSET_ID } from "@/types/wallet";

const mocks = vi.hoisted(() => ({
  metric: vi.fn(),
  tokens: vi.fn(),
  asset: vi.fn(),
  status: vi.fn(),
  claim: vi.fn(),
  sweep: vi.fn(),
  detected: vi.fn(),
  network: vi.fn(),
  refresh: vi.fn(),
  toast: vi.fn(),
  awaiting: vi.fn(),
  t: (key: string) => key,
}));
vi.mock("@/lib/transfers/deposit-detection", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/transfers/deposit-detection")>()),
  readDepositDetectionMetric: mocks.metric,
  readSparkTokenSnapshot: mocks.tokens,
}));
vi.mock("@/lib/runtime/background-api-protocol", () => ({
  getInvoiceStatus: mocks.status,
  sparkAutoClaimL1Deposit: mocks.claim,
  sparkSweepL1Deposits: mocks.sweep,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: mocks.t }) }));

const callbacks = {
  setDepositDetected: mocks.detected,
  setDetectedNetwork: mocks.network,
  scheduleBalanceRefresh: mocks.refresh,
  toast: mocks.toast,
};
let root: Root;
let container: HTMLDivElement;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function Detection({
  address,
  assetId = BTC_ASSET_ID,
  network = "onchain",
}: {
  address: string;
  assetId?: string;
  network?: "onchain" | "spark";
}) {
  useDepositDetection({
    ...callbacks,
    setDetectedAsset: mocks.asset,
    address,
    step: "generate-invoice",
    selectedAssetId: assetId,
    effectiveAssetId: assetId,
    network,
    btcSelectedAccount: "SPARK",
    accountReceiveResult: null,
    isConnected: {
      RGB: false,
      RGB_L1: false,
      SPARK: true,
      ARKADE: false,
      BARK: false,
      LIQUID: false,
    },
    depositDetected: false,
    baselineRef: useRef<number | null>(null),
  });
  return null;
}
function Invoice({
  address,
  step = "generate-invoice",
}: {
  address: string;
  step?: "generate-invoice" | "asset-selection";
}) {
  const [invoiceStatus, setInvoiceStatus] = useState<string | null>(null);
  useInvoiceStatus({
    ...callbacks,
    step,
    address,
    invoiceStatus,
    setInvoiceStatus,
    walletChoice: "SPARK",
    accountReceiveResult: null,
  });
  return createElement("div", null, invoiceStatus);
}
function Spark({
  address,
  step = "generate-invoice",
}: {
  address: string;
  step?: "generate-invoice" | "asset-selection";
}) {
  useSparkAutoClaim({
    ...callbacks,
    step,
    selectedAssetId: BTC_ASSET_ID,
    btcSelectedAccount: "SPARK",
    accountReceiveResult: {
      qrValue: address,
      qrLabel: "Address",
      addresses: [{ label: "Address", value: address, network: "onchain" }],
    },
    setSparkDepositAwaiting: mocks.awaiting,
  });
  return null;
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.sweep.mockResolvedValue({ claimedTxids: [] });
  mocks.claim.mockResolvedValue({ status: "awaiting" });
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
});
it("discards a late baseline from the previous address", async () => {
  const old = deferred<number>();
  mocks.metric.mockReturnValueOnce(old.promise).mockResolvedValue(100);
  await act(async () => root.render(createElement(Detection, { address: "old" })));
  await act(async () => root.render(createElement(Detection, { address: "new" })));
  await act(async () => old.resolve(0));
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(mocks.detected).not.toHaveBeenCalledWith(true);
  mocks.metric.mockResolvedValue(101);
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(mocks.detected).toHaveBeenCalledWith(true);
});
it("discards a late balance check after changing address", async () => {
  const old = deferred<number>();
  mocks.metric.mockResolvedValueOnce(0).mockReturnValueOnce(old.promise).mockResolvedValue(100);
  await act(async () => root.render(createElement(Detection, { address: "old" })));
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  await act(async () => root.render(createElement(Detection, { address: "new" })));
  await act(async () => old.resolve(200));
  expect(mocks.detected).not.toHaveBeenCalledWith(true);
  expect(mocks.refresh).not.toHaveBeenCalled();
});
it("reports new-token balance changes without confirming a payment or stopping polling", async () => {
  const logi = { id: "btkn1logi", ticker: "LOGI", name: "Logi", amount: 1_000n };
  mocks.metric.mockResolvedValue(100);
  mocks.tokens.mockResolvedValueOnce(new Map()).mockResolvedValue(new Map([[logi.id, logi]]));
  await act(async () =>
    root.render(
      createElement(Detection, { address: "spark1x", assetId: "new:SPARK", network: "spark" }),
    ),
  );
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(mocks.asset).toHaveBeenCalledWith({ id: "btkn1logi", ticker: "LOGI", name: "Logi" });
  expect(mocks.network).not.toHaveBeenCalled();
  expect(mocks.detected).not.toHaveBeenCalledWith(true);
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(mocks.tokens).toHaveBeenCalledTimes(3);
});
it("does not substitute a token arrival when the BTC baseline read fails", async () => {
  const logi = { id: "btkn1logi", ticker: "LOGI", name: "Logi", amount: 5n };
  mocks.metric.mockRejectedValue(new Error("gateway down"));
  mocks.tokens.mockResolvedValueOnce(new Map()).mockResolvedValue(new Map([[logi.id, logi]]));
  await act(async () =>
    root.render(
      createElement(Detection, { address: "spark1x", assetId: BTC_ASSET_ID, network: "spark" }),
    ),
  );
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(mocks.detected).not.toHaveBeenCalledWith(true);
  expect(mocks.tokens).not.toHaveBeenCalled();
});
it("keeps waiting for BTC despite an unrelated token arrival", async () => {
  mocks.metric.mockResolvedValue(100);
  mocks.tokens.mockResolvedValue(
    new Map([["spam", { id: "spam", ticker: "SPAM", name: "Spam", amount: 1n }]]),
  );
  await act(async () =>
    root.render(createElement(Detection, { address: "spark1x", network: "spark" })),
  );
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(mocks.detected).not.toHaveBeenCalledWith(true);
  expect(mocks.tokens).not.toHaveBeenCalled();
  mocks.metric.mockResolvedValue(200);
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(mocks.detected).toHaveBeenCalledWith(true);
});
it("does not read Spark tokens for a non-Spark receive", async () => {
  mocks.metric.mockResolvedValue(100);
  await act(async () => root.render(createElement(Detection, { address: "bc1q" })));
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(mocks.tokens).not.toHaveBeenCalled();
});
it("ignores an old invoice's success and keeps polling the new invoice", async () => {
  const old = deferred<{ status: string }>();
  mocks.status.mockReturnValueOnce(old.promise).mockResolvedValue({ status: "succeeded" });
  await act(async () => root.render(createElement(Invoice, { address: "ln-old" })));
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  await act(async () => root.render(createElement(Invoice, { address: "ln-new" })));
  await act(async () => old.resolve({ status: "succeeded" }));
  expect(mocks.toast).not.toHaveBeenCalled();
  expect(mocks.detected).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(mocks.status).toHaveBeenLastCalledWith("ln-new", "SPARK");
  expect(mocks.detected).toHaveBeenCalledWith(true);
});
it("restarts status checks after replacing a terminal invoice", async () => {
  mocks.status
    .mockResolvedValueOnce({ status: "expired" })
    .mockResolvedValue({ status: "pending" });
  await act(async () => root.render(createElement(Invoice, { address: "ln-old" })));
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(container.textContent).toBe("expired");
  await act(async () => root.render(createElement(Invoice, { address: "ln-new" })));
  expect(container.textContent).toBe("");
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(mocks.status).toHaveBeenLastCalledWith("ln-new", "SPARK");
  expect(container.textContent).toBe("pending");
});
it("ignores invoice responses after leaving the receive screen", async () => {
  const old = deferred<{ status: string }>();
  mocks.status.mockReturnValue(old.promise);
  await act(async () => root.render(createElement(Invoice, { address: "ln-old" })));
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  await act(async () =>
    root.render(createElement(Invoice, { address: "ln-old", step: "asset-selection" })),
  );
  await act(async () => old.resolve({ status: "succeeded" }));
  expect(mocks.toast).not.toHaveBeenCalled();
  expect(mocks.detected).not.toHaveBeenCalled();
});
it("does not report an old Spark sweep on a new address", async () => {
  const old = deferred<{ claimedTxids: string[] }>();
  mocks.sweep.mockReturnValueOnce(old.promise);
  await act(async () => root.render(createElement(Spark, { address: "old" })));
  await act(async () => root.render(createElement(Spark, { address: "new" })));
  await act(async () => old.resolve({ claimedTxids: ["txid"] }));
  expect(mocks.detected).not.toHaveBeenCalled();
  expect(mocks.toast).not.toHaveBeenCalled();
});
it("ignores an old Spark claim and continues checking the new address", async () => {
  const old = deferred<{ status: string }>();
  mocks.claim.mockReturnValueOnce(old.promise).mockResolvedValue({ status: "claimed" });
  await act(async () => root.render(createElement(Spark, { address: "old" })));
  await act(async () => vi.advanceTimersByTimeAsync(10_000));
  await act(async () => root.render(createElement(Spark, { address: "new" })));
  await act(async () => old.resolve({ status: "claimed" }));
  expect(mocks.detected).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(10_000));
  expect(mocks.claim).toHaveBeenLastCalledWith("new");
  expect(mocks.detected).toHaveBeenCalledWith(true);
});
it("ignores Spark sweep results after unmount", async () => {
  const old = deferred<{ claimedTxids: string[] }>();
  mocks.sweep.mockReturnValueOnce(old.promise);
  await act(async () => root.render(createElement(Spark, { address: "old" })));
  await act(async () => root.render(null));
  await act(async () => old.resolve({ claimedTxids: ["txid"] }));
  expect(mocks.detected).not.toHaveBeenCalled();
  expect(mocks.refresh).not.toHaveBeenCalled();
});

it("establishes a recovered token baseline without claiming an existing balance was received", async () => {
  mocks.metric.mockResolvedValueOnce(null).mockResolvedValue(100);
  await act(async () =>
    root.render(
      createElement(Detection, { address: "spark1x", assetId: "known-token", network: "spark" }),
    ),
  );
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(mocks.detected).not.toHaveBeenCalledWith(true);
  mocks.metric.mockResolvedValue(101);
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(mocks.detected).toHaveBeenCalledWith(true);
});
