// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { QrCode } from "kaleido-ui";
import { qrNetworkLogo, QR_NETWORK_LOGOS } from "@/components/shared/qr-network-logo";

const render = (network?: string) => {
  const container = document.createElement("div");
  container.innerHTML = renderToStaticMarkup(
    createElement(QrCode, {
      value: "bitcoin:bc1qexample?amount=0.001",
      logoSrc: qrNetworkLogo(network),
    }),
  );
  return container;
};

describe("QR network branding", () => {
  it.each(Object.keys(QR_NETWORK_LOGOS))(
    "uses local %s artwork without changing QR modules",
    (network) => {
      const branded = render(network);
      const universal = render();
      expect(branded.querySelector("image")?.getAttribute("href")).toBe(qrNetworkLogo(network));
      const modules = (element: HTMLElement) =>
        [...element.querySelectorAll("svg > circle, svg > rect")].map((node) => node.outerHTML);
      expect(modules(branded)).toEqual(modules(universal));
      expect(branded.querySelector("svg > g")).toBeNull();
    },
  );
  it.each(["universal", "swap", undefined])("retains the Kaleido mark for %s", (network) => {
    const qr = render(network);
    expect(qr.querySelector("image")).toBeNull();
    expect(qr.querySelector("svg > g")).not.toBeNull();
  });
});

describe("asset and protocol artwork", () => {
  it("keeps the token artwork and adds the network at bottom right", async () => {
    const { AssetIcon } = await import("kaleido-ui");
    const container = document.createElement("div");
    container.innerHTML = renderToStaticMarkup(
      createElement(AssetIcon, {
        ticker: "USDT",
        logoUri: "/icons/crypto/usdt.png",
        size: 32,
        networkLogoSrc: "/icons/rgb/rgb-protocol.webp",
      }),
    );
    expect(container.querySelector('img[src="/icons/crypto/usdt.png"]')).not.toBeNull();
    const badge = container.querySelector("[data-asset-network-badge]");
    expect(badge?.className).toContain("-bottom-1 -right-1");
    expect(badge?.querySelector("img")?.getAttribute("src")).toBe("/icons/rgb/rgb-protocol.webp");
  });
  it("uses the bundled protocol artwork for the shared RGB protocol icon", async () => {
    const { RgbNetworkIcon } = await import("kaleido-ui");
    expect(renderToStaticMarkup(createElement(RgbNetworkIcon))).toMatch(
      /src="data:image\/webp;base64,/,
    );
  });
});
