import { describe, expect, it } from "vitest";

import { arkadeLightningRouteNote } from "@/lib/intents/arkade-send-route";
import {
  applyArkadeLightningNote,
  resolveSendRoutes,
  type RouteOption,
} from "@/lib/transfers/route-resolver";

const t = (key: string, options?: Record<string, unknown>) =>
  options ? `${key} ${JSON.stringify(options)}` : key;

const live = { status: "live" as const, feeBps: 50, minSats: 10_000, maxSats: 1_435_906 };

describe("arkadeLightningRouteNote", () => {
  it("shows fee and minimum when Arkade can pay", () => {
    expect(arkadeLightningRouteNote({ terms: live, amountSats: 20_000 }, t)).toEqual({
      kind: "terms",
      feeHint: 'arkadeLive.routeFeeHint {"fee":"0.50","min":"10,000"}',
    });
  });

  it("names the minimum and maximum when the amount is outside them", () => {
    expect(arkadeLightningRouteNote({ terms: live, amountSats: 3_000 }, t)).toEqual({
      kind: "blocked",
      reason: 'arkadeLive.belowMinimum {"min":"10,000"}',
    });
    expect(arkadeLightningRouteNote({ terms: live, amountSats: 2_000_000 }, t)).toEqual({
      kind: "blocked",
      reason: 'arkadeLive.aboveMaximum {"max":"1,435,906"}',
    });
  });

  it("says why when Intents is off, paused, one-way, or the invoice has no amount", () => {
    expect(arkadeLightningRouteNote({ terms: { status: "off" } }, t)).toEqual({
      kind: "blocked",
      reason: "arkadeLive.routeIntentsOff",
    });
    expect(arkadeLightningRouteNote({ terms: { status: "paused" } }, t)?.kind).toBe("blocked");
    expect(arkadeLightningRouteNote({ terms: { status: "no_send" } }, t)).toEqual({
      kind: "blocked",
      reason: "arkadeLive.directionUnavailable",
    });
    expect(arkadeLightningRouteNote({ terms: live, amountlessInvoice: true }, t)).toEqual({
      kind: "blocked",
      reason: "walletUx.arkadeLightningNeedsAmount",
    });
  });

  it("adds nothing while terms are unknown or unpriced", () => {
    expect(arkadeLightningRouteNote({ terms: undefined, amountSats: 3_000 }, t)).toBeNull();
    expect(arkadeLightningRouteNote({ terms: { status: "unpriced" } }, t)).toBeNull();
  });
});

describe("applyArkadeLightningNote", () => {
  const routes = (): RouteOption[] =>
    resolveSendRoutes({
      destinationType: "lightning",
      selectedAssetId: "BTC",
      accounts: {
        RGB: false,
        RGB_L1: false,
        SPARK: true,
        ARKADE: true,
        BARK: false,
        LIQUID: false,
      },
    }).routes;

  it("offers Arkade next to Spark without promoting it", () => {
    const out = applyArkadeLightningNote(routes(), { kind: "terms", feeHint: "fee 0.5%" });
    expect(out.map((r) => r.account)).toEqual(["SPARK", "ARKADE"]);
    expect(out.find((r) => r.recommended)?.account).toBe("SPARK");
    expect(out.find((r) => r.account === "ARKADE")).toMatchObject({
      feeHint: "fee 0.5%",
    });
  });

  it("keeps a blocked Arkade visible with its reason", () => {
    const out = applyArkadeLightningNote(routes(), { kind: "blocked", reason: "too small" });
    expect(out.find((r) => r.account === "ARKADE")).toMatchObject({
      disabled: true,
      disabledReason: "too small",
    });
    expect(out.find((r) => r.account === "SPARK")?.disabled).toBeUndefined();
  });
});
