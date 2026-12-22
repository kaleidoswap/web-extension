import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadCrossChainWithdrawSession,
  saveCrossChainWithdrawSession,
  type CrossChainWithdrawSession,
} from "@/lib/crosschain-withdraw-session";
import { clearStorage } from "./setup";

const transfer: CrossChainWithdrawSession = {
  recipientAddress: "destination",
  family: "evm",
  destChain: "ethereum",
  destToken: "USDC",
  sourceKey: "BTC",
  savedAt: 0,
};
const pending = { quoteId: "quote", sparkTxHash: "paid-transfer", sourceSparkAddress: "source" };
const day = 24 * 60 * 60 * 1000;

describe("resuming cross-chain withdrawals after closing the popup", () => {
  beforeEach(() => {
    clearStorage();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  });

  afterEach(() => vi.useRealTimers());

  it("keeps the original funding reference for an unsubmitted withdrawal after a day", async () => {
    await saveCrossChainWithdrawSession({ ...transfer, pending });
    vi.advanceTimersByTime(day + 1);
    expect(await loadCrossChainWithdrawSession()).toMatchObject({ pending });
  });

  it("restores a recent tracking session and expires it after the tracking window", async () => {
    const order = { id: "order", quoteId: "quote", status: "processing" } as const;
    await saveCrossChainWithdrawSession({ ...transfer, order });
    vi.advanceTimersByTime(day);
    expect(await loadCrossChainWithdrawSession()).toMatchObject({ order });
    vi.advanceTimersByTime(1);
    expect(await loadCrossChainWithdrawSession()).toBeNull();
  });

  it.each(["completed", "failed", "refunded"] as const)("clears a %s order", async (status) => {
    await saveCrossChainWithdrawSession({
      ...transfer,
      order: { id: "order", quoteId: "quote", status },
    });
    expect(await loadCrossChainWithdrawSession()).toBeNull();
  });
});
