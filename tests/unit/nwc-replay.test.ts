import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type { Event } from "nostr-tools/core";
import { clearStorage, seedStorage } from "./setup";
import {
  claimNwcRequest,
  NWC_REQUEST_MAX_AGE_SECONDS,
  NwcReplayQuotaError,
} from "@/protocols/nostr/nwc-replay";
const event = (extra: Partial<Event> = {}): Event => ({
  id: "a".repeat(64),
  pubkey: "b".repeat(64),
  sig: "",
  kind: 23194,
  content: "",
  tags: [],
  created_at: Math.floor(Date.now() / 1000),
  ...extra,
});
beforeEach(() => clearStorage());
afterEach(() => vi.restoreAllMocks());
it("claims concurrent duplicates exactly once", async () => {
  const request = event();
  expect(
    await Promise.all(Array.from({ length: 10 }, () => claimNwcRequest(request, "wallet"))),
  ).toEqual([true, ...Array(9).fill(false)]);
});
it("survives module/service-worker restart", async () => {
  const request = event();
  expect(await claimNwcRequest(request, "wallet")).toBe(true);
  vi.resetModules();
  const restored = await import("@/protocols/nostr/nwc-replay");
  expect(await restored.claimNwcRequest(request, "wallet")).toBe(false);
});
it("rejects old, future, expired and malformed expiration requests", async () => {
  const now = Math.floor(Date.now() / 1000);
  for (const request of [
    event({ created_at: now - NWC_REQUEST_MAX_AGE_SECONDS - 1 }),
    event({ created_at: now + 61 }),
    event({ tags: [["expiration", String(now)]] }),
    event({ tags: [["expiration", "NaN"]] }),
  ]) {
    expect(await claimNwcRequest(request, "wallet")).toBe(false);
  }
});
it("fails closed if persistence fails and recovers for a later request", async () => {
  vi.mocked(chrome.storage.local.set).mockRejectedValueOnce(new Error("disk full"));
  await expect(claimNwcRequest(event(), "wallet")).rejects.toThrow(NwcReplayQuotaError);
  expect(await claimNwcRequest(event(), "wallet")).toBe(true);
});
it("preserves live claims at capacity and reserves capacity for the other connection", async () => {
  const until = Math.floor(Date.now() / 1000) + 100;
  const ledger = Object.fromEntries(
    Array.from({ length: 2048 }, (_, i) => [`wallet:${i}`, { until }]),
  );
  seedStorage({ nwcRequestClaims: ledger });
  await expect(claimNwcRequest(event(), "wallet")).rejects.toThrow(NwcReplayQuotaError);
  expect(await claimNwcRequest(event({ id: "0" }), "wallet")).toBe(false);
  expect(await claimNwcRequest(event(), "other-wallet")).toBe(true);
  expect((await chrome.storage.local.get("nwcRequestClaims")).nwcRequestClaims).toMatchObject(
    ledger,
  );
});

it("lets the connection claim again when one of its entries expires", async () => {
  const now = Math.floor(Date.now() / 1000);
  const ledger = Object.fromEntries(
    Array.from({ length: 2047 }, (_, i) => [`wallet:${i}`, { until: now + 100 }]),
  );
  seedStorage({
    nwcRequestClaims: { ...ledger, "wallet:expired": { until: now - 1 } },
  });
  expect(await claimNwcRequest(event(), "wallet")).toBe(true);
  const stored = (await chrome.storage.local.get("nwcRequestClaims")).nwcRequestClaims;
  expect(stored).not.toHaveProperty("wallet:expired");
  expect(Object.keys(stored)).toHaveLength(2048);
});
it("caps the total across connections and ages out legacy entries under the new window", async () => {
  const now = Math.floor(Date.now() / 1000);
  const ledger = Object.fromEntries(
    Array.from({ length: 8192 }, (_, i) => [`wallet-${i % 8}:${i}`, { until: now + 100 }]),
  );
  seedStorage({ nwcRequestClaims: ledger });
  await expect(claimNwcRequest(event(), "other-wallet")).rejects.toThrow(NwcReplayQuotaError);
  seedStorage({
    nwcRequestClaims: {
      [`wallet:${event().id}`]: now + 86400,
      stale: now + 86400 - 601,
    },
  });
  expect(await claimNwcRequest(event(), "wallet")).toBe(false);
  expect(await claimNwcRequest(event(), "other-wallet")).toBe(true);
  expect((await chrome.storage.local.get("nwcRequestClaims")).nwcRequestClaims).not.toHaveProperty(
    "stale",
  );
});
it("fails closed on corrupted ledger", async () => {
  seedStorage({ nwcRequestClaims: "invalid" });
  await expect(claimNwcRequest(event(), "wallet")).rejects.toThrow("Invalid");
});
