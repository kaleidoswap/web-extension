/**
 * Regression coverage for reading a pending URI.
 *
 * Three background paths parked a URI in session storage and nothing ever read
 * it, so `bitcoin:`/`lightning:` link clicks were silently swallowed. These
 * tests pin the read side: a parked URI comes back exactly once, and never
 * after it has gone stale.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { PENDING_URI_TTL_MS, consumePendingUri, parkPendingUri } from "@/lib/transfers/pending-uri";
import { clearStorage, mockSessionStorageGet } from "./setup";

const URI = "lightning:lnbc1ptestinvoice";
const NOW = 1_700_000_000_000;

describe("pending URI handoff", () => {
  beforeEach(() => {
    clearStorage();
  });

  it("round-trips a parked URI", async () => {
    await parkPendingUri(URI, NOW);
    expect(await consumePendingUri(NOW)).toBe(URI);
  });

  it("returns null when nothing is parked", async () => {
    expect(await consumePendingUri(NOW)).toBeNull();
  });

  it("consumes once — a second read finds nothing", async () => {
    await parkPendingUri(URI, NOW);

    expect(await consumePendingUri(NOW)).toBe(URI);
    expect(await consumePendingUri(NOW)).toBeNull();
  });

  it("still serves a URI at the TTL boundary", async () => {
    await parkPendingUri(URI, NOW);
    expect(await consumePendingUri(NOW + PENDING_URI_TTL_MS)).toBe(URI);
  });

  it("discards a URI parked longer ago than the TTL", async () => {
    await parkPendingUri(URI, NOW);
    expect(await consumePendingUri(NOW + PENDING_URI_TTL_MS + 1)).toBeNull();
  });

  it("clears an expired URI rather than leaving it to resurface", async () => {
    await parkPendingUri(URI, NOW);
    await consumePendingUri(NOW + PENDING_URI_TTL_MS + 1);

    // Back inside the TTL relative to a fresh park time — if the expired entry
    // had been left in place it would now read as valid.
    expect(await consumePendingUri(NOW)).toBeNull();
  });

  it("discards an entry with no timestamp", async () => {
    await chrome.storage.session.set({ pendingUri: URI });
    expect(await consumePendingUri(NOW)).toBeNull();
  });

  it("ignores a non-string URI", async () => {
    await chrome.storage.session.set({ pendingUri: { evil: true }, pendingUriAt: NOW });
    expect(await consumePendingUri(NOW)).toBeNull();
  });

  it("returns null instead of throwing when storage fails", async () => {
    mockSessionStorageGet.mockRejectedValueOnce(new Error("storage unavailable"));
    expect(await consumePendingUri(NOW)).toBeNull();
  });
});
