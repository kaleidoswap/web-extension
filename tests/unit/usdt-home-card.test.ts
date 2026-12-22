// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { UsdtHomeCard } from "@/components/dashboard/UsdtHomeCard";

describe("UsdtHomeCard", () => {
  it("offers a receive and nothing to send or back up", () => {
    const el = document.createElement("div");
    el.innerHTML = renderToStaticMarkup(createElement(UsdtHomeCard, { onReceive: () => {} }));
    expect(el.querySelector('[data-testid="usdt-home-receive"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="usdt-home-send"]')).toBeNull();
    expect(el.querySelector('[data-testid="usdt-home-balance"]')).toBeNull();
    expect(el.querySelector('[data-testid="usdt-home-backup"]')).toBeNull();
    expect(el.querySelector('[data-testid="usdt-home-network"]')).toBeNull();
  });

  it("names the network when the receiving account is not on mainnet", () => {
    const el = document.createElement("div");
    el.innerHTML = renderToStaticMarkup(
      createElement(UsdtHomeCard, { onReceive: () => {}, testNetworkLabel: "Mutinynet" }),
    );
    expect(el.querySelector('[data-testid="usdt-home-network"]')?.textContent).toBe("Mutinynet");
  });
});
