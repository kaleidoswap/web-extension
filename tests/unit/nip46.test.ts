import { describe, it, expect } from "vitest";
import { buildBunkerUri } from "@/protocols/nostr/nip46";

describe("NIP-46 bunker URI", () => {
  it("builds a spec-shaped bunker:// connection string", () => {
    const uri = buildBunkerUri({
      signerPubkey: "a".repeat(64),
      relay: "wss://relay.example.com/v1",
      secret: "deadbeef",
    });
    expect(uri).toBe(
      `bunker://${"a".repeat(64)}?relay=${encodeURIComponent("wss://relay.example.com/v1")}&secret=deadbeef`,
    );
  });

  it("url-encodes the relay so query parsing is unambiguous", () => {
    const uri = buildBunkerUri({
      signerPubkey: "b".repeat(64),
      relay: "wss://relay.example.com/?x=1",
      secret: "s",
    });
    // The relay's own query string must be percent-encoded inside the param.
    expect(uri).toContain(`relay=${encodeURIComponent("wss://relay.example.com/?x=1")}`);
    const parsed = new URL(uri.replace("bunker://", "https://"));
    expect(parsed.searchParams.get("relay")).toBe("wss://relay.example.com/?x=1");
    expect(parsed.searchParams.get("secret")).toBe("s");
  });
});
