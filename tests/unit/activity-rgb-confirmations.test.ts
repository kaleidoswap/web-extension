// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => {} },
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options && "done" in options ? `${key}:${options.done}/${options.needed}` : key,
  }),
}));

const api = vi.hoisted(() => ({
  getRgbTxConfirmations: vi.fn(),
  listRgbReceiveRequests: vi.fn(),
}));
vi.mock("@/lib/runtime/background-api-protocol", () => api);

import { ActivityDetailsPanel } from "@/components/activity/ActivityDetailsPanel";
import { AssetActivitySection } from "@/components/asset-detail/AssetActivitySection";
import type { ActivityItem } from "@/components/activity/types";

const base: ActivityItem = {
  id: "transfer-1",
  type: "receive",
  source: "transfer",
  asset: "rgb:usdt",
  assetTicker: "USDT",
  assetPrecision: 6,
  amount: "5",
  status: "pending",
  phase: "confirming",
  txid: "ab".repeat(32),
  layer: "RGB-L1",
  kind: "ReceiveWitness",
  recipientId: "recipient-1",
};

let root: Root | null = null;
let host: HTMLDivElement | null = null;

async function render(item: ActivityItem) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      createElement(ActivityDetailsPanel, {
        item,
        copiedField: null,
        onCopy: () => {},
        formatBtcAmount: (sats: number | bigint) => String(sats),
      }),
    );
  });
  await act(async () => {});
  return host;
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  vi.clearAllMocks();
});

const q = (el: HTMLElement, id: string) => el.querySelector(`[data-testid="${id}"]`)?.textContent;

describe("confirming RGB transfer", () => {
  it("counts confirmations against the request's minimum", async () => {
    api.getRgbTxConfirmations.mockResolvedValue({ confirmations: 1 });
    api.listRgbReceiveRequests.mockResolvedValue({
      requests: [{ recipientId: "recipient-1", minConfirmations: 3 }],
    });
    const el = await render(base);
    expect(q(el, "activity-rgb-phase")).toBe("rgbPhase.confirmingProgress:1/3");
    expect(q(el, "activity-rgb-phase-reason")).toBe("rgbPhaseReason.confirmingProgress:1/3");
  });

  it("needs one confirmation for a send", async () => {
    api.getRgbTxConfirmations.mockResolvedValue({ confirmations: 0 });
    const el = await render({ ...base, type: "send", kind: "Send" });
    expect(api.listRgbReceiveRequests).not.toHaveBeenCalled();
    expect(q(el, "activity-rgb-phase")).toBe("rgbPhase.confirmingProgress:0/1");
  });

  it("keeps the generic text when the indexer can't say", async () => {
    api.getRgbTxConfirmations.mockResolvedValue({ confirmations: null });
    api.listRgbReceiveRequests.mockResolvedValue({ requests: [] });
    const el = await render(base);
    expect(q(el, "activity-rgb-phase")).toBe("rgbPhase.confirming");
  });

  it("falls back to the wallet's receive minimum when the request is gone", async () => {
    api.getRgbTxConfirmations.mockResolvedValue({ confirmations: 1 });
    api.listRgbReceiveRequests.mockResolvedValue({ requests: [] });
    const el = await render(base);
    expect(q(el, "activity-rgb-phase")).toBe("rgbPhase.confirmingProgress:1/3");
  });
});

describe("asset page activity", () => {
  it("shows how many confirmations a pending receive still needs", async () => {
    api.getRgbTxConfirmations.mockResolvedValue({ confirmations: 2 });
    api.listRgbReceiveRequests.mockResolvedValue({
      requests: [{ recipientId: "recipient-1", minConfirmations: 3 }],
    });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        createElement(AssetActivitySection, {
          isBitcoin: false,
          isRgbAsset: true,
          assetTicker: "NSA",
          formatBtc: (sat: number) => String(sat),
          isBtcActivityLoading: false,
          btcActivityError: null,
          filteredBtcActivity: [],
          availableBtcActivityFilters: ["all"],
          btcActivityFilter: "all",
          onBtcFilterChange: () => {},
          onRefreshBtc: () => {},
          isActivityLoading: false,
          activityError: null,
          filteredRgbActivity: [
            {
              id: "transfer-1",
              type: "receive",
              layer: "RGB-L1",
              amount: "1",
              status: "pending",
              txid: "ab".repeat(32),
              kind: "ReceiveWitness",
              recipientId: "recipient-1",
              phase: "confirming",
            },
          ],
          availableAssetActivityFilters: ["all"],
          assetActivityFilter: "all",
          onAssetFilterChange: () => {},
          onRefreshRgb: () => {},
        }),
      );
    });
    await act(async () => {});
    expect(q(host, "rgb-transfer-phase")).toBe("rgbPhase.confirmingProgress:2/3");
  });
});
