/**
 * The estimated time a maker swap shows: confirmations per on-chain leg times
 * the chain's block interval, before the swap and while it runs.
 */

import { describe, expect, it } from "vitest";

import type { MakerV2SwapSummary } from "@/lib/runtime/background-api-protocol";
import type { MakerRoute } from "@/components/swap/maker-routes";
import { routeEtaMinutes, swapEtaMinutesLeft } from "@/components/swap/swap-eta";

const BTC = { account: "RGB_L1", ticker: "BTC" } as const;
const USDT_RGB = { account: "RGB_L1", ticker: "USDT" } as const;
const LN = { account: "RGB_LN", ticker: "BTC" } as const;
const LBTC = { account: "LIQUID", ticker: "BTC" } as const;
const LUSDT = { account: "LIQUID", ticker: "USDT" } as const;
const ARKADE = { account: "ARKADE", ticker: "BTC" } as const;

const route = (from: MakerRoute["from"], to: MakerRoute["to"], kind: MakerRoute["kind"]) =>
  ({ from, to, kind }) as MakerRoute;

describe("routeEtaMinutes", () => {
  it.each([
    ["BTC → Lightning", route(BTC, LN, "submarine"), 20, 1],
    ["Lightning → BTC", route(LN, BTC, "reverse"), 40, 2],
    ["Lightning → USDT-RGB", route(LN, USDT_RGB, "reverse"), 40, 2],
    ["USDT-RGB → BTC (hop)", route(USDT_RGB, BTC, "submarine"), 60, 3],
    ["USDT-RGB → Arkade (hop)", route(USDT_RGB, ARKADE, "submarine"), 20, 1],
    ["Lightning → L-USDT", route(LN, LUSDT, "reverse"), 3, 3],
    ["L-BTC → Lightning", route(LBTC, LN, "submarine"), 2, 2],
    ["BTC → L-USDT (chain)", route(BTC, LUSDT, "chain"), 23, 4],
    ["L-USDT → BTC (chain)", route(LUSDT, BTC, "chain"), 42, 4],
  ])("%s: %i min on mainnet, %i on Mutinynet", (_, r, mainnet, mutinynet) => {
    expect(routeEtaMinutes(r, "mainnet")).toBe(mainnet);
    expect(routeEtaMinutes(r, "mutinynet")).toBe(mutinynet);
  });

  it("an Intents route has no on-chain wait", () => {
    expect(routeEtaMinutes(route(ARKADE, LN, "intents"), "mainnet")).toBe(1);
  });
});

const summary = (over: Partial<MakerV2SwapSummary & { destinationAccount: string }>) =>
  ({
    id: "s",
    pairId: "BTC/BTC",
    chain: "bitcoin",
    expectedAmount: 0,
    invoiceAmount: 0,
    funded: false,
    kind: "reverse",
    claimed: false,
    claimConfirmed: false,
    lockupLost: false,
    createdAt: 0,
    refundable: false,
    timedOut: false,
    refunded: false,
    network: "mainnet",
    ...over,
  }) as MakerV2SwapSummary;

describe("swapEtaMinutesLeft", () => {
  it("counts the confirmations still missing on the maker's lockup, then the claim", () => {
    const swap = summary({ lockupConfirmations: 1, lockupConfirmationsNeeded: 3 });
    expect(swapEtaMinutesLeft(swap, [])).toBe(30);
  });

  it("waits one block for a broadcast claim and nothing after it confirms", () => {
    expect(swapEtaMinutesLeft(summary({ claimed: true }), [])).toBe(10);
    expect(swapEtaMinutesLeft(summary({ claimed: true, claimConfirmed: true }), [])).toBeNull();
  });

  it("drops the deposit wait once a submarine's lockup is confirmed", () => {
    const swap = summary({ kind: "submarine", funded: true });
    expect(swapEtaMinutesLeft(swap, [{ id: "confirm", status: "active" }])).toBe(20);
    expect(swapEtaMinutesLeft(swap, [{ id: "confirm", status: "done" }])).toBeNull();
  });

  it("adds the maker's reverse for a submarine paying out to on-chain BTC", () => {
    const swap = summary({ kind: "submarine", destinationAccount: "RGB_L1", network: "signet" });
    expect(swapEtaMinutesLeft(swap, [])).toBe(3);
  });

  it("a chain swap waits on both chains", () => {
    const swap = summary({ kind: "chain", pairId: "BTC/L-USDT" });
    expect(swapEtaMinutesLeft(swap, [])).toBe(23);
    expect(
      swapEtaMinutesLeft(
        { ...swap, lockupTxid: "t", lockupConfirmations: 1, lockupConfirmationsNeeded: 2 },
        [],
      ),
    ).toBe(2);
  });
});
