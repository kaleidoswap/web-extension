// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReceiveRoutePicker } from "@/components/deposit/ReceiveRouteSelector";
import { RgbReceiveRequests } from "@/components/rgb/RgbReceiveRequests";
import { AmountConversionHint, AmountUnitSelector } from "@/components/shared/AmountUnitSelector";
import { resolveReceiveRoutes } from "@/lib/transfers/route-resolver";
import type { RgbReceiveRequest } from "@/lib/transfers/rgb-requests";

vi.mock("react-i18next", async () => {
  const { en } = await import("@/i18n/locales/en");
  const t = (key: string, params?: Record<string, unknown>) => {
    const raw = key
      .split(".")
      .reduce<unknown>(
        (node, part) =>
          typeof node === "object" && node !== null
            ? (node as Record<string, unknown>)[part]
            : undefined,
        en,
      );
    if (typeof raw !== "string") return key;
    if (!params) return raw;
    return raw.replace(/\{\{(\w+)\}\}/g, (_, name: string) =>
      params[name] !== undefined ? String(params[name]) : `{{${name}}}`,
    );
  };
  const i18n = { language: "en" };
  return {
    initReactI18next: { type: "3rdParty", init: () => {} },
    useTranslation: () => ({ i18n, t }),
  };
});

const mocks = vi.hoisted(() => ({
  listRgbReceiveRequests: vi.fn(),
  updateRgbReceiveRequest: vi.fn(),
  store: {
    accounts: {
      RGB_L1: { connected: true, network: "signet" },
    },
    setCurrentView: vi.fn(),
    setSelectedAssetId: vi.fn(),
  },
}));

vi.mock("@/lib/runtime/background-api-protocol", () => ({
  listRgbReceiveRequests: mocks.listRgbReceiveRequests,
  updateRgbReceiveRequest: mocks.updateRgbReceiveRequest,
}));

vi.mock("@/store/wallet-store", () => ({
  useWalletStore: (select: (state: typeof mocks.store) => unknown) => select(mocks.store),
}));

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  mocks.listRgbReceiveRequests.mockReset();
  mocks.updateRgbReceiveRequest.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("RGB receive UI clarity and customization", () => {
  it("labels RGB on-chain receive as RGB invoice instead of Bitcoin address → RGB", () => {
    const routes = resolveReceiveRoutes({
      assetFamily: "RGB",
      accounts: {
        RGB: true,
        RGB_L1: false,
        SPARK: false,
        ARKADE: false,
        BARK: false,
        LIQUID: false,
      },
      isLightningAvailable: true,
    });

    act(() => {
      root.render(
        createElement(ReceiveRoutePicker, {
          routes,
          selected: { account: "RGB", method: "rgb_l1" },
          accountTitles: { RGB: "RLN" },
          onSelect: vi.fn(),
        }),
      );
    });

    const summary = container.querySelector('[data-testid="receive-route-summary"]');
    expect(summary?.textContent).toContain("Payment method");
    expect(summary?.textContent).toContain("RGB invoice");
    expect(summary?.textContent).toContain("Into RLN account");
    expect(summary?.textContent).not.toContain("Bitcoin address");
    expect(summary?.textContent).not.toContain("→");
  });

  it("lets the user customize an active RGB invoice directly from the QR screen", async () => {
    const waitingRequest: RgbReceiveRequest = {
      recipientId: "utxob:test-1",
      invoice: "rgb:~/~/utxob:test-1",
      assetId: null,
      amount: null,
      witness: false,
      createdAt: Math.floor(Date.now() / 1000) - 30,
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      minConfirmations: 1,
      status: "waiting",
      archived: false,
    };

    mocks.listRgbReceiveRequests.mockResolvedValue({
      scope: "rgb-l1:signet",
      network: "signet",
      lastSyncedAt: Date.now(),
      requests: [waitingRequest],
    });

    const onCustomize = vi.fn();

    await act(async () => {
      root.render(
        createElement(
          RgbReceiveRequests,
          {
            receiveOnly: true,
            autoStart: true,
            onCustomize,
          },
          createElement("div", { "data-testid": "mock-rgb-form" }, "Editable RGB Form"),
        ),
      );
    });

    // Wait for verification sync after autoStart selection
    await act(async () => {
      await Promise.resolve();
    });

    expect(container.textContent).toContain("New RGB asset");
    expect(container.textContent).toContain("Blinded");

    const customizeBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="rgb-customize-invoice"]',
    );
    expect(customizeBtn).not.toBeNull();
    expect(customizeBtn?.textContent).toContain("Customize invoice");

    await act(async () => {
      customizeBtn!.click();
    });

    expect(onCustomize).toHaveBeenCalledWith(waitingRequest);
    expect(container.querySelector('[data-testid="mock-rgb-form"]')).not.toBeNull();
  });

  it("opens currency sheet when tapping an already-active fiat unit and flips unit via conversion hint", async () => {
    const onSelect = vi.fn();
    const onToggle = vi.fn();

    await act(async () => {
      root.render(
        createElement(
          "div",
          null,
          createElement(AmountUnitSelector, {
            options: [
              { id: "sats", label: "sats", symbol: "sats" },
              { id: "BTC", label: "BTC", symbol: "₿" },
              { id: "USD", label: "USD", symbol: "$" },
              { id: "EUR", label: "EUR", symbol: "€" },
            ],
            selectedUnit: "USD",
            onSelect,
          }),
          createElement(AmountConversionHint, {
            hint: "≈ 12,500 sats",
            onToggle,
          }),
        ),
      );
    });

    const active = container.querySelector(
      'button[data-testid="amount-unit-selector"]',
    );
    expect(active?.getAttribute("data-unit")).toBe("USD");
    expect(active?.querySelector('[data-testid="amount-unit-active"]')?.textContent).toBe("USD");
    expect(container.querySelector('[data-testid="amount-conversion-hint"]')?.textContent).toBe(
      "≈ 12,500 sats",
    );

    // Tapping USD while already active opens the chooser sheet
    await act(async () => {
      (active as HTMLButtonElement).click();
    });
    const eurOpt = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="amount-unit-option-EUR"]',
    );
    expect(eurOpt).not.toBeNull();
    await act(async () => {
      eurOpt!.click();
    });
    expect(onSelect).toHaveBeenCalledWith("EUR");

    // Tapping the conversion hint flips units in 1 tap
    const hintBtn = container
      .querySelector('[data-testid="amount-conversion-hint"]')!
      .closest("button")!;
    await act(async () => {
      hintBtn.click();
    });
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});
