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

describe("RGB receive form without BTC", () => {
  it("disables blinded and offers no slot preparation", () => {
    const el = render({ blindedNeedsBtc: true });
    const blinded = q(el, "rgb-receive-mode-blinded") as HTMLButtonElement;
    expect(blinded.disabled).toBe(true);
    expect(blinded.textContent).toContain("Needs bitcoin");
    expect(q(el, "rgb-receive-blinded-needs-btc")).not.toBeNull();
    expect(q(el, "rgb-receive-prepare-one-click")).toBeNull();
    expect(q(el, "rgb-receive-prepare")).toBeNull();
    expect(q(el, "rgb-receive-generate")).not.toBeNull();
  });

  it("keeps blinded and the one-click preparation when the wallet has BTC", () => {
    const el = render({ blindedNeedsBtc: false });
    expect((q(el, "rgb-receive-mode-blinded") as HTMLButtonElement).disabled).toBe(false);
    expect(q(el, "rgb-receive-blinded-needs-btc")).toBeNull();
    expect(q(el, "rgb-receive-prepare-one-click")).not.toBeNull();
  });

  it("allows Any amount in Witness mode without blocking generation", () => {
    const el = render({ usePrivacy: false, amount: "" });
    expect(q(el, "rgb-receive-any-amount")).not.toBeNull();
    expect(q(el, "rgb-receive-fixed-amount")).not.toBeNull();
    const generateBtn = q(el, "rgb-receive-generate") as HTMLButtonElement;
    expect(generateBtn.disabled).toBe(false);
  });
});
