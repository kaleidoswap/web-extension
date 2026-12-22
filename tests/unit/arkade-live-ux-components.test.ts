// @vitest-environment jsdom
//
// The Arkade↔Lightning corridor the live GUI test found opaque (a halted maker
// surfaced as raw errors). The upfront Send layer selector it also flagged was
// removed: the destination picks the layer.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({ getArkadeIntentsCard: vi.fn() }));

vi.mock("@/lib/runtime/background-api-protocol", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/runtime/background-api-protocol")>()),
  getArkadeIntentsCard: harness.getArkadeIntentsCard,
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

import { ArkadeIntentsCorridorPanel } from "@/components/intents/ArkadeIntentsCorridorPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  harness.getArkadeIntentsCard.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const q = (testId: string) => container.querySelector(`[data-testid="${testId}"]`);
const click = (el: Element | null) =>
  act(() => {
    (el as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });

describe("ArkadeIntentsCorridorPanel", () => {
  it("shows the paused message when the maker's card 404s", async () => {
    harness.getArkadeIntentsCard.mockResolvedValue({
      status: "paused",
      solverUrl: "https://maker.signet.kaleidoswap.com",
    });
    await act(async () =>
      root.render(createElement(ArkadeIntentsCorridorPanel, { initialDirection: "ark_to_ln" })),
    );
    const paused = q("intents-corridor-paused");
    expect(paused?.textContent).toContain("arkadeLive.solverPaused");
    expect(paused?.textContent).not.toMatch(/pricing_unavailable|404/);
  });

  it("quotes an entered amount against a live card", async () => {
    const onReceive = vi.fn();
    await act(async () =>
      root.render(
        createElement(ArkadeIntentsCorridorPanel, {
          initialDirection: "ln_to_ark",
          onReceive,
          initialCard: {
            status: "live",
            solverUrl: "https://maker.signet.kaleidoswap.com",
            feeBps: 50,
            receive: { minSats: 2000, maxSats: 100000 },
            send: { minSats: 1000, maxSats: 200000 },
          },
        }),
      ),
    );
    expect(harness.getArkadeIntentsCard).not.toHaveBeenCalled();
    const input = q("intents-corridor-amount") as HTMLInputElement;
    expect(input).toBeTruthy();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "10000");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.textContent).toContain("arkadeLive.createInvoiceFor");
    const cta = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("arkadeLive.createInvoiceFor"),
    );
    click(cta ?? null);
    expect(onReceive).toHaveBeenCalledWith(10000);
  });

  it("asks for the amount on Lightning → Arkade even without a card to price it", async () => {
    const onReceive = vi.fn();
    await act(async () =>
      root.render(
        createElement(ArkadeIntentsCorridorPanel, {
          initialDirection: "ln_to_ark",
          lockDirection: true,
          onReceive,
          initialCard: { status: "unknown" },
        }),
      ),
    );
    expect(q("intents-direction-toggle")).toBeNull();
    const cta = q("intents-corridor-receive") as HTMLButtonElement;
    expect(cta.disabled).toBe(true);
    const input = q("intents-corridor-amount") as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "15000");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(cta.disabled).toBe(false);
    click(cta);
    expect(onReceive).toHaveBeenCalledWith(15000);
  });
});

describe("ArkadeIntentsCorridorPanel amount limits", () => {
  const live = {
    status: "live" as const,
    solverUrl: "https://maker.signet.kaleidoswap.com",
    feeBps: 50,
    receive: { minSats: 10_000, maxSats: 1_435_906 },
  };
  const typeAmount = async (value: string) => {
    const input = q("intents-corridor-amount") as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  it.each([
    ["3000", "arkadeLive.belowMinimum", { min: "10,000" }],
    ["2000000", "arkadeLive.aboveMaximum", { max: "1,435,906" }],
  ])("explains %s sat and disables the create button", async (amount, key, opts) => {
    const onReceive = vi.fn();
    await act(async () =>
      root.render(
        createElement(ArkadeIntentsCorridorPanel, {
          initialDirection: "ln_to_ark",
          lockDirection: true,
          onReceive,
          initialCard: live,
        }),
      ),
    );
    await typeAmount(amount);
    const expected = `${key} ${JSON.stringify(opts)}`;
    expect(q("intents-corridor-out-of-range")?.textContent).toBe(expected);
    const cta = q("intents-corridor-receive") as HTMLButtonElement;
    expect(cta.disabled).toBe(true);
    expect(cta.textContent).toBe(expected);
    click(cta);
    expect(onReceive).not.toHaveBeenCalled();
  });

  it("stays quiet before an amount is typed", async () => {
    await act(async () =>
      root.render(
        createElement(ArkadeIntentsCorridorPanel, {
          initialDirection: "ln_to_ark",
          lockDirection: true,
          onReceive: vi.fn(),
          initialCard: live,
        }),
      ),
    );
    expect(q("intents-corridor-out-of-range")).toBeNull();
    expect(q("intents-corridor-limits")).toBeTruthy();
  });
});

describe("IntentsRefundReady", () => {
  it("shows the gross lockup as the refundable total, fee included once", async () => {
    const { IntentsRefundReady } = await import("@/components/intents/IntentsRefundScreens");
    const { formatSats } = await import("@/lib/intents/format-sats");
    await act(async () =>
      root.render(
        createElement(IntentsRefundReady, {
          lockedSats: 10_100,
          feeSats: 100,
          onRefund: () => {},
        }),
      ),
    );
    const text = container.textContent ?? "";
    expect(text).toContain(`${formatSats(10_100)} sat`);
    expect(text).not.toContain(formatSats(10_200));
  });
});
