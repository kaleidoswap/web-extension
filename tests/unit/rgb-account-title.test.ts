import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { resolveRgbAccountTitle } from "@/lib/transfers/external-lightning";
import { NetworkBadgeWrapper } from "@/components/shared/NetworkBadgeWrapper";

/**
 * The RGB slot on the receive screen covers two different wallets — node-less
 * RGB, and the same wallet with an RLN node attached — plus the case where the
 * user has pointed us at their own node instead. One fixed title cannot be true
 * of all three, and the failures are not symmetric: claiming "RLN" without a
 * node names something that isn't there.
 */
describe("RGB destination title", () => {
  it("says RGB when no Lightning node is attached", () => {
    // The node-less wallet: rgbConnected is true via RGB_L1, so the row shows,
    // but there is no RLN node behind it.
    expect(resolveRgbAccountTitle({ externalRoute: "configure", rlnConnected: false })).toBe("RGB");
  });

  it("says RLN once the node is connected", () => {
    expect(resolveRgbAccountTitle({ externalRoute: "rln", rlnConnected: true })).toBe("RLN");
    // Connected but never explicitly selected as the external provider — still
    // an RLN node, so it must not fall back to a bare "RGB".
    expect(resolveRgbAccountTitle({ externalRoute: "configure", rlnConnected: true })).toBe("RLN");
  });

  it("names an external node when the wallet is pointed at one", () => {
    expect(resolveRgbAccountTitle({ externalRoute: "nwc", rlnConnected: false })).toBe(
      "Lightning node",
    );
    // An external node is a deliberate choice, so it wins over our own RLN.
    expect(resolveRgbAccountTitle({ externalRoute: "nwc", rlnConnected: true })).toBe(
      "Lightning node",
    );
  });
});

describe("Lightning network badge", () => {
  it("wears the same chip as every other network", () => {
    const ln = renderToStaticMarkup(
      createElement(NetworkBadgeWrapper, { network: "LN", size: "sm" }),
    );
    const spark = renderToStaticMarkup(
      createElement(NetworkBadgeWrapper, { network: "Spark", size: "sm" }),
    );

    // Lightning used to render full-bleed: chip switched off, artwork blown up
    // to the chip's own 24px, which made it the one heavy mark in a row of
    // glyphs. It must keep its chip, like Spark's.
    expect(ln).not.toContain("!bg-transparent");
    expect(ln).not.toContain("!size-6");
    expect(ln).toContain("size-6");
    expect(spark).toContain("size-6");

    // A bare bolt in currentColor, forced white — not the circle-baked asset.
    expect(ln).toContain("text-white");
    expect(ln).not.toContain("/icons/lightning/lightning.svg");
  });
});
