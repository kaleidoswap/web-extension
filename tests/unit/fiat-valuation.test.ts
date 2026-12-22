import { describe, expect, it } from "vitest";

import {
  btcHeadlineMode,
  isFiatValuedNetwork,
  lightningNodeNetwork,
  mixedHeadlineFormatters,
  summarizeBtcHeadline,
} from "@/lib/portfolio/fiat-valuation";

describe("isFiatValuedNetwork", () => {
  it("values mainnet only", () => {
    expect(isFiatValuedNetwork("mainnet")).toBe(true);
    for (const network of ["testnet", "signet", "regtest"] as const) {
      expect(isFiatValuedNetwork(network)).toBe(false);
    }
  });

  it("gives an unknown network no fiat value", () => {
    expect(isFiatValuedNetwork(null)).toBe(false);
    expect(isFiatValuedNetwork(undefined)).toBe(false);
  });
});

describe("lightningNodeNetwork", () => {
  it("maps Lightning chain names onto wallet networks", () => {
    expect(lightningNodeNetwork("bitcoin")).toBe("mainnet");
    expect(lightningNodeNetwork("mainnet")).toBe("mainnet");
    expect(lightningNodeNetwork("testnet")).toBe("testnet");
    expect(lightningNodeNetwork("signet")).toBe("signet");
    expect(lightningNodeNetwork("mutinynet")).toBe("signet");
    expect(lightningNodeNetwork("Regtest")).toBe("regtest");
  });

  it("returns null when the node reports nothing usable", () => {
    expect(lightningNodeNetwork(undefined)).toBeNull();
    expect(lightningNodeNetwork("")).toBeNull();
    expect(lightningNodeNetwork("liquid")).toBeNull();
  });
});

describe("summarizeBtcHeadline", () => {
  it("adds test sats to the total but values only the mainnet part", () => {
    const headline = summarizeBtcHeadline([
      { sats: 50_000, network: "mainnet", active: true },
      { sats: 1_000_000, network: "regtest", active: true },
      { sats: 20_000, network: "mainnet", active: true },
      { sats: 300_000, network: "signet", active: true },
    ]);
    expect(headline).toEqual({ totalSats: 1_370_000, fiatSats: 70_000, fiatValued: true });
  });

  it("has no fiat value when every active source is a test network", () => {
    expect(
      summarizeBtcHeadline([
        { sats: 1_000, network: "regtest", active: true },
        { sats: 2_000, network: "signet", active: true },
        { sats: 4_000, network: null, active: true },
        { sats: 0, network: "mainnet", active: false },
      ]),
    ).toEqual({ totalSats: 7_000, fiatSats: 0, fiatValued: false });
  });

  it("drops negative amounts", () => {
    expect(
      summarizeBtcHeadline([
        { sats: -10, network: "mainnet", active: true },
        { sats: 10, network: "mainnet", active: true },
      ]).totalSats,
    ).toBe(10);
  });
});

describe("btcHeadlineMode", () => {
  it("is mixed when test sats sit beside a mainnet value", () => {
    expect(btcHeadlineMode({ totalSats: 300, fiatSats: 100, fiatValued: true }, 100)).toBe("mixed");
  });

  it("is mainnet without test sats, even when empty", () => {
    expect(btcHeadlineMode({ totalSats: 100, fiatSats: 100, fiatValued: true }, 100)).toBe(
      "mainnet",
    );
    expect(btcHeadlineMode({ totalSats: 0, fiatSats: 0, fiatValued: true }, 0)).toBe("mainnet");
  });

  it("is test when nothing has a fiat value", () => {
    expect(btcHeadlineMode({ totalSats: 500, fiatSats: 0, fiatValued: false }, 0)).toBe("test");
    expect(btcHeadlineMode({ totalSats: 500, fiatSats: 0, fiatValued: true }, 0)).toBe("test");
  });

  it("stays mixed when only tokens carry the mainnet value", () => {
    expect(btcHeadlineMode({ totalSats: 500, fiatSats: 0, fiatValued: true }, 40)).toBe("mixed");
  });
});

describe("mixedHeadlineFormatters", () => {
  const formatters = mixedHeadlineFormatters({
    headlineSats: 1_370_000,
    headlineFiatSats: 70_000,
    testAmounts: [1_000_000, 300_000, 20_000],
    format: (sats) => `$${sats}`,
    formatTest: (sats) => `${sats} sats`,
    formatFiatValue: (sats) => `~$${sats}`,
  });

  it("formats test rows in BTC units with no fiat hint", () => {
    expect(formatters.format(300_000)).toBe("300000 sats");
    expect(formatters.formatFiatValue(300_000)).toBe("");
  });

  it("values the headline by its mainnet part", () => {
    expect(formatters.formatFiatValue(1_370_000)).toBe("~$70000");
  });

  it("keeps mainnet rows in fiat", () => {
    expect(formatters.format(50_000)).toBe("$50000");
    expect(formatters.formatFiatValue(50_000)).toBe("~$50000");
  });

  it("never values a mainnet row that collides with a test row", () => {
    expect(formatters.format(20_000)).toBe("20000 sats");
  });
});
