import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Event } from "nostr-tools";

const pool = vi.hoisted(() => ({
  info: null as { tags: string[][] } | null,
  published: [] as Event[],
  getCalls: 0,
}));

vi.mock("nostr-tools", async (importOriginal) => {
  const actual = await importOriginal<typeof import("nostr-tools")>();
  class SimplePool {
    async get() {
      pool.getCalls++;
      return pool.info;
    }
    publish(_relays: string[], event: Event) {
      pool.published.push(event);
      return [Promise.resolve("ok")];
    }
    subscribeMany() {
      return { close: () => undefined };
    }
    close() {}
  }
  return { ...actual, SimplePool };
});

import { NWCClient, selectNwcEncryption } from "@/protocols/nwc/client";

const WALLET = "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
const URI = `nostr+walletconnect://${WALLET}?relay=wss://relay.example&secret=${"11".repeat(32)}`;

async function publishedTags(client: NWCClient): Promise<string[][]> {
  await client.getInfo().catch(() => undefined);
  return pool.published.at(-1)!.tags;
}

describe("selectNwcEncryption", () => {
  it("uses NIP-44 only when the info event advertises nip44_v2", () => {
    expect(selectNwcEncryption({ tags: [["encryption", "nip44_v2 nip04"]] })).toBe("nip44");
    expect(selectNwcEncryption({ tags: [["encryption", "nip04"]] })).toBe("nip04");
    expect(selectNwcEncryption({ tags: [] })).toBe("nip04");
    expect(selectNwcEncryption(null)).toBe("nip04");
  });
});

describe("NWCClient request encryption", () => {
  beforeEach(() => {
    pool.info = null;
    pool.published = [];
    pool.getCalls = 0;
  });

  it("tags NIP-44 requests with nip44_v2 when the wallet supports it", async () => {
    pool.info = { tags: [["encryption", "nip44_v2 nip04"]] };
    const client = new NWCClient(URI, { timeoutMs: 1 });

    const tags = await publishedTags(client);

    expect(tags).toContainEqual(["encryption", "nip44_v2"]);
    expect(pool.published[0].content).not.toContain("?iv=");
  });

  it("does not publish or cache a downgrade when info is unavailable", async () => {
    const client = new NWCClient(URI, { timeoutMs: 1 });
    await expect(client.getInfo()).rejects.toThrow("encryption info unavailable");
    expect(pool.published).toHaveLength(0);
    pool.info = { tags: [["encryption", "nip44_v2"]] };
    expect(await publishedTags(client)).toContainEqual(["encryption", "nip44_v2"]);
    expect(pool.getCalls).toBe(2);
  });

  it("reads the info event once per client", async () => {
    pool.info = { tags: [["encryption", "nip44_v2"]] };
    const client = new NWCClient(URI, { timeoutMs: 1 });

    await publishedTags(client);
    await publishedTags(client);

    expect(pool.getCalls).toBe(1);
  });

  it("honours an explicit encryption option without reading the info event", async () => {
    const client = new NWCClient(URI, { timeoutMs: 1, encryption: "nip44" });

    const tags = await publishedTags(client);

    expect(tags).toContainEqual(["encryption", "nip44_v2"]);
    expect(pool.getCalls).toBe(0);
  });
});
