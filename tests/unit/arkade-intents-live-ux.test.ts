import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearStorage } from "./setup";

/**
 * Cover the solver's paused state, indicative quotes, refund status in
 * Activity and the classification of quote errors.
 */

import { ARKADE_SERVER_URLS, KALEIDOSWAP_SOLVER_URLS } from "@/lib/config";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { getArkadeIntentsCard, parseSolverCard } from "@/background/arkade-intents";
import { indicativeCorridorQuote } from "@/lib/intents/indicative-quote";
import {
  deriveIntentsSwapScreen,
  intentsSwapNeedsLiveReconcile,
  intentsSwapsNeedingAttention,
} from "@/lib/intents/swap-detail-state";
import {
  classifyArkadeIntentsQuoteError,
  isSolverPausedError,
} from "@/hooks/use-arkade-intents-route";
import type { ArkadeIntentsSwapView } from "@/background/arkade-intents-swaps";

const SOLVER = KALEIDOSWAP_SOLVER_URLS.signet;

const card = {
  version: 1,
  name: "KaleidoSwap",
  markets: [
    {
      base_asset: { id: "arkade:mutinynet/slip44:1", name: "Bitcoin", ticker: "BTC", decimals: 8 },
      quote_asset: { id: "bolt11:mutinynet/slip44:1", name: "Bitcoin", ticker: "BTC", decimals: 8 },
      fee_bps: "50",
      min_quote_amount: "1000",
      max_quote_amount: "200000",
      min_base_amount: "2000",
      max_base_amount: "100000",
    },
  ],
};

describe("parseSolverCard", () => {
  it("reads limits and fee for the BTC/Lightning corridor", () => {
    expect(parseSolverCard(card, SOLVER)).toEqual({
      status: "live",
      solverUrl: SOLVER,
      feeBps: 50,
      send: { minSats: 1000, maxSats: 200000 },
      receive: { minSats: 2000, maxSats: 100000 },
    });
  });

  it("treats a card without the corridor as paused", () => {
    expect(parseSolverCard({ markets: [] }, SOLVER)).toEqual({
      status: "paused",
      solverUrl: SOLVER,
    });
    expect(
      parseSolverCard(
        {
          markets: [
            {
              base_asset: { id: "arkade:mutinynet/slip44:1" },
              quote_asset: { id: "bitcoin:mutinynet/slip44:1" },
            },
          ],
        },
        SOLVER,
      ).status,
    ).toBe("paused");
  });

  it("does not read the retired legacy market shape", () => {
    expect(
      parseSolverCard(
        {
          markets: [
            { pair: "BTC/lightning:BTC", quote_corridor: "lightning", max_quote_amount: "1" },
          ],
        },
        SOLVER,
      ).status,
    ).toBe("paused");
  });
});

describe("getArkadeIntentsCard", () => {
  beforeEach(async () => {
    clearStorage();
    await chrome.storage.local.set({
      [STORAGE_KEYS.ARKADE_SERVER_URL]: ARKADE_SERVER_URLS.signet,
      [STORAGE_KEYS.PROTOCOLS]: { arkade: { network: "signet" } },
      [STORAGE_KEYS.ARKADE_INTENTS_CONFIG]: {
        enabled: true,
        relays: ["wss://nostr.arkade.sh"],
        solverPubkey: "a".repeat(64),
      },
    });
  });
  afterEach(() => clearStorage());

  const respond = (status: number, body?: unknown) =>
    vi.fn(async () => new Response(body ? JSON.stringify(body) : null, { status }));

  it("a halted maker (404 card) reads as paused", async () => {
    const fetchImpl = respond(404);
    expect(await getArkadeIntentsCard(fetchImpl as unknown as typeof fetch)).toEqual({
      status: "paused",
      solverUrl: SOLVER,
    });
    expect(fetchImpl).toHaveBeenCalledWith(`${SOLVER}/v1/card`, expect.anything());
  });

  it("a live card is parsed", async () => {
    const result = await getArkadeIntentsCard(respond(200, card) as unknown as typeof fetch);
    expect(result.status).toBe("live");
  });

  it("a network error reads as unreachable, not a thrown raw error", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(await getArkadeIntentsCard(fetchImpl as unknown as typeof fetch)).toEqual({
      status: "unreachable",
      solverUrl: SOLVER,
    });
  });

  it("a mainnet wallet has no HTTP card (Nostr solver)", async () => {
    await chrome.storage.local.set({
      [STORAGE_KEYS.ARKADE_SERVER_URL]: ARKADE_SERVER_URLS.mainnet,
      [STORAGE_KEYS.PROTOCOLS]: { arkade: { network: "mainnet" } },
    });
    const fetchImpl = respond(200, card);
    expect(await getArkadeIntentsCard(fetchImpl as unknown as typeof fetch)).toEqual({
      status: "unknown",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("disabled Intents probes nothing", async () => {
    await chrome.storage.local.set({
      [STORAGE_KEYS.ARKADE_INTENTS_CONFIG]: { enabled: false, relays: [], solverPubkey: "" },
    });
    const fetchImpl = respond(200, card);
    expect(await getArkadeIntentsCard(fetchImpl as unknown as typeof fetch)).toEqual({
      status: "none",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("indicativeCorridorQuote", () => {
  const limits = {
    feeBps: 50,
    send: { minSats: 1000, maxSats: 200000 },
    receive: { minSats: 2000, maxSats: 100000 },
  };

  it("adds the fee on top of the amount that lands", () => {
    expect(indicativeCorridorQuote("ark_to_ln", 10_000, limits)).toEqual({
      ok: true,
      amountSats: 10_050,
      feeSats: 50,
      netSats: 10_000,
      minSats: 1000,
      maxSats: 200000,
    });
  });

  it("rounds the fee up", () => {
    const quote = indicativeCorridorQuote("ln_to_ark", 2001, limits);
    expect(quote.ok && quote.feeSats).toBe(11);
  });

  it("enforces the per-direction limits", () => {
    expect(indicativeCorridorQuote("ln_to_ark", 1500, limits)).toMatchObject({
      ok: false,
      reason: "below_min",
    });
    expect(indicativeCorridorQuote("ark_to_ln", 300_000, limits)).toMatchObject({
      ok: false,
      reason: "above_max",
    });
    expect(indicativeCorridorQuote("ark_to_ln", 0, limits)).toMatchObject({
      ok: false,
      reason: "no_amount",
    });
    expect(indicativeCorridorQuote("ln_to_ark", 5000, { feeBps: 50 })).toEqual({
      ok: false,
      reason: "direction_unavailable",
    });
  });
});

const swap = (over: Partial<ArkadeIntentsSwapView>): ArkadeIntentsSwapView => ({
  id: "s1",
  direction: "send",
  phase: "funded",
  createdAt: 0,
  fromAmountSats: 10_100,
  toAmountSats: 10_000,
  feeSats: 100,
  ...over,
});

describe("deriveIntentsSwapScreen", () => {
  it("maps every terminal phase to a readable screen", () => {
    expect(deriveIntentsSwapScreen(swap({ phase: "settled" }))).toEqual({
      kind: "status",
      phase: "paid",
    });
    expect(deriveIntentsSwapScreen(swap({ phase: "refunded" }))).toEqual({ kind: "refunded" });
    expect(deriveIntentsSwapScreen(swap({ phase: "cancelled" }))).toEqual({ kind: "cancelled" });
    const recovery = deriveIntentsSwapScreen(swap({ phase: "needs_recovery" }));
    expect(recovery.kind === "error" && recovery.copy.cause).toBe("needs_recovery");
  });

  it("opens the refund CTA once the window has opened", () => {
    expect(deriveIntentsSwapScreen(swap({ phase: "failed", stuck: "refund" }))).toEqual({
      kind: "refund_ready",
    });
  });

  it("shows a countdown, not an error, while a failed send waits for its window", () => {
    expect(
      deriveIntentsSwapScreen(swap({ phase: "failed", stuck: "wait", refundLocktime: 9e9 })),
    ).toEqual({ kind: "status", phase: "waiting_solver" });
  });

  it("maps a raw failure to readable copy rather than the phase name", () => {
    const screen = deriveIntentsSwapScreen(
      swap({ phase: "failed", failureReason: "still funded" }),
    );
    expect(screen.kind).toBe("error");
    if (screen.kind === "error") {
      expect(screen.copy.cause).toBe("still_funded");
      expect(screen.copy.headline).not.toMatch(/^funded$/);
    }
  });

  it("running swaps show the status timeline", () => {
    expect(deriveIntentsSwapScreen(swap({ phase: "prepared" }))).toEqual({
      kind: "status",
      phase: "quoted",
    });
    expect(deriveIntentsSwapScreen(swap({ phase: "funded" }))).toEqual({
      kind: "status",
      phase: "waiting_solver",
    });
  });

  it("flags stuck swaps and funded sends for the home banner, not finished ones", () => {
    const list = [
      swap({ id: "a", phase: "settled" }),
      swap({ id: "b", phase: "refunded" }),
      swap({ id: "c", phase: "funded" }),
      swap({ id: "d", phase: "failed", stuck: "refund" }),
      swap({ id: "e", direction: "receive", phase: "funded" }),
    ];
    expect(intentsSwapsNeedingAttention(list).map((s) => s.id)).toEqual(["c", "d"]);
  });

  it("drives reconcile from the open screen only while the swap can still move", () => {
    expect(intentsSwapNeedsLiveReconcile(null)).toBe(true);
    for (const phase of ["prepared", "funded", "failed"] as const) {
      expect(intentsSwapNeedsLiveReconcile(swap({ phase }))).toBe(true);
    }
    for (const phase of ["settled", "refunded", "cancelled", "needs_recovery"] as const) {
      expect(intentsSwapNeedsLiveReconcile(swap({ phase }))).toBe(false);
    }
  });
});

describe("quote errors from a halted solver", () => {
  it.each([
    "pricing_unavailable",
    "maker halted",
    "corridor_unavailable: BTC/lightning:BTC",
    "venue_suspended",
  ])("%s → solver_paused", (message) => {
    expect(isSolverPausedError(message)).toBe(true);
    expect(classifyArkadeIntentsQuoteError(new Error(message))).toBe("solver_paused");
  });

  it("other errors are not reported as a pause", () => {
    expect(classifyArkadeIntentsQuoteError(new Error("insufficient balance"))).not.toBe(
      "solver_paused",
    );
  });
});
