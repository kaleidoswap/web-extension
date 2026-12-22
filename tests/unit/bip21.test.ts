import { describe, expect, it } from "vitest";

import {
  buildArkadeReceiveUri,
  buildRgbReceiveUri,
  buildSparkReceiveUri,
  decodeBip21,
  decodeLiquidUri,
  encodeBip21,
  isLiquidUri,
  parseUriAmount,
  resolvePreferredBip21Destination,
} from "@/lib/transfers/bip21";
import { buildBtcReceiveGenerationPlan } from "@/lib/transfers/execution";
import { routeAccounts } from "../helpers/route-accounts";

const LIQUID_ADDR =
  "VJLJhGf8kRQE7Did6zYA2JuBjkDG1d5v1D5cJwVMcujGE1YGJckXijtmTiLrLNEYUyGj24SZupiAXRVP";
const LIQUID_USDT = "ce091c998b83c78bb71a632313ba3760f1763d9cfcffae02258ffa9865a37bd2";

describe("liquid payment URI", () => {
  it("detects liquidnetwork: and liquidtestnet: schemes", () => {
    expect(isLiquidUri(`liquidnetwork:${LIQUID_ADDR}`)).toBe(true);
    expect(isLiquidUri(`LIQUIDTESTNET:${LIQUID_ADDR}`)).toBe(true);
    expect(isLiquidUri(`bitcoin:${LIQUID_ADDR}`)).toBe(false);
    expect(isLiquidUri(LIQUID_ADDR)).toBe(false);
  });

  it("decodes address, scheme, amount and assetid", () => {
    const p = decodeLiquidUri(`liquidnetwork:${LIQUID_ADDR}?amount=2&assetid=${LIQUID_USDT}`);
    expect(p).toEqual({
      address: LIQUID_ADDR,
      scheme: "liquidnetwork",
      amount: 2,
      amountText: "2",
      assetid: LIQUID_USDT,
    });
  });

  it("decodes a bare liquidnetwork: address with no query", () => {
    expect(decodeLiquidUri(`liquidnetwork:${LIQUID_ADDR}`)).toEqual({
      address: LIQUID_ADDR,
      scheme: "liquidnetwork",
    });
    expect(decodeLiquidUri(`liquidtestnet:${LIQUID_ADDR}`)?.scheme).toBe("liquidtestnet");
  });

  it("accepts `asset` as an alias for `assetid`", () => {
    const p = decodeLiquidUri(`liquidnetwork:${LIQUID_ADDR}?asset=${LIQUID_USDT}`);
    expect(p?.assetid).toBe(LIQUID_USDT);
  });

  it("lowercases an asset id and refuses one that is not 32 bytes of hex", () => {
    const upper = LIQUID_USDT.toUpperCase();
    expect(decodeLiquidUri(`liquidnetwork:${LIQUID_ADDR}?assetid=${upper}`)?.assetid).toBe(
      LIQUID_USDT,
    );
    expect(() => decodeLiquidUri(`liquidnetwork:${LIQUID_ADDR}?assetid=usdt`)).toThrow(/assetid/);
    expect(() => decodeLiquidUri(`liquidnetwork:${LIQUID_ADDR}?assetid=${LIQUID_USDT}00`)).toThrow(
      /assetid/,
    );
  });

  it("refuses a non-positive or malformed amount instead of guessing one", () => {
    // The URI asked for a specific sum; "2junk" read as 2 (parseFloat) is not it.
    for (const amount of ["0", "abc", "2junk", "1e3", "Infinity", "-1", ".5", "1.", "0x10"]) {
      expect(
        () => decodeLiquidUri(`liquidnetwork:${LIQUID_ADDR}?amount=${amount}`),
        amount,
      ).toThrow(/amount/);
    }
  });

  it("keeps the amount's exact text and caps it at eight decimals", () => {
    const p = decodeLiquidUri(`liquidnetwork:${LIQUID_ADDR}?amount=0.00000001`);
    expect(p?.amount).toBe(1e-8);
    expect(p?.amountText).toBe("0.00000001");
    expect(() => decodeLiquidUri(`liquidnetwork:${LIQUID_ADDR}?amount=0.000000001`)).toThrow(
      /amount/,
    );
  });

  it("returns null for a non-Liquid URI", () => {
    expect(decodeLiquidUri(`bitcoin:${LIQUID_ADDR}`)).toBeNull();
  });

  it("refuses an unsupported required (req-) parameter", () => {
    expect(() => decodeLiquidUri(`liquidnetwork:${LIQUID_ADDR}?req-foo=1`)).toThrow(/req-foo/);
  });
});

describe("bip21", () => {
  it("encodes and decodes unified Arkade, Lightning, and on-chain paths", () => {
    const uri = encodeBip21({
      address: "bc1qexampleaddress",
      ark: "ark1exampleaddress",
      lightning: "lnbc1exampleinvoice",
      amount: 0.001,
    });

    expect(uri).toBe(
      "bitcoin:bc1qexampleaddress?ark=ark1exampleaddress&amount=0.001&lightning=lnbc1exampleinvoice",
    );

    expect(decodeBip21(uri)).toEqual({
      address: "bc1qexampleaddress",
      ark: "ark1exampleaddress",
      lightning: "lnbc1exampleinvoice",
      amount: 0.001,
    });
  });

  it("prefers Arkade, then Lightning, then on-chain when resolving destinations", () => {
    const params = {
      address: "bc1qexampleaddress",
      ark: "ark1exampleaddress",
      lightning: "lnbc1exampleinvoice",
    };

    expect(
      resolvePreferredBip21Destination(params, {
        isArkadeConnected: true,
      }),
    ).toBe("ark1exampleaddress");

    expect(
      resolvePreferredBip21Destination(params, {
        isArkadeConnected: false,
      }),
    ).toBe("lnbc1exampleinvoice");

    expect(
      resolvePreferredBip21Destination(
        {
          address: "bc1qonlyaddress",
        },
        {
          isArkadeConnected: false,
        },
      ),
    ).toBe("bc1qonlyaddress");
  });

  describe("per-account receive URI builders", () => {
    it("RGB: bitcoin:<onchain>?lightning=&amount=", () => {
      expect(
        buildRgbReceiveUri({
          onchain: "bc1qrgbonchain",
          lightning: "lnbc1rgb",
          amountSats: 3000,
        }),
      ).toBe("bitcoin:bc1qrgbonchain?amount=0.00003&lightning=lnbc1rgb");
    });

    it("RGB: omits amount when zero or missing", () => {
      expect(buildRgbReceiveUri({ onchain: "bc1qrgb", lightning: "lnbc1rgb", amountSats: 0 })).toBe(
        "bitcoin:bc1qrgb?lightning=lnbc1rgb",
      );
    });

    it("Arkade: bitcoin:<boarding>?ark=&lightning=&amount=", () => {
      expect(
        buildArkadeReceiveUri({
          boarding: "tb1pboarding",
          ark: "tark1qvtxo",
          lightning: "lntbs1arkade",
          amountSats: 3000,
        }),
      ).toBe("bitcoin:tb1pboarding?ark=tark1qvtxo&amount=0.00003&lightning=lntbs1arkade");
    });

    it("Arkade: still works with only an ark address", () => {
      expect(
        buildArkadeReceiveUri({
          ark: "tark1qvtxo",
          amountSats: 50_000,
        }),
      ).toBe("bitcoin:?ark=tark1qvtxo&amount=0.0005");
    });

    it("Spark: lightning:<invoice>?spark=&amount=", () => {
      expect(
        buildSparkReceiveUri({
          lightning: "lnbc1spark",
          spark: "sp1invoice",
          amountSats: 3000,
        }),
      ).toBe("lightning:lnbc1spark?spark=sp1invoice&amount=0.00003");
    });

    it("Spark: falls back to raw Spark invoice when lightning missing", () => {
      expect(buildSparkReceiveUri({ spark: "sp1invoice", amountSats: 3000 })).toBe("sp1invoice");
    });

    it("Spark: returns empty string when nothing available", () => {
      expect(buildSparkReceiveUri({ amountSats: 3000 })).toBe("");
    });
  });

  it("adds a Lightning fallback to Arkade BIP21 receive plans when available", () => {
    const rgbPreferredPlan = buildBtcReceiveGenerationPlan({
      network: "arkade",
      walletChoice: "RGB",
      arkSubMode: "ark",
      amountSats: 50_000,
      accounts: routeAccounts({
        RGB: true,
        SPARK: true,
        ARKADE: true,
      }),
    });

    const sparkPreferredPlan = buildBtcReceiveGenerationPlan({
      network: "arkade",
      walletChoice: "SPARK",
      arkSubMode: "ark",
      amountSats: 0,
      accounts: routeAccounts({
        RGB: false,
        SPARK: true,
        ARKADE: true,
      }),
    });

    expect(rgbPreferredPlan).toMatchObject({
      kind: "address",
      protocol: "ARKADE",
      bip21LightningProtocol: "RGB",
      bip21AmountSats: 50_000,
    });

    expect(sparkPreferredPlan).toMatchObject({
      kind: "address",
      protocol: "ARKADE",
      bip21LightningProtocol: "SPARK",
    });
  });
});

describe("bip21 amount parsing", () => {
  it("accepts only a plain positive decimal", () => {
    expect(decodeBip21("bitcoin:bc1qexample?amount=0.001")?.amount).toBe(0.001);
    for (const amount of ["2junk", "1e3", "Infinity", "NaN", "-1", "0"]) {
      expect(decodeBip21(`bitcoin:bc1qexample?amount=${amount}`)?.amount, amount).toBeUndefined();
    }
  });

  it("parseUriAmount keeps the written text next to the value", () => {
    expect(parseUriAmount("2.50")).toEqual({ value: 2.5, text: "2.50" });
    expect(parseUriAmount(" 7 ")).toEqual({ value: 7, text: "7" });
    expect(parseUriAmount("1.123456789")).toBeUndefined();
    expect(parseUriAmount("1.12", 1)).toBeUndefined();
  });
});
