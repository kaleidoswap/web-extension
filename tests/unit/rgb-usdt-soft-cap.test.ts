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

describe("mainnet USDT recommended amount", () => {
  const generate = (el: HTMLElement) => q(el, "rgb-receive-generate") as HTMLButtonElement | null;

  it("warns above the recommended amount but still lets the user receive", () => {
    const el = render({ amount: "150", amountCap: { held: 0, remaining: 100 } });
    expect(q(el, "rgb-receive-usdt-cap")?.textContent).toContain("more than the 100 USDT left");
    expect(generate(el)?.disabled).toBe(false);
  });

  it("warns when the wallet already holds the recommended amount, without blocking", () => {
    const el = render({ amount: "10", amountCap: { held: 120, remaining: 0 } });
    expect(q(el, "rgb-receive-usdt-cap")?.textContent).toContain("already holds 100 USDT or more");
    expect(generate(el)?.disabled).toBe(false);
  });

  it("only advises within the recommended amount", () => {
    const el = render({ amount: "50", amountCap: { held: 0, remaining: 100 } });
    expect(q(el, "rgb-receive-usdt-cap")?.textContent).toContain("We recommend at most 100 USDT");
  });
});

describe("first USDT receive", () => {
  const SIGNET_USDT = "rgb:uVMNCuVU-U00Y_wv-6~7ZbW7-tEuUMcE-pB0wDzC-nt7Qsdc";

  it("shows the expected USDT contract and the Tether logo, not the generic RGB one", () => {
    const el = render({ assetId: "", expectedAssetId: SIGNET_USDT });
    expect(q(el, "rgb-receive-expected-asset")?.textContent).toContain(SIGNET_USDT);
    // The generic RGB logo appears once, as the network badge, not as the asset logo.
    expect(el.innerHTML.split("rgb-protocol.webp").length - 1).toBe(1);
  });

  it("shows no contract once a specific asset is chosen", () => {
    const el = render({ expectedAssetId: SIGNET_USDT });
    expect(q(el, "rgb-receive-expected-asset")).toBeNull();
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
