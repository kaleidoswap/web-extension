// @vitest-environment jsdom
//
// The refund dead-end on a swept batch: pressing "Refund X sat" can flip the
// swap to needs_recovery (the lockup's batch was swept), and the error screen
// used to say "Recover VTXOs first" while offering only Retry — a retry of
// the same refused refund. These pin that the recovery is actionable from the
// screen that asks for it.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  arkRecoverVtxos: vi.fn(),
  listArkadeIntentsSwaps: vi.fn(),
  refundArkadeIntentsSwap: vi.fn(),
}));

vi.mock("@/lib/runtime/background-api-protocol", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/runtime/background-api-protocol")>()),
  arkRecoverVtxos: harness.arkRecoverVtxos,
  listArkadeIntentsSwaps: harness.listArkadeIntentsSwaps,
  refundArkadeIntentsSwap: harness.refundArkadeIntentsSwap,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
    i18n: { language: "en" },
  }),
  initReactI18next: { type: "3rdParty", init: () => {} },
  Trans: ({ children }: { children: unknown }) => children,
}));

import { ArkadeIntentsSwapDetail } from "@/components/intents/ArkadeIntentsSwapDetail";
import type { ArkadeIntentsSwapView } from "@/lib/runtime/background-api-protocol";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const swap = (over: Partial<ArkadeIntentsSwapView> = {}): ArkadeIntentsSwapView => ({
  id: "rfq-swept",
  direction: "send",
  phase: "needs_recovery",
  createdAt: 1_790_000_000,
  fromAmountSats: 10_100,
  toAmountSats: 10_000,
  feeSats: 100,
  ...over,
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  harness.arkRecoverVtxos.mockReset().mockResolvedValue({ txid: "recovery-tx" });
  harness.listArkadeIntentsSwaps.mockReset().mockResolvedValue({ swaps: [] });
  harness.refundArkadeIntentsSwap.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const q = (testId: string) => container.querySelector(`[data-testid="${testId}"]`);
const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
};

const render = (initialSwap: ArkadeIntentsSwapView) =>
  act(() =>
    root.render(
      createElement(ArkadeIntentsSwapDetail, {
        swapId: initialSwap.id,
        initialSwap,
        onBack() {},
      }),
    ),
  );

describe("recovery on the refund error screen", () => {
  it("offers the recovery on a needs_recovery swap opened from Activity", async () => {
    const record = swap();
    harness.listArkadeIntentsSwaps.mockResolvedValue({ swaps: [record] });
    render(record);
    await flush();

    expect(q("intents-refund-error")).not.toBeNull();
    expect(container.textContent).toContain("arkadeLive.refundError.needs_recovery.headline");
    expect(q("intents-recover-cta")).not.toBeNull();
  });

  it("shows the recovery after a refund press flips the swap to recover", async () => {
    // Refundable at render time; the push discovers the swept batch.
    const before = swap({ phase: "failed", stuck: "refund" });
    harness.listArkadeIntentsSwaps.mockResolvedValue({ swaps: [before] });
    harness.refundArkadeIntentsSwap.mockResolvedValue({
      swap: before,
      outcome: { kind: "recover" },
    });
    render(before);
    await flush();

    expect(q("intents-refund-cta")).not.toBeNull();
    await act(async () => {
      (q("intents-refund-cta") as HTMLElement).click();
    });
    await flush();

    expect(q("intents-refund-error")).not.toBeNull();
    expect(container.textContent).toContain("arkadeLive.refundError.needs_recovery.headline");
    expect(q("intents-recover-cta")).not.toBeNull();
  });

  it("the recovery CTA runs the VTXO recovery", async () => {
    const record = swap();
    harness.listArkadeIntentsSwaps.mockResolvedValue({ swaps: [record] });
    render(record);
    await flush();

    await act(async () => {
      (q("intents-recover-cta") as HTMLElement).click();
    });
    await flush();

    expect(harness.arkRecoverVtxos).toHaveBeenCalledTimes(1);
  });

  it("keeps Retry, not the recovery CTA, for errors that are not needs_recovery", async () => {
    const record = swap({
      phase: "failed",
      stuck: undefined,
      failureReason: "still funded",
    });
    harness.listArkadeIntentsSwaps.mockResolvedValue({ swaps: [record] });
    render(record);
    await flush();

    expect(q("intents-refund-error")).not.toBeNull();
    expect(q("intents-recover-cta")).toBeNull();
    expect(container.textContent).toContain("paymentsUx.retry");
  });
});
