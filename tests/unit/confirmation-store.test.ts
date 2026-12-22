import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearStorage,
  mockSessionStorageGet,
  mockSessionStorageSet,
  seedSessionStorage,
} from "./setup";
import {
  getPersistedConfirmation,
  listPersistedConfirmations,
  persistConfirmation,
  prunePersistedConfirmations,
  removePersistedConfirmation,
  type PersistedConfirmation,
} from "@/background/confirmation-store";

function entry(requestId: string, overrides: Partial<PersistedConfirmation> = {}) {
  return {
    type: "WEBLN_SEND_PAYMENT",
    domain: "example.com",
    params: {},
    requestId,
    timestamp: Date.now(),
    ...overrides,
  } satisfies PersistedConfirmation;
}

/**
 * The default test mock mutates its backing object synchronously inside the
 * mocked implementation, so a get/set pair can never actually interleave.
 * Real `chrome.storage` is an async IPC round-trip: two concurrent
 * read-modify-write cycles both observe the pre-write state. Deferring each
 * operation by a microtask reproduces that without changing semantics.
 */
function makeStorageAsync() {
  const realGet = mockSessionStorageGet.getMockImplementation()!;
  const realSet = mockSessionStorageSet.getMockImplementation()!;
  mockSessionStorageGet.mockImplementation((keys) => Promise.resolve().then(() => realGet(keys)));
  mockSessionStorageSet.mockImplementation((items) => Promise.resolve().then(() => realSet(items)));
}

describe("confirmation store", () => {
  beforeEach(() => {
    clearStorage();
    vi.restoreAllMocks();
  });

  it("keeps both entries when two prompts are queued concurrently", async () => {
    makeStorageAsync();

    // Two dApp requests in flight at once — e.g. a page calling
    // `Promise.all([webln.sendPayment(a), webln.sendPayment(b)])`, or two tabs
    // prompting at the same moment.
    await Promise.all([persistConfirmation(entry("req-a")), persistConfirmation(entry("req-b"))]);

    const ids = (await listPersistedConfirmations()).map((e) => e.requestId).sort();
    expect(ids).toEqual(["req-a", "req-b"]);
  });

  it("does not resurrect a settled entry when a removal races a write", async () => {
    seedSessionStorage({ pendingConfirmations: { "req-a": entry("req-a") } });
    makeStorageAsync();

    // req-a settles (user approved) at the same moment req-b is queued.
    await Promise.all([removePersistedConfirmation("req-a"), persistConfirmation(entry("req-b"))]);

    expect(await getPersistedConfirmation("req-a")).toBeUndefined();
    expect(await getPersistedConfirmation("req-b")).toBeDefined();
  });

  it("does not drop a concurrently-queued entry while pruning", async () => {
    seedSessionStorage({
      pendingConfirmations: { stale: entry("stale", { timestamp: Date.now() - 60_000 }) },
    });
    makeStorageAsync();

    await Promise.all([prunePersistedConfirmations(10_000), persistConfirmation(entry("fresh"))]);

    const ids = (await listPersistedConfirmations()).map((e) => e.requestId);
    expect(ids).toEqual(["fresh"]);
  });

  it("preserves each tab's latest request across generated batches of queue operations", async () => {
    // Browser storage clones data across the IPC boundary.
    const read = mockSessionStorageGet.getMockImplementation()!;
    const write = mockSessionStorageSet.getMockImplementation()!;
    mockSessionStorageGet.mockImplementation(async (keys) => structuredClone(await read(keys)));
    mockSessionStorageSet.mockImplementation(async (items) => write(structuredClone(items)));

    const expected = new Map<string, PersistedConfirmation>();
    let seed = 0x1234;
    function nextRandom() {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    }
    const clock = vi.spyOn(Date, "now");
    try {
      for (let batch = 0; batch < 48; batch++) {
        const now = batch * 1000;
        clock.mockReturnValue(now);
        const pending = [];
        for (let operation = 0; operation < 8; operation++) {
          const requestId = `tab-${nextRandom() % 13}`;
          switch (nextRandom() % 3) {
            case 0: {
              const request = entry(requestId, { timestamp: now, params: { batch, operation } });
              expected.set(requestId, request);
              pending.push(persistConfirmation(request));
              break;
            }
            case 1:
              expected.delete(requestId);
              pending.push(removePersistedConfirmation(requestId));
              break;
            default:
              for (const item of expected.values()) {
                if (item.timestamp < now - 2000) expected.delete(item.requestId);
              }
              pending.push(prunePersistedConfirmations(2000));
          }
        }
        await Promise.all(pending);
        const actual = await listPersistedConfirmations();
        expect(
          Object.fromEntries(actual.map((item) => [item.requestId, item])),
          `batch ${batch}`,
        ).toEqual(Object.fromEntries(expected));
      }
    } finally {
      clock.mockRestore();
      mockSessionStorageGet.mockImplementation(read);
      mockSessionStorageSet.mockImplementation(write);
    }
  });

  it("still round-trips a single entry and removes it", async () => {
    await persistConfirmation(entry("solo"));
    expect(await getPersistedConfirmation("solo")).toMatchObject({ requestId: "solo" });

    await removePersistedConfirmation("solo");
    expect(await getPersistedConfirmation("solo")).toBeUndefined();
  });
});
