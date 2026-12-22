import { describe, expect, it } from "vitest";

import { readValidBtcDepositRoute } from "@/lib/transfers/btc-deposit-route";

const all = { RGB: true, SPARK: true, ARKADE: true, LIQUID: true };

describe("remembered BTC receive route", () => {
  it("restores the last rail while its account is connected", () => {
    expect(readValidBtcDepositRoute({ network: "lightning", walletChoice: "SPARK" }, all)).toEqual({
      network: "lightning",
      walletChoice: "SPARK",
    });
    expect(
      readValidBtcDepositRoute(
        { network: "lightning", walletChoice: "SPARK" },
        { ...all, SPARK: false },
      ),
    ).toBeNull();
  });

  it("restores an Arkade boarding address, not only the Arkade invoice", () => {
    expect(
      readValidBtcDepositRoute(
        { network: "arkade", walletChoice: "ARKADE", variant: "boarding" },
        all,
      ),
    ).toMatchObject({ variant: "boarding" });
    expect(
      readValidBtcDepositRoute(
        { network: "spark", walletChoice: "SPARK", variant: "boarding" },
        all,
      ),
    ).not.toHaveProperty("variant");
  });

  it("restores L-BTC while Liquid is connected, whatever account the route names", () => {
    const liquid = { network: "onchain", walletChoice: "RGB", variant: "liquid" };
    expect(readValidBtcDepositRoute(liquid, { ...all, RGB: false })).toMatchObject({
      variant: "liquid",
    });
    expect(readValidBtcDepositRoute(liquid, { ...all, LIQUID: false })).toBeNull();
  });

  it("ignores an unknown or empty route", () => {
    expect(readValidBtcDepositRoute(null, all)).toBeNull();
    expect(readValidBtcDepositRoute({ network: "nope", walletChoice: "SPARK" }, all)).toBeNull();
  });

  it("restores the RGB rail for a wallet that only has RGB-L1", () => {
    const l1Only = { RGB: false, RGB_L1: true, SPARK: true, ARKADE: false, LIQUID: false };
    expect(readValidBtcDepositRoute({ network: "onchain", walletChoice: "RGB" }, l1Only)).toEqual({
      network: "onchain",
      walletChoice: "RGB",
    });
    expect(
      readValidBtcDepositRoute(
        { network: "onchain", walletChoice: "RGB" },
        { ...l1Only, RGB_L1: false },
      ),
    ).toBeNull();
  });
});
