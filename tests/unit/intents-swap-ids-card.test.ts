// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));

vi.mock("@/lib/runtime/background-api-protocol", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/runtime/background-api-protocol")>()),
  listArkadeIntentsSwaps: vi.fn(() => new Promise(() => {})),
}));

import { ArkadeIntentsSwapDetail } from "@/components/intents/ArkadeIntentsSwapDetail";
import { IntentsSwapIdsCard } from "@/components/intents/IntentsSwapIdsCard";
import { intentsSwapDetailFields } from "@/lib/intents/swap-details-text";
import type { ArkadeIntentsSwapView } from "@/lib/runtime/background-api-protocol";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const swap = (over: Partial<ArkadeIntentsSwapView> = {}): ArkadeIntentsSwapView => ({
  id: "f677a1180518b2a03cbfd1d8bbc2394295d42ea9dfd5c3c952dbc572c54584de",
  direction: "send",
  phase: "funded",
  createdAt: 1_790_000_000,
  fromAmountSats: 10_100,
  toAmountSats: 10_000,
  feeSats: 100,
  refundLocktime: 1_790_005_400,
  fundingTxid: "171d5760aa11bb22cc33dd44ee55ff6600112233445566778899aabbc70c2a9d",
  ...over,
});

const t = (key: string) => key;
const keys = (s: ArkadeIntentsSwapView) => intentsSwapDetailFields(s, t).map((f) => f.key);

describe("refund window line", () => {
  it("shows while the swap can still need a refund", () => {
    for (const phase of ["prepared", "funded", "failed", "needs_recovery"] as const) {
      expect(keys(swap({ phase }))).toContain("refundFrom");
    }
  });
  it("is gone once the swap is over", () => {
    for (const phase of ["refunded", "settled", "cancelled"] as const) {
      expect(keys(swap({ phase }))).not.toContain("refundFrom");
    }
  });
});

describe("IntentsSwapIdsCard copy confirmation", () => {
  let container: HTMLDivElement;
  let root: Root;
  const writeText = vi.fn();

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    writeText.mockReset().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const q = (id: string) => container.querySelector(`[data-testid="${id}"]`);

  it("marks the tapped row as copied, inline", async () => {
    act(() => root.render(createElement(IntentsSwapIdsCard, { swap: swap() })));
    await act(async () => {
      (q("intents-copy-swapId") as HTMLButtonElement).click();
    });
    expect(writeText).toHaveBeenCalledWith(swap().id);
    expect(q("intents-copy-swapId")?.getAttribute("data-copied")).toBe("true");
    expect(q("intents-copy-swapId")?.textContent).toContain("arkadeLive.copiedToClipboard");
    expect(q("intents-copy-lockupTx")?.hasAttribute("data-copied")).toBe(false);
  });

  it("confirms copy-all on the button itself", async () => {
    act(() =>
      root.render(createElement(IntentsSwapIdsCard, { swap: swap(), detailsText: "all of it" })),
    );
    await act(async () => {
      (q("intents-copy-details") as HTMLButtonElement).click();
    });
    expect(writeText).toHaveBeenCalledWith("all of it");
    expect(q("intents-copy-details")?.textContent).toContain("arkadeLive.detailsCopied");
  });

  it("confirms the refunded receipt's Copy details in place", async () => {
    act(() =>
      root.render(
        createElement(ArkadeIntentsSwapDetail, {
          swapId: swap().id,
          initialSwap: swap({ phase: "refunded", resolvedTxid: "ab".repeat(32) }),
          onBack() {},
        }),
      ),
    );
    expect(q("intents-refunded")).toBeTruthy();
    await act(async () => {
      (q("intents-copy-details") as HTMLButtonElement).click();
    });
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining(swap().id));
    expect(q("intents-copy-details")?.getAttribute("data-copied")).toBe("true");
    expect(q("intents-copy-details")?.textContent).toContain("arkadeLive.detailsCopied");
    expect(container.textContent).not.toContain("arkadeLive.detailRefundFrom");
  });
});
