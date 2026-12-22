import { describe, expect, it } from "vitest";
import { validateLightningNwcUri } from "@/background/lightning-nwc";

const WALLET_PUBKEY = "11".repeat(32);
const CLIENT_SECRET = "22".repeat(32);

function uri(relay: string, extra = ""): string {
  return `nostr+walletconnect://${WALLET_PUBKEY}?relay=${encodeURIComponent(relay)}&secret=${CLIENT_SECRET}${extra}`;
}

describe("Lightning NWC URI validation", () => {
  it("accepts strict NIP-47 credentials and only secure or loopback relays", () => {
    expect(validateLightningNwcUri(uri("wss://relay.example.com"))).toBe(
      uri("wss://relay.example.com"),
    );
    expect(validateLightningNwcUri(uri("ws://localhost:7000"))).toBe(
      uri("ws://localhost:7000"),
    );
    expect(validateLightningNwcUri(uri("ws://127.0.0.1:7000"))).toBe(
      uri("ws://127.0.0.1:7000"),
    );

    const invalid = [
      uri("ws://relay.example.com"),
      uri("http://localhost:7000"),
      `nostr+walletconnect://short?relay=${encodeURIComponent("wss://relay.example")}&secret=${CLIENT_SECRET}`,
      `nostr+walletconnect://${WALLET_PUBKEY}?relay=${encodeURIComponent("wss://relay.example")}&secret=short`,
      `nostr+walletconnect://${WALLET_PUBKEY}?relay=${encodeURIComponent("wss://relay.example")}`,
      uri("wss://relay.example", "&secret=" + "33".repeat(32)),
      uri("wss://relay.example", "&admin=true"),
      uri("wss://user:password@relay.example"),
    ];

    for (const candidate of invalid) {
      expect(() => validateLightningNwcUri(candidate)).toThrow(/invalid NWC connection/i);
    }
  });
});
