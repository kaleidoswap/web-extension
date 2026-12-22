import { beforeEach, describe, expect, it, vi } from "vitest";

const DELEGATION = vi.hoisted(() => ({
  delegationEnabled: true,
  delegatorUrl: "https://delegator.example.com",
}));
const clientManager = vi.hoisted(() => ({
  isInitialized: vi.fn(() => false),
  getConfig: vi.fn((): Record<string, unknown> => ({ network: "mainnet", ...DELEGATION })),
}));
vi.mock("@/protocols/arkade/client-manager", () => ({ arkadeClientManager: clientManager }));
vi.mock("@/background/notification-i18n", () => ({
  translateNotificationText: vi.fn(async (template: string, vars?: Record<string, unknown>) =>
    Object.entries(vars ?? {}).reduce(
      (text, [k, v]) => text.replaceAll(`{{${k}}}`, String(v)),
      template,
    ),
  ),
}));

import {
  clearVtxoExpiryGuard,
  dueWarnings,
  filterUndelegated,
  handleVtxoExpirySentinelAlarm,
  readVtxoGuardState,
  recordDelegationResult,
  recordGuardFailure,
  recordVtxoSnapshot,
  restoreVtxoExpirySentinel,
  VTXO_EXPIRY_SENTINEL_ALARM,
  vtxoExpiryMs,
} from "@/background/arkade-vtxo-guard";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage } from "./setup";

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 9, 26, 12);

const notificationsCreate = vi.fn();
const alarms = {
  create: vi.fn(),
  clear: vi.fn(async () => true),
  get: vi.fn(async () => undefined as unknown),
};

function vtxo(txid: string, hoursLeft: number, value = 10_000) {
  return { txid, vout: 0, value, expiresAt: new Date(NOW + hoursLeft * HOUR) };
}

beforeEach(() => {
  clearStorage();
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  notificationsCreate.mockReset().mockResolvedValue("id");
  alarms.create.mockReset();
  alarms.clear.mockClear();
  alarms.get.mockReset().mockResolvedValue(undefined);
  clientManager.isInitialized.mockReturnValue(false);
  clientManager.getConfig.mockReturnValue({ network: "mainnet", ...DELEGATION });
  const chromeMock = globalThis.chrome as unknown as Record<string, unknown>;
  chromeMock.notifications = { create: notificationsCreate };
  chromeMock.alarms = alarms;
  const runtime = chromeMock.runtime as Record<string, unknown>;
  runtime.getURL ??= (path: string) => `chrome-extension://test/${path}`;
});

describe("vtxoExpiryMs", () => {
  it("prefers expiresAt and ignores a block-height batchExpiry", () => {
    expect(vtxoExpiryMs({ expiresAt: new Date(NOW) })).toBe(NOW);
    expect(vtxoExpiryMs({ virtualStatus: { batchExpiry: NOW } })).toBe(NOW);
    expect(vtxoExpiryMs({ virtualStatus: { batchExpiry: 850_000 * 1000 } })).toBeNull();
    expect(vtxoExpiryMs({})).toBeNull();
    // Seconds or a block height in expiresAt are not read as 1970.
    expect(vtxoExpiryMs({ expiresAt: 1_760_000_000 })).toBeNull();
    expect(vtxoExpiryMs({ expiresAt: NOW })).toBe(NOW);
  });
});

describe("delegation tracking", () => {
  it("sends each VTXO once: accepted and silently dropped ones are not resent", async () => {
    const a = vtxo("a", 200);
    const b = vtxo("b", 200);
    const c = vtxo("c", 200);
    await recordDelegationResult([a, b, c], {
      delegated: [{ txid: "a", vout: 0 }],
      failed: [{ outpoints: [{ txid: "c", vout: 0 }], error: new Error("down") }],
    });

    const state = await readVtxoGuardState();
    expect(state?.delegated).toEqual(["a:0"]);
    expect(Object.keys(state?.skipped ?? {})).toEqual(["b:0"]);
    // c failed, so it is tried again.
    expect(await filterUndelegated([a, b, c])).toEqual([c]);
    // b is tried again a day later, in case the delegator's key changed.
    vi.setSystemTime(NOW + 25 * HOUR);
    expect(await filterUndelegated([a, b, c])).toEqual([b, c]);
  });

  it("forgets the record of a coin that is gone", async () => {
    await recordDelegationResult([vtxo("a", 200)], {
      delegated: [{ txid: "a", vout: 0 }],
      failed: [],
    });
    await recordVtxoSnapshot([vtxo("b", 200)]);
    const state = await readVtxoGuardState();
    expect(state?.delegated).toEqual([]);
    expect(state?.vtxos.map((v) => v.outpoint)).toEqual(["b:0"]);
  });

  it("starts over on another network", async () => {
    await recordDelegationResult([vtxo("a", 200)], {
      delegated: [{ txid: "a", vout: 0 }],
      failed: [],
    });
    clientManager.getConfig.mockReturnValue({ network: "signet", ...DELEGATION });
    expect(await filterUndelegated([vtxo("a", 200)])).toHaveLength(1);
  });

  it("keeps the delegation record of a coin whose expiry is a block height", async () => {
    const a = { txid: "a", vout: 0, value: 1000, virtualStatus: { batchExpiry: 850_000_000 } };
    await recordDelegationResult([a], { delegated: [{ txid: "a", vout: 0 }], failed: [] });
    await recordVtxoSnapshot([a]);
    expect(await filterUndelegated([a])).toEqual([]);
  });

  it("does not lose a delegation written while a snapshot is in flight", async () => {
    const a = vtxo("a", 200);
    await Promise.all([
      recordVtxoSnapshot([a]),
      recordDelegationResult([a], { delegated: [{ txid: "a", vout: 0 }], failed: [] }),
      recordVtxoSnapshot([a]),
    ]);
    expect((await readVtxoGuardState())?.delegated).toEqual(["a:0"]);
  });

  it("starts over when the delegator changes or delegation is switched off", async () => {
    const a = vtxo("a", 200);
    await recordDelegationResult([a], { delegated: [{ txid: "a", vout: 0 }], failed: [] });
    expect(await filterUndelegated([a])).toEqual([]);

    clientManager.getConfig.mockReturnValue({
      network: "mainnet",
      delegationEnabled: true,
      delegatorUrl: "https://other-delegator.example.com",
    });
    expect(await filterUndelegated([a])).toEqual([a]);

    await recordVtxoSnapshot([a]);
    expect((await readVtxoGuardState())?.delegated).toEqual([]);
  });
});

describe("dueWarnings", () => {
  const base = { outpoint: "a:0", value: 1, expiresAt: NOW + 48 * HOUR };

  it("warns an undelegated VTXO at 72h and a delegated one only at 24h", () => {
    expect(dueWarnings(base, false, new Set(), NOW)).toEqual([72 * HOUR]);
    expect(dueWarnings(base, true, new Set(), NOW)).toEqual([]);
    expect(dueWarnings(base, true, new Set(), NOW + 25 * HOUR)).toEqual([24 * HOUR]);
  });

  it("does not repeat a warning already given", () => {
    expect(dueWarnings(base, false, new Set([`a:0:${72 * HOUR}`]), NOW)).toEqual([]);
  });
});

describe("expiry sentinel", () => {
  it("notifies once while locked, then again at the next threshold", async () => {
    await recordVtxoSnapshot([vtxo("a", 60, 25_000), vtxo("b", 500)]);

    await handleVtxoExpirySentinelAlarm(NOW);
    expect(notificationsCreate).toHaveBeenCalledTimes(1);
    expect(notificationsCreate.mock.calls[0][0].message).toContain("25,000 sats");
    expect(notificationsCreate.mock.calls[0][0].message).toContain("60 h");

    await handleVtxoExpirySentinelAlarm(NOW + HOUR);
    expect(notificationsCreate).toHaveBeenCalledTimes(1);

    await handleVtxoExpirySentinelAlarm(NOW + 40 * HOUR);
    expect(notificationsCreate).toHaveBeenCalledTimes(2);
  });

  it("reads a bigint amount and leaves out an amount it cannot read", async () => {
    await recordVtxoSnapshot([{ ...vtxo("a", 60), value: 25_000n }]);
    expect((await readVtxoGuardState())?.vtxos[0].value).toBe(25_000);

    await recordVtxoSnapshot([{ ...vtxo("b", 60), value: "?" }]);
    await handleVtxoExpirySentinelAlarm(NOW);
    expect(notificationsCreate.mock.calls[0][0].message).toBe(
      "Your Arkade funds expire in 60 h. Open the wallet to renew them.",
    );
  });

  it("says when funds have already expired", async () => {
    await recordVtxoSnapshot([vtxo("a", -1)]);
    await handleVtxoExpirySentinelAlarm(NOW);
    expect(notificationsCreate.mock.calls[0][0].title).toBe("Arkade funds expired");
  });

  it("treats delegated VTXOs as unprotected once the delegator is replaced", async () => {
    const a = vtxo("a", 60);
    await recordDelegationResult([a], { delegated: [{ txid: "a", vout: 0 }], failed: [] });
    await recordVtxoSnapshot([a]);

    await chrome.storage.local.set({
      [STORAGE_KEYS.ARKADE_DELEGATION_ENABLED]: true,
      [STORAGE_KEYS.ARKADE_DELEGATOR_URL]: DELEGATION.delegatorUrl,
    });
    await handleVtxoExpirySentinelAlarm(NOW);
    expect(notificationsCreate).not.toHaveBeenCalled();

    await chrome.storage.local.set({
      [STORAGE_KEYS.ARKADE_DELEGATOR_URL]: "https://other-delegator.example.com",
    });
    await handleVtxoExpirySentinelAlarm(NOW);
    expect(notificationsCreate).toHaveBeenCalledTimes(1);
  });

  it("stays quiet while the wallet is unlocked, since renewal runs then", async () => {
    await recordVtxoSnapshot([vtxo("a", 10)]);
    clientManager.isInitialized.mockReturnValue(true);
    await handleVtxoExpirySentinelAlarm(NOW);
    expect(notificationsCreate).not.toHaveBeenCalled();
  });

  it("retries a warning whose notification could not be shown", async () => {
    await recordVtxoSnapshot([vtxo("a", 10)]);
    notificationsCreate.mockRejectedValueOnce(new Error("blocked"));
    await handleVtxoExpirySentinelAlarm(NOW);
    await handleVtxoExpirySentinelAlarm(NOW);
    expect(notificationsCreate).toHaveBeenCalledTimes(2);
  });

  it("does not bring back state a reset cleared while the notification was showing", async () => {
    await recordVtxoSnapshot([vtxo("a", 10)]);
    notificationsCreate.mockImplementationOnce(async () => {
      await clearVtxoExpiryGuard();
      return "id";
    });
    await handleVtxoExpirySentinelAlarm(NOW);
    expect(await readVtxoGuardState()).toBeNull();
  });

  it("is re-armed after a restart only when there is something to guard", async () => {
    await restoreVtxoExpirySentinel();
    expect(alarms.create).not.toHaveBeenCalled();

    await recordVtxoSnapshot([vtxo("a", 100)]);
    await restoreVtxoExpirySentinel();
    expect(alarms.create).toHaveBeenCalledWith(VTXO_EXPIRY_SENTINEL_ALARM, expect.any(Object));
  });

  it("is stopped and forgotten on reset", async () => {
    await recordVtxoSnapshot([vtxo("a", 100)]);
    await clearVtxoExpiryGuard();
    expect(alarms.clear).toHaveBeenCalledWith(VTXO_EXPIRY_SENTINEL_ALARM);
    expect(await readVtxoGuardState()).toBeNull();
  });
});

describe("failures", () => {
  it("records a failure and notifies at most every six hours", async () => {
    await recordGuardFailure("renewal", new Error("server busy"));
    await recordGuardFailure("renewal", new Error("server busy"));
    expect(notificationsCreate).toHaveBeenCalledTimes(1);

    const stored = (await chrome.storage.local.get(STORAGE_KEYS.ARKADE_VTXO_GUARD))[
      STORAGE_KEYS.ARKADE_VTXO_GUARD
    ] as { renewalFailure?: { message: string } };
    expect(stored.renewalFailure?.message).toBe("server busy");

    vi.setSystemTime(NOW + 7 * HOUR);
    await recordGuardFailure("renewal", new Error("still busy"));
    expect(notificationsCreate).toHaveBeenCalledTimes(2);
  });
});
