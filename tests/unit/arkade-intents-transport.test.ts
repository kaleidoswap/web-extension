import { describe, expect, it } from "vitest";

/**
 * Which solver the Intents venue talks to, and over what transport.
 *
 * The RFQ wire is identical on both, so this is a routing decision — but a
 * consequential one: mainnet has no ARKD corridor yet, so it must keep going
 * to the pinned Ark Labs developer preview over Nostr, while signet should
 * reach the solver we actually operate.
 */

import { resolveSolverEndpoint, resolveSolvers, sanitizeConfig } from "@/background/arkade-intents";
import {
  KALEIDOSWAP_SOLVER_PUBKEYS,
  KALEIDOSWAP_SOLVER_RELAYS,
  KALEIDOSWAP_SOLVER_URLS,
} from "@/lib/config";

const base = {
  enabled: true,
  relays: ["wss://nostr.arkade.sh"],
  solverPubkey: "a".repeat(64),
};

const SIGNET = "https://mutinynet.arkade.sh";
const MAINNET = "https://arkade.computer";

describe("solver endpoint resolution", () => {
  it("defaults signet to our own solver over our relay, card over HTTP", () => {
    for (const ark of [SIGNET, "https://signet.mutinynet.arkade.sh"]) {
      const [solver, ...rest] = resolveSolvers(ark, base);
      expect(rest).toEqual([]);
      expect(solver.id).toBe("kaleidoswap");
      // Our own relay and key, never the Ark Labs ones from the config.
      expect(solver.transport).toEqual({
        kind: "nostr",
        relays: KALEIDOSWAP_SOLVER_RELAYS,
        solverPubkey: KALEIDOSWAP_SOLVER_PUBKEYS.signet,
      });
      expect(solver.cardUrl).toBe(KALEIDOSWAP_SOLVER_URLS.signet);
    }
  });

  it("defaults mainnet to Ark Labs' solver", () => {
    // The only corridor serving mainnet, so the default has to point at it —
    // `none` would ship the switch on with nowhere to route.
    expect(resolveSolverEndpoint(MAINNET, base)).toEqual({ kind: "nostr" });
  });

  it("is on unless explicitly turned off", () => {
    // The corridor is Arkade's only Lightning route, so shipping it off would
    // leave the wallet with none. Only an explicit false opts out.
    expect(sanitizeConfig({}).enabled).toBe(true);
    expect(sanitizeConfig({ enabled: false }).enabled).toBe(false);
    expect(sanitizeConfig({ enabled: true }).enabled).toBe(true);
  });

  it("honours an explicit provider on either network", () => {
    expect(resolveSolverEndpoint(SIGNET, { ...base, provider: "arkade-labs" })).toEqual({
      kind: "nostr",
    });
    expect(resolveSolverEndpoint(MAINNET, { ...base, provider: "none" })).toEqual({ kind: "none" });
    expect(resolveSolverEndpoint(SIGNET, { ...base, provider: "none" })).toEqual({ kind: "none" });
  });

  it("answers `none` rather than borrowing a solver we do not run", () => {
    // Asking for us on mainnet, where we run no corridor. Silently falling
    // through to Ark Labs would change which counterparty holds the funds.
    expect(resolveSolverEndpoint(MAINNET, { ...base, provider: "kaleidoswap" })).toEqual({
      kind: "none",
    });
  });

  it("honours an explicit URL override on any network", () => {
    const override = {
      ...base,
      provider: "kaleidoswap" as const,
      solverUrl: "https://solver.example.com",
    };
    for (const ark of [MAINNET, SIGNET]) {
      expect(resolveSolverEndpoint(ark, override)).toEqual({
        kind: "http",
        url: "https://solver.example.com",
      });
    }
  });
});
