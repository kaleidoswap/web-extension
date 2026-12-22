import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const manifest = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../../manifest.json"), "utf8"),
) as { content_security_policy: { extension_pages: string } };

function connectSources(): string[] {
  const directive = manifest.content_security_policy.extension_pages
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("connect-src "));
  return directive?.split(/\s+/).slice(1) ?? [];
}

function permitsPlaintextWebSocket(candidate: string): boolean {
  const url = new URL(candidate);
  return connectSources().some((source) => {
    if (source === "ws:" || source === "ws://*") return url.protocol === "ws:";
    if (source === "ws://localhost:*") {
      return url.protocol === "ws:" && url.hostname === "localhost";
    }
    if (source === "ws://127.0.0.1:*") {
      return url.protocol === "ws:" && url.hostname === "127.0.0.1";
    }
    return source === url.origin;
  });
}

describe("extension CSP local relay development access", () => {
  it("allows plaintext WebSockets only on localhost and IPv4 loopback", () => {
    expect(permitsPlaintextWebSocket("ws://localhost:7000")).toBe(true);
    expect(permitsPlaintextWebSocket("ws://127.0.0.1:7000")).toBe(true);
    expect(permitsPlaintextWebSocket("ws://relay.example.com:7000")).toBe(false);
    expect(connectSources()).not.toContain("ws://*");
    expect(connectSources()).not.toContain("ws:");
  });
});
