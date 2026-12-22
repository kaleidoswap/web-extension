import { describe, expect, it } from "vitest";
import { getWebAppSenderContext } from "@/background/messages";

/**
 * `getWebAppSenderContext` is the trust anchor of the dApp permission model:
 * the origin it returns is what standing approvals, spend allowances, and Nostr
 * consent are keyed on. These tests pin the two security-critical invariants:
 *   1. The security origin comes from the frame's real origin (`sender.origin`),
 *      never the top-level `sender.tab.url` — otherwise a cross-origin iframe on
 *      an approved page would inherit that page's authority.
 *   2. Sub-frames (`frameId !== 0`) are rejected outright.
 */
describe("getWebAppSenderContext", () => {
  it("uses sender.origin as the security origin", () => {
    const ctx = getWebAppSenderContext({
      frameId: 0,
      origin: "https://app.example.com",
      tab: { url: "https://app.example.com/wallet" },
    } as chrome.runtime.MessageSender);
    expect(ctx).toEqual({ origin: "https://app.example.com", domain: "app.example.com" });
  });

  it("rejects sub-frame requests even when the top tab is approved", () => {
    expect(() =>
      getWebAppSenderContext({
        frameId: 7,
        origin: "https://evil.example",
        tab: { url: "https://trusted.example/" },
      } as chrome.runtime.MessageSender),
    ).toThrow(/sub-frame/i);
  });

  it("does not fall back to the top tab URL for a sub-frame", () => {
    // frameId guard must fire before any origin resolution.
    expect(() =>
      getWebAppSenderContext({
        frameId: 1,
        tab: { url: "https://trusted.example/" },
      } as chrome.runtime.MessageSender),
    ).toThrow(/sub-frame/i);
  });

  it("falls back to tab.url for the top frame when sender.origin is absent", () => {
    const ctx = getWebAppSenderContext({
      frameId: 0,
      tab: { url: "https://legacy.example/page" },
    } as chrome.runtime.MessageSender);
    expect(ctx).toEqual({ origin: "https://legacy.example", domain: "legacy.example" });
  });

  it("allows http only for loopback / .onion origins", () => {
    expect(getWebAppSenderContext({ frameId: 0, origin: "http://localhost:3001" } as chrome.runtime.MessageSender)).toEqual({
      origin: "http://localhost:3001",
      domain: "localhost:3001",
    });
    expect(() =>
      getWebAppSenderContext({ frameId: 0, origin: "http://example.com" } as chrome.runtime.MessageSender),
    ).toThrow(/insecure origin/i);
  });

  it("throws when neither origin nor tab url is present", () => {
    expect(() => getWebAppSenderContext({ frameId: 0 } as chrome.runtime.MessageSender)).toThrow(/missing sender origin/i);
  });
});
