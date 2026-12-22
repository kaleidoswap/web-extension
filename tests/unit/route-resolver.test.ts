import { describe, expect, it } from "vitest";

import { METHOD_META } from "@/lib/wallet/routing";
import {
  getLightningCapacityError,
  resolveActiveSendRoute,
  groupReceiveRoutesByAccount,
  groupReceiveRoutesByMethod,
  resolveReceiveAccounts,
  resolveReceiveMethodOptions,
  resolveReceiveRoutes,
  receiveMethodRowLabel,
  resolveSendRoutes,
  resolveBtcReceiveProtocol,
} from "@/lib/transfers/route-resolver";
import { routeAccounts } from "../helpers/route-accounts";

describe("route-resolver", () => {
  it("prefers Spark for BTC lightning when multiple wallets are connected", () => {
    const route = resolveActiveSendRoute({
      destinationType: "lightning",
      selectedAssetId: "BTC",
      preferredAccount: null,
      accounts: routeAccounts({
        RGB: true,
        SPARK: true,
        ARKADE: true,
      }),
    });

    expect(route?.account).toBe("SPARK");
    expect(route?.method).toBe("lightning");
  });

  it("exposes Arkade as a BTC lightning route when it is connected", () => {
    const resolved = resolveSendRoutes({
      destinationType: "lightning",
      selectedAssetId: "BTC",
      accounts: routeAccounts({
        RGB: true,
        SPARK: true,
        ARKADE: true,
      }),
    });

    expect(resolved.routes.map((route) => route.account)).toEqual(["SPARK", "RGB", "ARKADE"]);
    expect(resolved.routes.map((route) => route.method)).toEqual([
      "lightning",
      "lightning",
      "submarine_swap",
    ]);
    expect(resolved.recommended?.account).toBe("SPARK");
  });

  it("reports lightning capacity errors only for the RLN route", () => {
    const rgbError = getLightningCapacityError({
      route: { account: "RGB" },
      invoiceAmountMsat: 250_000,
      maxRgbLightningCapacityMsat: 100_000,
    });
    const sparkError = getLightningCapacityError({
      route: { account: "SPARK" },
      invoiceAmountMsat: 250_000,
      maxRgbLightningCapacityMsat: 100_000,
    });

    expect(rgbError).toContain("exceeds outbound capacity");
    expect(sparkError).toBeNull();
  });

  it("resolves receive accounts by asset family", () => {
    expect(
      resolveReceiveAccounts({
        assetFamily: "BTC",
        accounts: routeAccounts({ RGB: true, SPARK: true, ARKADE: true }),
      }),
    ).toEqual(["RGB", "SPARK", "ARKADE"]);

    expect(
      resolveReceiveAccounts({
        assetFamily: "SPARK",
        accounts: routeAccounts({ RGB: true, SPARK: true, ARKADE: true }),
      }),
    ).toEqual(["SPARK"]);

    expect(
      resolveReceiveAccounts({
        assetFamily: "ARKADE",
        accounts: routeAccounts({ RGB: true, SPARK: true, ARKADE: false }),
      }),
    ).toEqual([]);
  });

  it("resolves receive method options for Spark and Arkade BTC paths", () => {
    // Spark serves an on-chain deposit address too — `executeAccountReceive`
    // has always fetched it, it just wasn't offered as a choice.
    expect(
      resolveReceiveMethodOptions({
        account: "SPARK",
        assetFamily: "BTC",
        accounts: routeAccounts({ RGB: true, SPARK: true, ARKADE: false }),
        isLightningAvailable: true,
        sparkLightningEnabled: true,
      }),
    ).toEqual([
      { method: "spark", enabled: true },
      { method: "lightning", enabled: true },
      // Spark's on-chain onboarding address is fetched by executeAccountReceive
      // and was previously undeclared, so the picker never offered it.
      { method: "bitcoin_l1", enabled: true },
    ]);

    // Arkade's Lightning leg is an Intents swap: the rail asks for its own
    // amount, so it is offered before one is typed and only "unavailable"
    // (Intents off, no solver) disables it.
    const arkade = (arkadeIntentsReceive?: "available" | "unavailable") =>
      resolveReceiveMethodOptions({
        account: "ARKADE",
        assetFamily: "BTC",
        accounts: routeAccounts({ RGB: true, SPARK: false, ARKADE: true }),
        isLightningAvailable: true,
        arkadeIntentsReceive,
      });
    expect(arkade()).toEqual([
      { method: "arkade", enabled: true },
      { method: "boarding", enabled: true },
      { method: "lightning", enabled: true },
    ]);
    expect(arkade("unavailable")).toContainEqual({
      method: "lightning",
      enabled: false,
      disabledReason: "Intents unavailable",
    });
  });

  describe("receive routes", () => {
    const accounts = {
      RGB: true,
      RGB_L1: false,
      SPARK: true,
      ARKADE: true,
      BARK: false,
      LIQUID: true,
    };

    const btcRoutes = (overrides = {}) =>
      resolveReceiveRoutes({
        assetFamily: "BTC",
        accounts,
        isLightningAvailable: true,
        ...overrides,
      });

    it("reaches the rails the screen used to hide", () => {
      const pairs = btcRoutes().map((route) => `${route.account}:${route.method}`);

      expect(pairs).toContain("SPARK:lightning");
      expect(pairs).toContain("SPARK:bitcoin_l1");
      expect(pairs).toContain("ARKADE:lightning");
      expect(pairs).toContain("LIQUID:liquid");
    });

    it("states where the funds land, per rail rather than per account", () => {
      const routes = btcRoutes();
      const destination = (account: string, method: string) =>
        routes.find((route) => route.account === account && route.method === method)?.destination;

      // The same account gives different answers per rail — that distinction is
      // the point: Spark's on-chain address does not leave the money on L1.
      expect(destination("SPARK", "bitcoin_l1")).toMatch(/does not stay on L1/);
      expect(destination("SPARK", "spark")).toMatch(/Spark balance/);
      expect(destination("RGB", "bitcoin_l1")).toMatch(/Stays on Bitcoin L1/);
      expect(destination("ARKADE", "boarding")).toMatch(/VTXO/);
      expect(destination("LIQUID", "liquid")).toMatch(/L-BTC/);
    });

    it("discloses the third party in Arkade Lightning only when there is one", () => {
      const arkadeLightning = (args: Parameters<typeof btcRoutes>[0]) =>
        btcRoutes(args).find((r) => r.account === "ARKADE" && r.method === "lightning");

      // Ark Labs' solver holds the funds mid-swap, so the rail has to say so.
      expect(arkadeLightning({ arkadeIntentsSolver: "arkade-labs" })?.thirdParty).toBe("Ark Labs");

      // Our own corridor is not a third party, and an unknown solver is not
      // grounds to invent one — the old map named a fixed provider for every
      // case, long after the wallet stopped using it.
      expect(arkadeLightning({ arkadeIntentsSolver: "kaleidoswap" })?.thirdParty).toBeUndefined();
      expect(arkadeLightning({})?.thirdParty).toBeUndefined();
    });

    it("says the solver is unknown when it could not be read, instead of naming nobody", () => {
      const route = btcRoutes({
        arkadeIntentsSolver: "unknown",
      }).find((r) => r.account === "ARKADE" && r.method === "lightning");
      expect(route?.thirdParty).toBeUndefined();
      expect(route?.thirdPartyUnknown).toBe(true);

      const known = btcRoutes({
        arkadeIntentsSolver: "arkade-labs",
      }).find((r) => r.account === "ARKADE" && r.method === "lightning");
      expect(known?.thirdPartyUnknown).toBeUndefined();

      // Only the corridor rail depends on the solver.
      const others = btcRoutes({ arkadeIntentsSolver: "unknown" })
        .filter((r) => !(r.account === "ARKADE" && r.method === "lightning"))
        .filter((r) => r.thirdPartyUnknown);
      expect(others).toEqual([]);
    });

    it("shows unavailable rails disabled with a reason instead of dropping them", () => {
      const noChannels = resolveReceiveRoutes({
        assetFamily: "BTC",
        accounts,
        isLightningAvailable: false,
      });
      const rgbLightning = noChannels.find(
        (route) => route.account === "RGB" && route.method === "lightning",
      );

      expect(rgbLightning).toBeDefined();
      expect(rgbLightning?.enabled).toBe(false);
      expect(rgbLightning?.disabledReason).toBe("needs channels");
    });

    it("asks for a Bitcoin address once, not once per destination", () => {
      // Boarding IS a Bitcoin address — the sender pastes it anywhere and pays
      // on-chain. That it lands in Arkade rather than staying on L1 is a fact
      // about the destination, so listing "Bitcoin address" and "Boarding" as
      // rival rails made the sender learn our internals before paying.
      const groups = groupReceiveRoutesByMethod(
        resolveReceiveRoutes({ assetFamily: "BTC", accounts, isLightningAvailable: true }),
      );

      expect(groups.filter((group) => group.method === "boarding")).toHaveLength(0);
      const btc = groups.find((group) => group.method === "bitcoin_l1");
      expect(btc?.label).toBe("Bitcoin address");
      expect(btc?.routes.map((route) => `${route.account}:${route.method}`)).toEqual(
        expect.arrayContaining(["RGB:bitcoin_l1", "SPARK:bitcoin_l1", "ARKADE:boarding"]),
      );

      // Under one group the account name says nothing useful; what separates
      // the rows is what each does with the coins.
      expect(btc?.routes.map((route) => receiveMethodRowLabel(route))).toEqual(
        expect.arrayContaining(["BTC on-chain on RGB", "Spark onboard", "Arkade onboard"]),
      );
    });

    it("still names Lightning when no account can serve it at all", () => {
      // Every account answering Lightning is filtered out when it is offline,
      // so a wallet with no Lightning node showed no Lightning entry — the rail
      // a sender is most likely to ask for, absent with no explanation. It has
      // to report itself instead.
      const nothingConnected = resolveReceiveRoutes({
        assetFamily: "BTC",
        accounts: {
          RGB: false,
          RGB_L1: false,
          SPARK: false,
          ARKADE: false,
          BARK: false,
          LIQUID: false,
        },
        isLightningAvailable: false,
      });
      const lightning = nothingConnected.filter((route) => route.method === "lightning");

      expect(lightning).toHaveLength(1);
      expect(lightning[0].enabled).toBe(false);
      expect(lightning[0].disabledReason).toBe("no Lightning node");
      // And it must not displace a real route when one exists.
      const withRgb = resolveReceiveRoutes({
        assetFamily: "BTC",
        accounts: { ...accounts, SPARK: false, ARKADE: false },
        isLightningAvailable: true,
      }).filter((route) => route.method === "lightning");
      expect(withRgb).toHaveLength(1);
      expect(withRgb[0].enabled).toBe(true);
    });

    it("recommends the account native rail, not the display-ordered first one", () => {
      const routes = btcRoutes();
      const recommended = (account: string) =>
        routes.find((route) => route.account === account && route.recommended)?.method;

      // Lightning sorts first for display, but Spark's own first choice is its
      // native transfer — that is what the screen falls back to.
      expect(routes.filter((r) => r.account === "SPARK")[0].method).toBe("lightning");
      expect(recommended("SPARK")).toBe("spark");
      expect(recommended("ARKADE")).toBe("arkade");
      expect(recommended("RGB")).toBe("bitcoin_l1");
    });

    it("groups the same routes along either axis", () => {
      const routes = btcRoutes();
      const byMethod = groupReceiveRoutesByMethod(routes);
      const byAccount = groupReceiveRoutesByAccount(routes);

      expect(byMethod.flatMap((group) => group.routes)).toHaveLength(routes.length);
      expect(byAccount.flatMap((group) => group.routes)).toHaveLength(routes.length);

      // "By method" leads with Lightning — a sender says how they'll pay.
      expect(byMethod[0].method).toBe("lightning");
      expect(byMethod[0].routes.map((route) => route.account)).toEqual(["RGB", "SPARK", "ARKADE"]);
      expect(byAccount.map((group) => group.account)).toEqual(["RGB", "SPARK", "ARKADE", "LIQUID"]);
    });

    it("keeps a method group enabled when at least one account can serve it", () => {
      const groups = groupReceiveRoutesByMethod(btcRoutes({ arkadeIntentsReceive: "unavailable" }));
      const lightning = groups.find((group) => group.method === "lightning");

      // Arkade's leg has no solver here, but RGB and Spark still serve it.
      expect(lightning?.enabled).toBe(true);
      expect(lightning?.routes.some((route) => !route.enabled)).toBe(true);
    });

    it("offers RGB-L1 as the RGB destination on a node-less wallet", () => {
      const routes = resolveReceiveRoutes({
        assetFamily: "RGB",
        accounts: routeAccounts({
          RGB: false,
          RGB_L1: true,
          SPARK: false,
          ARKADE: false,
          BARK: false,
          LIQUID: false,
        }),
        isLightningAvailable: false,
      });

      expect(routes.map((route) => `${route.account}:${route.method}`)).toEqual(["RGB_L1:rgb_l1"]);
    });
  });

  it("returns empty routes for unknown destination type", () => {
    const result = resolveSendRoutes({
      destinationType: "unknown",
      selectedAssetId: "BTC",
      accounts: routeAccounts({ RGB: true, SPARK: true, ARKADE: true }),
    });
    expect(result.routes).toEqual([]);
    expect(result.recommended).toBeUndefined();
  });

  it("returns empty routes for invalid destination type", () => {
    const result = resolveSendRoutes({
      destinationType: "invalid",
      selectedAssetId: "BTC",
      accounts: routeAccounts({ RGB: true, SPARK: true, ARKADE: true }),
    });
    expect(result.routes).toEqual([]);
    expect(result.recommended).toBeUndefined();
  });

  it("routes non-BTC Lightning assets exclusively through RGB-LN", () => {
    const result = resolveSendRoutes({
      destinationType: "lightning",
      selectedAssetId: "USDT-RGB-ASSET-ID",
      accounts: routeAccounts({ RGB: true, RGB_L1: true, SPARK: true, ARKADE: true }),
    });
    expect(result.routes).toHaveLength(1);
    expect(result.routes[0].account).toBe("RGB");
    expect(result.recommended?.account).toBe("RGB");
  });

  it("routes RGB invoices through RGB-L1 when that is the connected RGB account", () => {
    const result = resolveSendRoutes({
      destinationType: "rgb",
      selectedAssetId: "USDT-RGB-ASSET-ID",
      accounts: routeAccounts({ RGB: false, RGB_L1: true, SPARK: true, ARKADE: true }),
    });
    expect(result.routes).toHaveLength(1);
    expect(result.routes[0].account).toBe("RGB_L1");
    expect(result.routes[0].method).toBe("rgb_l1");
    expect(METHOD_META[result.routes[0].method].label).toBe("RGB invoice");
    expect(result.recommended?.account).toBe("RGB_L1");
  });

  it("returns no routes for non-BTC assets when both RGB accounts are offline", () => {
    const result = resolveSendRoutes({
      destinationType: "lightning",
      selectedAssetId: "USDT-RGB-ASSET-ID",
      accounts: routeAccounts({ RGB: false, RGB_L1: false, SPARK: true, ARKADE: true }),
    });
    expect(result.routes).toEqual([]);
  });

  it("falls back correctly when preferred protocols are offline", () => {
    const result = resolveSendRoutes({
      destinationType: "lightning",
      selectedAssetId: "BTC",
      accounts: routeAccounts({ RGB: false, SPARK: false, ARKADE: true }),
    });
    expect(result.routes).toHaveLength(1);
    expect(result.routes[0].account).toBe("ARKADE");
    expect(result.recommended?.account).toBe("ARKADE");
  });

  it("routes BTC to arkade destination exclusively through ARKADE", () => {
    const result = resolveSendRoutes({
      destinationType: "arkade",
      selectedAssetId: "BTC",
      accounts: routeAccounts({ RGB: true, SPARK: true, ARKADE: true }),
    });
    expect(result.routes).toHaveLength(1);
    expect(result.routes[0].account).toBe("ARKADE");
  });

  it("routes BTC to spark destination exclusively through SPARK", () => {
    const result = resolveSendRoutes({
      destinationType: "spark",
      selectedAssetId: "BTC",
      accounts: routeAccounts({ RGB: true, SPARK: true, ARKADE: true }),
    });
    expect(result.routes).toHaveLength(1);
    expect(result.routes[0].account).toBe("SPARK");
  });

  it("routes a Liquid asset send to the LIQUID account only", () => {
    const result = resolveSendRoutes({
      destinationType: "liquid",
      // Any non-BTC asset id (L-BTC policy asset or a Liquid asset like USDt).
      selectedAssetId: "ce091c998b83c78bb71a632313ba3760f1763d9cfcffae02258ffa9865a37bd2",
      accounts: routeAccounts({
        RGB: true,
        RGB_L1: false,
        SPARK: true,
        ARKADE: false,
        BARK: false,
        LIQUID: true,
      }),
    });
    expect(result.routes).toHaveLength(1);
    expect(result.routes[0].account).toBe("LIQUID");
    expect(result.routes[0].method).toBe("liquid");
  });

  it("offers no Liquid route when the Liquid account is disconnected", () => {
    const result = resolveSendRoutes({
      destinationType: "liquid",
      selectedAssetId: "ce091c998b83c78bb71a632313ba3760f1763d9cfcffae02258ffa9865a37bd2",
      accounts: routeAccounts({
        RGB: true,
        RGB_L1: false,
        SPARK: true,
        ARKADE: false,
        BARK: false,
        LIQUID: false,
      }),
    });
    expect(result.routes).toHaveLength(0);
  });

  it("resolves the BTC receive protocol from the selected route context", () => {
    expect(
      resolveBtcReceiveProtocol({
        network: "lightning",
        walletChoice: "SPARK",
        accounts: routeAccounts({ RGB: true, SPARK: true, ARKADE: true }),
      }),
    ).toBe("SPARK");

    expect(
      resolveBtcReceiveProtocol({
        network: "onchain",
        walletChoice: "RGB",
        accounts: routeAccounts({ RGB: true, SPARK: false, ARKADE: true }),
      }),
    ).toBe("RGB");

    expect(
      resolveBtcReceiveProtocol({
        network: "arkade",
        walletChoice: "RGB",
        accounts: routeAccounts({ RGB: false, SPARK: false, ARKADE: true }),
      }),
    ).toBe("ARKADE");
  });
});
