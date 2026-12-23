import { describe, expect, it, vi } from "vitest";
import { isLocalNetworkHost } from "@/lib/runtime/network-safety";
import { isLoopbackHost, normalizeHttpUrl } from "@/lib/runtime/node-url";
import { assertPublicLnurlHost, LocalLnurlError } from "@/lib/transfers/lnurl";
import { formatSmallUnits } from "@/lib/assets/amounts";
import { fromFixedDecimalUnits, toFixedDecimalUnits } from "@/lib/bridge/orchestra-ui";
import { formatDiagnosticsBlob } from "@/lib/diagnostics";
import {
  assertNoUnresolvedBtcOutcome,
  attachBtcTransferVerdict,
  clearUnresolvedBtcOutcome,
} from "@/background/btc-send-guard";

describe("#322 SSRF and URL validation hardening", () => {
  it("blocks 192.0.0.0/24 and RFC 5737 documentation ranges as local/non-public", () => {
    expect(isLocalNetworkHost("192.0.0.1")).toBe(true);
    expect(isLocalNetworkHost("192.0.2.10")).toBe(true);
    expect(isLocalNetworkHost("198.51.100.5")).toBe(true);
    expect(isLocalNetworkHost("203.0.113.9")).toBe(true);
    expect(isLocalNetworkHost("1.1.1.1")).toBe(false);
  });

  it("does not treat userinfo-shaped remote URLs like localhost:x@evil.com as loopback", () => {
    expect(isLoopbackHost("localhost:x@evil.com")).toBe(false);
    expect(normalizeHttpUrl("localhost:x@evil.com")).toBe("https://localhost:x@evil.com");
    expect(isLoopbackHost("localhost:3001")).toBe(true);
    expect(normalizeHttpUrl("localhost:3001")).toBe("http://localhost:3001");
    expect(isLoopbackHost("[::1]:3001")).toBe(true);
  });

  it("rejects LNURL hostnames that resolve to private IPs via DNS", async () => {
    await expect(
      assertPublicLnurlHost("https://rebind.example/lnurl", {
        resolveHostIps: async () => ["127.0.0.1"],
      }),
    ).rejects.toThrow(LocalLnurlError);

    await expect(
      assertPublicLnurlHost("https://public.example/lnurl", {
        resolveHostIps: async () => ["93.184.216.34"],
      }),
    ).resolves.toBeUndefined();
  });
});

describe("#317 unbounded decimals guards", () => {
  it("rejects out-of-range decimals in formatSmallUnits, toFixedDecimalUnits, and fromFixedDecimalUnits", () => {
    expect(formatSmallUnits("100", 1_000_000)).toBe("Amount unavailable");
    expect(toFixedDecimalUnits("1.5", 1_000_000)).toBe("0");
    expect(fromFixedDecimalUnits("100", 1_000_000)).toBe("100");
  });
});

describe("#319 non-RGB diagnostics omits RGB-L1 snapshot", () => {
  it("omits RGB-L1 transfer metadata when issueArea is filtered to a non-RGB account", () => {
    const snapshot = {
      capturedAt: Date.now(),
      network: "mainnet",
      transfers: [{ idx: 1, kind: "Send", status: "WaitingCounterparty" }],
    };
    const sparkOnly = formatDiagnosticsBlob(
      {
        version: "1.0.4",
        userAgent: "test-ua",
        walletStatus: "unlocked",
        protocols: {},
        selectedAccounts: ["spark"],
      },
      [],
      snapshot,
    );
    expect(sparkOnly).not.toContain("RGB-L1 snapshot");

    const rgbIncluded = formatDiagnosticsBlob(
      {
        version: "1.0.4",
        userAgent: "test-ua",
        walletStatus: "unlocked",
        protocols: {},
        selectedAccounts: ["rgb"],
      },
      [],
      snapshot,
    );
    expect(rgbIncluded).toContain("RGB-L1 snapshot");
  });
});

describe("#323 BTC send guard fails closed on storage errors", () => {
  it("refuses a new BTC send when storage.local.get throws", async () => {
    const prevChrome = globalThis.chrome;
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async () => {
            throw new Error("storage unavailable");
          }),
          set: vi.fn(async () => {}),
          remove: vi.fn(async () => {}),
        },
      },
    };
    try {
      await expect(
        assertNoUnresolvedBtcOutcome({ protocolName: "BTC_FAIL_CLOSED" }),
      ).rejects.toThrow(/storage unavailable/i);
    } finally {
      (globalThis as unknown as { chrome: unknown }).chrome = prevChrome;
    }
  });

  it("keeps an in-memory hold when storage.local.set fails", async () => {
    const prevChrome = globalThis.chrome;
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async () => ({})),
          set: vi.fn(async () => {
            throw new Error("quota exceeded");
          }),
          remove: vi.fn(async () => {}),
        },
      },
    };
    const adapter = {
      protocolName: "BTC_MEM_FALLBACK",
      listTransactions: vi.fn(async () => []),
    };
    try {
      await attachBtcTransferVerdict(adapter, new Error("network timeout"), { txids: [] }, 10_000);
      await expect(assertNoUnresolvedBtcOutcome(adapter)).rejects.toThrow();
    } finally {
      await clearUnresolvedBtcOutcome("BTC_MEM_FALLBACK");
      (globalThis as unknown as { chrome: unknown }).chrome = prevChrome;
    }
  });
});
