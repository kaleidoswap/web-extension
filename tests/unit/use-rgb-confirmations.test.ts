// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getRgbTxConfirmations: vi.fn(),
  listRgbReceiveRequests: vi.fn(),
}));
vi.mock("@/lib/runtime/background-api-protocol", () => api);

import {
  useRgbConfirmationProgress,
  type RgbConfirmationProgress,
} from "@/components/activity/use-rgb-confirmations";
import type { ActivityItem } from "@/components/activity/types";

const confirming = (id: string, overrides: Partial<ActivityItem> = {}): ActivityItem =>
  ({
    id,
    type: "receive",
    source: "transfer",
    asset: "rgb:usdt",
    assetTicker: "USDT",
    amount: "1",
    status: "pending",
    phase: "confirming",
    txid: id.padEnd(64, "a").replace(/[^a-f0-9]/g, "a"),
    layer: "RGB-L1",
    kind: "ReceiveBlind",
    recipientId: `r-${id}`,
    assetPrecision: 6,
    ...overrides,
  }) as ActivityItem;

async function run(items: ActivityItem[]) {
  let result = new Map<string, RgbConfirmationProgress>();
  function Probe() {
    result = useRgbConfirmationProgress(items);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
  await act(async () => {});
  act(() => root.unmount());
  return result;
}

describe("useRgbConfirmationProgress", () => {
  it("reads each confirming transfer against its own minimum", async () => {
    api.listRgbReceiveRequests.mockResolvedValue({
      requests: [{ recipientId: "r-a", minConfirmations: 3 }],
    });
    api.getRgbTxConfirmations.mockResolvedValue({ confirmations: 1 });
    const progress = await run([
      confirming("a"),
      confirming("b", { type: "send", kind: "Send" }),
      confirming("c", { status: "confirmed" }),
    ]);
    expect(progress.get("a")).toEqual({ done: 1, needed: 3 });
    expect(progress.get("b")).toEqual({ done: 1, needed: 1 });
    expect(progress.has("c")).toBe(false);
  });

  it("leaves out what the indexer can't answer and caps the reads", async () => {
    api.getRgbTxConfirmations.mockReset().mockResolvedValue({ confirmations: null });
    api.listRgbReceiveRequests.mockResolvedValue({ requests: [] });
    const items = Array.from({ length: 15 }, (_, i) => confirming(`i${i}`));
    expect((await run(items)).size).toBe(0);
    expect(api.getRgbTxConfirmations).toHaveBeenCalledTimes(10);
  });

  it("flags a transaction the indexer has never seen only once the transfer is old enough", async () => {
    api.getRgbTxConfirmations.mockReset().mockResolvedValue({ confirmations: null, notFound: true });
    api.listRgbReceiveRequests.mockResolvedValue({ requests: [] });
    const progress = await run([
      confirming("a", { timestamp: Date.now() - 2 * 60 * 60_000 }),
      confirming("b", { timestamp: Date.now() - 60_000 }),
      confirming("c", { timestamp: undefined }),
    ]);
    expect(progress.get("a")).toMatchObject({ notSeen: true, done: 0 });
    expect(progress.has("b")).toBe(false);
    expect(progress.has("c")).toBe(false);
  });
});
