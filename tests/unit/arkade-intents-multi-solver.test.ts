import { afterEach, describe, expect, it, vi } from "vitest";
import type { RfqQuote, RfqTransport } from "@arkade-os/swap/protocol";

import {
  MultiSolverTransport,
  pickBestQuote,
  type SolverEntry,
} from "@/background/arkade-intents-solvers";
import { mergeSolverCards, resolveSolvers } from "@/background/arkade-intents";
import { ARKADE_INTENTS_SOLVERS, type ArkadeIntentsSolverSpec } from "@/lib/config";

const PAYLOAD = { rfq_id: "rfq-1", pair: "BTC/lightning:BTC", amount_side: "to" };

const quote = (from: number, to = 10_000, overrides: Partial<RfqQuote> = {}): RfqQuote =>
  ({
    v: 1,
    type: "rfq_quote",
    rfq_id: "rfq-1",
    pair: "BTC/lightning:BTC",
    from_amount: from,
    to_amount: to,
    solver_pubkey: "a".repeat(64),
    valid_until: 2_000_000_000,
    profile: {},
    ...overrides,
  }) as RfqQuote;

const spec = (id: string): ArkadeIntentsSolverSpec => ({
  id,
  name: id.toUpperCase(),
  thirdParty: id !== "ours",
  transport: { kind: "http", url: `https://${id}.example` },
});

function entry(id: string, requestQuote: RfqTransport["requestQuote"]): SolverEntry {
  return {
    spec: spec(id),
    transport: { requestQuote, status: vi.fn(async () => null), close: vi.fn(async () => {}) },
  };
}

afterEach(() => vi.useRealTimers());

describe("pickBestQuote", () => {
  it("asks the least when the received side is fixed, delivers the most when the paid side is", () => {
    const a = { quote: quote(10_100, 10_000) };
    const b = { quote: quote(10_050, 9_990) };
    expect(pickBestQuote([a, b], "to")).toBe(b);
    expect(pickBestQuote([a, b], "from")).toBe(a);
  });

  it("keeps the earlier solver on a tie", () => {
    const a = { quote: quote(10_050) };
    const b = { quote: quote(10_050) };
    expect(pickBestQuote([a, b], "to")).toBe(a);
  });
});

describe("MultiSolverTransport", () => {
  it("returns the cheapest quote and remembers who gave it", async () => {
    const transport = new MultiSolverTransport([
      entry("ours", async () => quote(10_100)),
      entry("theirs", async () => quote(10_040)),
    ]);
    const best = await transport.requestQuote(PAYLOAD);
    expect(best.from_amount).toBe(10_040);
    expect(transport.servedBy("rfq-1")?.id).toBe("theirs");
  });

  it("does not wait past the grace window for a slow solver", async () => {
    vi.useFakeTimers();
    const transport = new MultiSolverTransport(
      [entry("ours", async () => quote(10_100)), entry("slow", () => new Promise(() => {}))],
      1_000,
    );
    const pending = transport.requestQuote(PAYLOAD);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(pending).resolves.toMatchObject({ from_amount: 10_100 });
  });

  it("ignores a reply to a different request", async () => {
    const transport = new MultiSolverTransport([
      entry("ours", async () => quote(10_100)),
      entry("liar", async () => quote(9_000, 10_000, { rfq_id: "other" })),
    ]);
    expect((await transport.requestQuote(PAYLOAD)).from_amount).toBe(10_100);
  });

  it("surfaces the first solver's refusal when nobody quotes", async () => {
    const transport = new MultiSolverTransport([
      entry("ours", async () => {
        throw new Error("solver refused: pricing_unavailable");
      }),
      entry("theirs", async () => {
        throw new Error("timeout");
      }),
    ]);
    await expect(transport.requestQuote(PAYLOAD)).rejects.toThrow(/pricing_unavailable/);
  });

  it("retries without the winner when its quote fails the venue's checks", async () => {
    const transport = new MultiSolverTransport([
      entry("ours", async () => quote(10_100)),
      entry("bad", async () => quote(10_000)),
    ]);
    const seen: string[] = [];
    const result = await transport.withFallback(async () => {
      await transport.requestQuote(PAYLOAD);
      const who = transport.servedBy("rfq-1")!.id;
      seen.push(who);
      if (who === "bad") throw new Error("quote is missing refund_locktime");
      return who;
    });
    expect(seen).toEqual(["bad", "ours"]);
    expect(result).toBe("ours");

    // The exclusion was for that prepare only.
    await transport.requestQuote(PAYLOAD);
    expect(transport.servedBy("rfq-1")?.id).toBe("bad");
  });

  it("does not retry an error raised before any solver quoted", async () => {
    const transport = new MultiSolverTransport([
      entry("ours", async () => quote(10_100)),
      entry("theirs", async () => quote(10_050)),
    ]);
    const run = vi.fn(async () => {
      throw new Error("Ark server unreachable");
    });
    await expect(transport.withFallback(run)).rejects.toThrow(/unreachable/);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("resolveSolvers", () => {
  const base = { enabled: true, relays: ["wss://relay.example"], solverPubkey: "b".repeat(64) };

  it("asks every solver configured for the network", () => {
    expect(resolveSolvers({ network: "signet" }, base).map((s) => s.id)).toEqual(
      ARKADE_INTENTS_SOLVERS.signet.map((s) => s.id),
    );
    expect(resolveSolvers({ network: "mainnet" }, base).map((s) => s.id)).toEqual(
      ARKADE_INTENTS_SOLVERS.mainnet.map((s) => s.id),
    );
  });

  it("applies the stored relay and key to the Nostr solver", () => {
    const [arkLabs] = resolveSolvers({ network: "mainnet" }, base);
    expect(arkLabs.transport).toEqual({
      kind: "nostr",
      relays: ["wss://relay.example"],
      solverPubkey: "b".repeat(64),
    });
  });

  it("pins one solver, or none, when a provider is chosen", () => {
    expect(resolveSolvers({ network: "signet" }, { ...base, provider: "none" })).toEqual([]);
    expect(
      resolveSolvers({ network: "signet" }, { ...base, provider: "arkade-labs" }).map((s) => s.id),
    ).toEqual(["arkade-labs"]);
    // No mainnet corridor of ours: asking for it there borrows nobody else's.
    expect(resolveSolvers({ network: "mainnet" }, { ...base, provider: "kaleidoswap" })).toEqual(
      [],
    );
  });
});

describe("mergeSolverCards", () => {
  const live = (feeBps: number, min: number, max: number) =>
    ({
      status: "live",
      solverUrl: `https://${feeBps}.example`,
      feeBps,
      send: { minSats: min, maxSats: max },
    }) as const;

  it("offers the cheapest fee and the widest bounds of the live cards", () => {
    expect(mergeSolverCards([live(50, 1_000, 100_000), live(30, 5_000, 500_000)], false)).toEqual({
      status: "live",
      solverUrl: "https://50.example",
      feeBps: 30,
      send: { minSats: 1_000, maxSats: 500_000 },
    });
  });

  it("is unknown rather than paused when a Nostr solver may still quote", () => {
    const paused = { status: "paused", solverUrl: "https://x.example" } as const;
    expect(mergeSolverCards([paused], true)).toEqual({ status: "unknown" });
    expect(mergeSolverCards([paused], false)).toEqual(paused);
  });
});
