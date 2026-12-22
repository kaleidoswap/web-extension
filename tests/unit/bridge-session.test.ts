import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearBridgeSession,
  isTerminalOrderStatus,
  loadBridgeSession,
  resolveBridgeSessionDecimals,
  saveBridgeSession,
  type BridgeSession,
} from "@/lib/bridge-session";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import type { OrchestraRoute } from "@/protocols/spark/orchestra-client";
import {
  clearStorage,
  mockStorageGet,
  mockStorageRemove,
  mockStorageSet,
  seedStorage,
} from "./setup";

const ONE_HOUR_MS = 60 * 60 * 1000;
const ONE_DAY_MS = 24 * ONE_HOUR_MS;

function makeSession(overrides: Partial<BridgeSession> = {}): BridgeSession {
  return {
    step: "tracking",
    selectedChain: "ethereum",
    selectedAsset: "ETH",
    destAsset: "USDB",
    amount: "1.0",
    quote: null,
    order: null,
    savedAt: Date.now(),
    ...overrides,
  };
}

function makeRoute(sourceDecimals: number, destDecimals: number): OrchestraRoute {
  return {
    sourceChain: "ethereum",
    sourceAsset: "ETH",
    destinationChain: "spark",
    destinationAsset: "USDB",
    source: {
      chain: "ethereum",
      asset: "ETH",
      decimals: sourceDecimals,
    },
    destination: {
      chain: "spark",
      asset: "USDB",
      decimals: destDecimals,
    },
  };
}

function parseRuntimeRoute(source: Record<string, unknown>, destination: Record<string, unknown>) {
  return JSON.parse(
    JSON.stringify({
      sourceChain: "ethereum",
      sourceAsset: "USDC",
      destinationChain: "spark",
      destinationAsset: "USDB",
      source: { chain: "ethereum", asset: "USDC", ...source },
      destination: { chain: "spark", asset: "USDB", ...destination },
    }),
  ) as OrchestraRoute;
}

describe("resolveBridgeSessionDecimals", () => {
  it("restores persisted ETH decimals when the route catalog is unavailable", () => {
    const session = makeSession({ sourceDecimals: 18, destDecimals: 6 });

    expect(resolveBridgeSessionDecimals(session, undefined, "ETH", "USDB")).toEqual({
      sourceDecimals: 18,
      destDecimals: 6,
    });
  });

  it("prefers persisted metadata over a matching live route whose decimals changed", () => {
    const session = makeSession({ sourceDecimals: 18, destDecimals: 6 });

    expect(resolveBridgeSessionDecimals(session, makeRoute(12, 9), "ETH", "USDB")).toEqual({
      sourceDecimals: 18,
      destDecimals: 6,
    });
  });

  it("uses matching live-route decimals when restoring a legacy session", () => {
    expect(resolveBridgeSessionDecimals(makeSession(), makeRoute(12, 9), "ETH", "USDB")).toEqual({
      sourceDecimals: 12,
      destDecimals: 9,
    });
  });

  it.each([
    ["BTC", 8],
    ["ETH", 18],
    ["SOL", 9],
    ["USDT", 6],
    ["USDC", 6],
    ["USDB", 6],
  ])("uses the trusted legacy fallback for %s when no route matches", (ticker, expected) => {
    expect(resolveBridgeSessionDecimals(makeSession(), undefined, ticker, "USDB")).toEqual({
      sourceDecimals: expected,
      destDecimals: 6,
    });
  });

  it.each([-1, 1.5])(
    "uses the trusted restored-session fallback for corrupt source decimals: %s",
    (sourceDecimals) => {
      const session = makeSession({ sourceDecimals, destDecimals: 6 });

      expect(resolveBridgeSessionDecimals(session, undefined, "ETH", "USDB")).toEqual({
        sourceDecimals: 18,
        destDecimals: 6,
      });
    },
  );

  it.each([-1, 1.5])(
    "uses the trusted restored-session fallback for corrupt destination decimals: %s",
    (destDecimals) => {
      const session = makeSession({ sourceDecimals: 18, destDecimals });

      expect(resolveBridgeSessionDecimals(session, undefined, "ETH", "USDB")).toEqual({
        sourceDecimals: 18,
        destDecimals: 6,
      });
    },
  );

  it("takes a fresh session snapshot from the authoritative selected route", () => {
    expect(resolveBridgeSessionDecimals(null, makeRoute(18, 6), "ETH", "USDB")).toEqual({
      sourceDecimals: 18,
      destDecimals: 6,
    });
  });

  it("does not invent ticker decimals for a fresh session without a route", () => {
    expect(resolveBridgeSessionDecimals(null, undefined, "ETH", "USDB")).toEqual({
      sourceDecimals: undefined,
      destDecimals: undefined,
    });
  });

  it.each([
    [
      "source",
      parseRuntimeRoute({}, { decimals: 6 }),
      { sourceDecimals: undefined, destDecimals: 6 },
    ],
    [
      "destination",
      parseRuntimeRoute({ decimals: 6 }, {}),
      { sourceDecimals: 6, destDecimals: undefined },
    ],
  ])(
    "keeps a fresh malformed runtime route with missing %s decimals precision-unavailable",
    (_side, route, expected) => {
      const resolution = resolveBridgeSessionDecimals(null, route, "USDC", "USDB");

      expect(resolution).toEqual(expected);
      expect(resolution.sourceDecimals !== undefined && resolution.destDecimals !== undefined).toBe(
        false,
      );
    },
  );

  it("treats legitimate zero-decimal runtime route metadata as precision-available", () => {
    const resolution = resolveBridgeSessionDecimals(
      null,
      parseRuntimeRoute({ decimals: 0 }, { decimals: 0 }),
      "USDC",
      "USDB",
    );

    expect(resolution).toEqual({ sourceDecimals: 0, destDecimals: 0 });
    expect(resolution.sourceDecimals !== undefined && resolution.destDecimals !== undefined).toBe(
      true,
    );
  });
});

describe("loadBridgeSession", () => {
  beforeEach(() => {
    clearStorage();
    vi.clearAllMocks();
  });

  afterEach(() => {
    clearStorage();
  });

  it("returns null when nothing is stored", async () => {
    expect(await loadBridgeSession()).toBeNull();
  });

  it("returns null when the stored value is not an object", async () => {
    seedStorage({ [STORAGE_KEYS.BRIDGE_SESSION]: "garbage" });
    expect(await loadBridgeSession()).toBeNull();
  });

  it("returns the session when it is fresh and not terminal", async () => {
    const session = makeSession({ savedAt: Date.now() - ONE_HOUR_MS });
    seedStorage({ [STORAGE_KEYS.BRIDGE_SESSION]: session });
    expect(await loadBridgeSession()).toEqual(session);
  });

  it("clears and returns null when the session is older than 24h", async () => {
    const session = makeSession({ savedAt: Date.now() - ONE_DAY_MS - 1 });
    seedStorage({ [STORAGE_KEYS.BRIDGE_SESSION]: session });

    expect(await loadBridgeSession()).toBeNull();
    expect(mockStorageRemove).toHaveBeenCalledWith(STORAGE_KEYS.BRIDGE_SESSION);
  });

  it("treats a missing savedAt as ancient (drops the session)", async () => {
    // Legacy entries without savedAt — `Date.now() - (undefined ?? 0)` is
    // effectively `Date.now()`, which is way past the 24h cap.
    const session = makeSession();
    delete (session as Partial<BridgeSession>).savedAt;
    seedStorage({ [STORAGE_KEYS.BRIDGE_SESSION]: session });
    expect(await loadBridgeSession()).toBeNull();
    expect(mockStorageRemove).toHaveBeenCalledWith(STORAGE_KEYS.BRIDGE_SESSION);
  });

  it.each(["completed", "failed", "refunded"] as const)(
    "clears and returns null when the order has terminal status: %s",
    async (status) => {
      const session = makeSession({
        order: {
          id: "ord_1",
          quoteId: "q_1",
          status,
          createdAt: new Date().toISOString(),
        } as BridgeSession["order"],
      });
      seedStorage({ [STORAGE_KEYS.BRIDGE_SESSION]: session });

      expect(await loadBridgeSession()).toBeNull();
      expect(mockStorageRemove).toHaveBeenCalledWith(STORAGE_KEYS.BRIDGE_SESSION);
    },
  );

  it("keeps the session when the order is still in-flight", async () => {
    const session = makeSession({
      order: {
        id: "ord_1",
        quoteId: "q_1",
        status: "pending" as BridgeSession["order"] extends infer O
          ? O extends { status: infer S }
            ? S
            : never
          : never,
        createdAt: new Date().toISOString(),
      } as BridgeSession["order"],
    });
    seedStorage({ [STORAGE_KEYS.BRIDGE_SESSION]: session });

    expect(await loadBridgeSession()).toEqual(session);
    expect(mockStorageRemove).not.toHaveBeenCalled();
  });

  it("drops a deposit-step session whose quote has expired (no order yet)", async () => {
    const session = makeSession({
      step: "deposit",
      quote: {
        quoteId: "q_1",
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      } as BridgeSession["quote"],
    });
    seedStorage({ [STORAGE_KEYS.BRIDGE_SESSION]: session });

    expect(await loadBridgeSession()).toBeNull();
    expect(mockStorageRemove).toHaveBeenCalledWith(STORAGE_KEYS.BRIDGE_SESSION);
  });

  it("keeps a deposit-step session whose quote is still valid", async () => {
    const session = makeSession({
      step: "deposit",
      quote: {
        quoteId: "q_1",
        expiresAt: new Date(Date.now() + ONE_HOUR_MS).toISOString(),
      } as BridgeSession["quote"],
    });
    seedStorage({ [STORAGE_KEYS.BRIDGE_SESSION]: session });

    expect(await loadBridgeSession()).toEqual(session);
    expect(mockStorageRemove).not.toHaveBeenCalled();
  });

  it("keeps a session past the deposit step even with an expired quote (order took over)", async () => {
    // Once we have an order, the quote's expiry is no longer the resume gate.
    const session = makeSession({
      step: "tracking",
      quote: {
        quoteId: "q_1",
        expiresAt: new Date(Date.now() - ONE_HOUR_MS).toISOString(),
      } as BridgeSession["quote"],
      order: {
        id: "ord_1",
        quoteId: "q_1",
        status: "processing",
        createdAt: new Date().toISOString(),
      } as BridgeSession["order"],
    });
    seedStorage({ [STORAGE_KEYS.BRIDGE_SESSION]: session });

    expect(await loadBridgeSession()).toEqual(session);
  });

  it("ignores an unparseable expiresAt (defensive)", async () => {
    const session = makeSession({
      step: "deposit",
      quote: { quoteId: "q_1", expiresAt: "not-a-date" } as BridgeSession["quote"],
    });
    seedStorage({ [STORAGE_KEYS.BRIDGE_SESSION]: session });

    expect(await loadBridgeSession()).toEqual(session);
  });

  it("swallows storage errors and returns null", async () => {
    mockStorageGet.mockRejectedValueOnce(new Error("storage offline"));
    expect(await loadBridgeSession()).toBeNull();
  });
});

describe("saveBridgeSession", () => {
  beforeEach(() => {
    clearStorage();
    vi.clearAllMocks();
  });

  it("stamps savedAt with the current time and writes under BRIDGE_SESSION", async () => {
    const before = Date.now();
    const session = makeSession({ savedAt: 0 });
    await saveBridgeSession(session);
    const after = Date.now();

    expect(mockStorageSet).toHaveBeenCalledTimes(1);
    const arg = mockStorageSet.mock.calls[0][0] as Record<string, BridgeSession>;
    const stored = arg[STORAGE_KEYS.BRIDGE_SESSION];
    expect(stored.savedAt).toBeGreaterThanOrEqual(before);
    expect(stored.savedAt).toBeLessThanOrEqual(after);
    // Other fields must round-trip unchanged.
    expect(stored.step).toBe(session.step);
    expect(stored.amount).toBe(session.amount);
  });

  it("swallows storage errors", async () => {
    mockStorageSet.mockRejectedValueOnce(new Error("storage offline"));
    await expect(saveBridgeSession(makeSession())).resolves.toBeUndefined();
  });
});

describe("clearBridgeSession", () => {
  beforeEach(() => {
    clearStorage();
    vi.clearAllMocks();
  });

  it("removes the BRIDGE_SESSION key", async () => {
    await clearBridgeSession();
    expect(mockStorageRemove).toHaveBeenCalledWith(STORAGE_KEYS.BRIDGE_SESSION);
  });

  it("swallows storage errors", async () => {
    mockStorageRemove.mockRejectedValueOnce(new Error("storage offline"));
    await expect(clearBridgeSession()).resolves.toBeUndefined();
  });
});

describe("isTerminalOrderStatus", () => {
  it.each(["completed", "failed", "refunded"] as const)("%s is terminal", (status) => {
    expect(isTerminalOrderStatus(status)).toBe(true);
  });

  it.each(["pending", "awaiting_deposit", "deposit_received", "executing"] as const)(
    "%s is NOT terminal",
    (status) => {
      expect(isTerminalOrderStatus(status as Parameters<typeof isTerminalOrderStatus>[0])).toBe(
        false,
      );
    },
  );
});
