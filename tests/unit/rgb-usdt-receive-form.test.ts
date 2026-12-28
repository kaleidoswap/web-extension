// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { RgbReceiveForm } from "@/components/deposit/RgbReceiveForm";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function render(props: Partial<Parameters<typeof RgbReceiveForm>[0]>) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(
      createElement(RgbReceiveForm, {
        rgbNetwork: "signet",
        assetTicker: "USDT",
        assetId: "rgb:usdt",
        amount: "",
        onAmountChange: () => undefined,
        unitLabel: "USDT",
        expirySeconds: 86_400,
        onExpiryChange: () => undefined,
        minConfirmations: 1,
        onMinConfirmationsChange: () => undefined,
        usePrivacy: false,
        setUsePrivacy: () => undefined,
        colorableUtxoCount: 0,
        needsColorableUtxos: false,
        onOpenCreateUtxos: () => undefined,
        onPrepareSlots: () => undefined,
        loading: false,
        onGenerate: () => undefined,
        ...props,
      }),
    );
  });
  return host;
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const q = (el: HTMLElement, id: string) => el.querySelector(`[data-testid="${id}"]`);

describe("USDT receive", () => {
  const SIGNET_USDT = "rgb:aLvfTddr-1JFgHMk-eWhCKg4-c3bKHdR-sXDrcGu-umKmTBw";
  const click = (el: HTMLElement, id: string) =>
    act(() => (q(el, id) as HTMLButtonElement).click());

  it("names the contract and lets the user set an amount on a first receive", () => {
    const el = render({ assetId: SIGNET_USDT, assetPrecision: 6 });
    expect(q(el, "usdt-contract-note")?.textContent).toContain("rgb:aLvfTddr");
    expect(q(el, "rgb-receive-asset-note")).toBeNull();
    click(el, "rgb-receive-fixed-amount");
    expect(q(el, "rgb-receive-amount")).not.toBeNull();
  });

  it("keeps the receive mode under Advanced", () => {
    const el = render({ assetId: SIGNET_USDT });
    expect(q(el, "rgb-receive-mode-blinded")).toBeNull();
    click(el, "rgb-receive-advanced-toggle");
    expect(q(el, "rgb-receive-mode-blinded")).not.toBeNull();
  });

  it("offers BTC for later without blocking the receive", () => {
    const onAddBtc = vi.fn();
    const el = render({ assetId: SIGNET_USDT, blindedNeedsBtc: true, onAddBtc });
    expect((q(el, "rgb-receive-generate") as HTMLButtonElement).disabled).toBe(false);
    click(el, "rgb-receive-add-btc");
    expect(onAddBtc).toHaveBeenCalledOnce();
  });

  it("shows no amount warning on mainnet", () => {
    const el = render({
      rgbNetwork: "mainnet",
      assetId: "rgb:k5Xrr3uw-jJ38RVZ-dDWbmiW-4qBqh9i-uUR4V7X-R_yHB58",
      amount: "150",
    });
    expect(el.textContent).not.toContain("100 USDT");
    expect((q(el, "rgb-receive-generate") as HTMLButtonElement).disabled).toBe(false);
  });

  it("treats another contract as any RGB asset, whatever its ticker", () => {
    const el = render({ assetId: "rgb:other", blindedNeedsBtc: true });
    expect(q(el, "usdt-contract-note")).toBeNull();
    expect(q(el, "rgb-receive-usdt-btc-later")).toBeNull();
    expect(q(el, "rgb-receive-mode-blinded")).not.toBeNull();
  });
});

describe("blinded invoice amount", () => {
  it.each(["1e-8", "0.000000001"])("blocks an unrepresentable fixed amount of %s", (amount) => {
    const el = render({ usePrivacy: true, colorableUtxoCount: 1, amount, assetPrecision: 8 });
    expect((q(el, "rgb-receive-generate") as HTMLButtonElement).disabled).toBe(true);
  });

  it("leaves the amount to the sender by default and asks for one when fixed", () => {
    const el = render({ usePrivacy: true, colorableUtxoCount: 1 });
    expect(q(el, "rgb-receive-amount")).toBeNull();
    expect(q(el, "rgb-receive-any-amount")?.getAttribute("aria-checked")).toBe("true");
    act(() => (q(el, "rgb-receive-fixed-amount") as HTMLButtonElement).click());
    expect(q(el, "rgb-receive-amount")).not.toBeNull();
    expect((q(el, "rgb-receive-generate") as HTMLButtonElement).disabled).toBe(true);
  });

  it("never hides an amount that is already set", () => {
    const el = render({ usePrivacy: true, colorableUtxoCount: 1, amount: "5" });
    expect(q(el, "rgb-receive-fixed-amount")?.getAttribute("aria-checked")).toBe("true");
    expect(q(el, "rgb-receive-amount")).not.toBeNull();
  });

  it("witness also defaults to any amount and lets the user choose a fixed amount", () => {
    const el = render({ usePrivacy: false });
    expect(q(el, "rgb-receive-any-amount")?.getAttribute("aria-checked")).toBe("true");
    expect(q(el, "rgb-receive-amount")).toBeNull();
    act(() => (q(el, "rgb-receive-fixed-amount") as HTMLButtonElement).click());
    expect(q(el, "rgb-receive-amount")).not.toBeNull();
  });
});

describe("receiving slots still confirming", () => {
  it("says blinded is confirming instead of asking for bitcoin", () => {
    const el = render({ usePrivacy: false, colorableUtxoCount: 0, btcConfirming: true });
    expect(q(el, "rgb-receive-blinded-confirming")).not.toBeNull();
    expect(q(el, "rgb-receive-blinded-needs-btc")).toBeNull();
    expect(q(el, "rgb-receive-prepare-one-click")).toBeNull();
    expect((q(el, "rgb-receive-mode-blinded") as HTMLButtonElement).disabled).toBe(true);
  });
});
