import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildDiagnosticsBlob,
  buildDiagnosticsBlobAsync,
  downloadDiagnostics,
  generateReportId,
  getExtensionVersion,
} from "@/lib/diagnostics";
import { log } from "@/lib/log";
import { clearStorage, seedSessionStorage } from "./setup";

const baseCtx = {
  version: "0.1.0-beta.1",
  userAgent: "Mozilla/5.0 (test)",
  protocols: { spark: "connected", arkade: "unconfigured", rgb: "error" },
  walletStatus: "connected",
};

describe("buildDiagnosticsBlob", () => {
  beforeEach(() => {
    log.clear();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "debug").mockImplementation(() => {});
  });

  afterEach(() => {
    log.clear();
    clearStorage();
    vi.restoreAllMocks();
  });

  it("renders a complete header block", () => {
    const out = buildDiagnosticsBlob(baseCtx);
    expect(out).toContain("KaleidoSwap diagnostics export");
    expect(out).toContain(`Extension:    ${baseCtx.version}`);
    expect(out).toContain(`User-Agent:   ${baseCtx.userAgent}`);
    expect(out).toContain(`Wallet:       ${baseCtx.walletStatus}`);
    expect(out).toContain("spark=connected");
    expect(out).toContain("arkade=unconfigured");
    expect(out).toContain("rgb=error");
  });

  it("keeps the logs of every selected account, plus errors, and drops the rest", () => {
    log.info("spark deposit sweep started");
    log.info("liquid lwk sync done");
    log.info("lightning invoice paid");
    log.error("unrelated failure");

    const out = buildDiagnosticsBlob({ ...baseCtx, selectedAccounts: ["spark", "liquid"] });

    expect(out).toContain("Issue area:   Spark, Liquid");
    expect(out).toContain("spark deposit sweep started");
    expect(out).toContain("liquid lwk sync done");
    expect(out).toContain("unrelated failure");
    expect(out).not.toContain("lightning invoice paid");
  });

  it("still honours the single selectedAccount", () => {
    log.info("spark deposit sweep started");
    log.info("liquid lwk sync done");
    const out = buildDiagnosticsBlob({ ...baseCtx, selectedAccount: "spark" });
    expect(out).toContain("Issue area:   Spark");
    expect(out).not.toContain("liquid lwk sync done");
  });

  it("includes a Generated timestamp in ISO 8601", () => {
    const out = buildDiagnosticsBlob(baseCtx);
    expect(out).toMatch(/Generated: +\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/);
  });

  it("formats recent log lines with timestamp, padded level, realm, optional scope, message", () => {
    log.info("alpha");
    log.scope("Background").error("kaboom");

    const out = buildDiagnosticsBlob(baseCtx);
    // Entries recorded in-process are stamped with the realm that produced
    // them; under vitest's `node` environment there is no window, so that
    // realm is "background". The padded level keeps the columns aligned; the
    // empty scope no longer leaves a gap of its own.
    expect(out).toMatch(/INFO {2}<background> alpha/);
    expect(out).toMatch(/ERROR <background> \[Background\] kaboom/);
  });

  it("reports zero log lines when the buffer is empty", () => {
    const out = buildDiagnosticsBlob(baseCtx);
    expect(out).toContain("Recent log entries (last 0, redacted):");
  });

  it("caps the body at MAX_LOG_LINES (=2000) entries", () => {
    // The log ring buffer already caps at 2000; this also asserts that
    // diagnostics doesn't blow past that cap even if the buffer were larger.
    for (let i = 0; i < 2100; i++) log.info(`line-${i}`);
    const out = buildDiagnosticsBlob(baseCtx);
    expect(out).toContain("(last 2000, redacted):");
    // Earliest surviving line should be line-100 (2100 written, 2000 retained,
    // oldest 100 dropped). With diagnostics slicing the last 2000 of those,
    // that's lines 100..2099 inclusive.
    // Use a trailing word boundary so "line-100" doesn't get matched as a
    // prefix of "line-1000" / "line-1001" / etc. by accident.
    expect(out).toMatch(/\bline-100\b/);
    expect(out).toMatch(/\bline-2099\b/);
    expect(out).not.toMatch(/\bline-0\b/);
    expect(out).not.toMatch(/\bline-99\b/);
  });

  it("redacts sensitive material in log messages before writing them out", () => {
    log.info("user paid bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq");
    const out = buildDiagnosticsBlob(baseCtx);
    expect(out).toContain("bc1…<REDACTED>");
    expect(out).not.toContain("bc1qar0srrr7xfkvy");
  });

  it("redacts Spark / Arkade / Lightning identifiers too (belt-and-suspenders pass)", () => {
    log.info("sp1qvk5gtwfxh39gwc8s48xeqkzv90za47ll9");
    log.info("ark1qexamplev5gtwfxh39gwc8s48xeqkzv90zaexample");
    const out = buildDiagnosticsBlob(baseCtx);
    expect(out).toContain("sp1…<REDACTED>");
    expect(out).toContain("ark1…<REDACTED>");
  });

  it("handles empty protocols map without dropping the field", () => {
    const out = buildDiagnosticsBlob({ ...baseCtx, protocols: {} });
    expect(out).toContain("Protocols:");
  });

  it("filters previously persisted lines containing embedded structured credentials", async () => {
    seedSessionStorage({
      "kaleidoswap:recentLogs": [
        {
          ts: 1,
          level: "error",
          scope: "Legacy",
          message: 'RPC {"a":{"b":{"private_key":"qa-old-credential"}}}',
        },
        {
          ts: 2,
          level: "info",
          scope: "Legacy",
          message: 'legacy {"password":{"nested":"qa-old-password"}}',
        },
        {
          ts: 3,
          level: "info",
          scope: "Legacy",
          message: 'safe {"password":"<REDACTED>","code":42}',
        },
      ],
    });
    const blob = await buildDiagnosticsBlobAsync(baseCtx);
    expect(blob).not.toContain("qa-old");
    expect(blob).toContain('safe {"password":"<REDACTED>","code":42}');
  });

  it("can include log entries persisted by another extension context", async () => {
    seedSessionStorage({
      "kaleidoswap:recentLogs": [
        {
          ts: Date.UTC(2026, 0, 1),
          level: "info",
          scope: "Background",
          message: "service-worker breadcrumb",
        },
      ],
    });

    const out = await buildDiagnosticsBlobAsync(baseCtx);
    // Seeded without a `context` field, as entries persisted by an older build
    // are: the realm tag is omitted rather than guessed or rendered empty.
    expect(out).toContain("INFO  [Background] service-worker breadcrumb");
  });
});

describe("getExtensionVersion", () => {
  it("returns version_name when available, falling back to version", () => {
    const mock = vi.fn().mockReturnValue({
      version: "1.2.3",
      version_name: "1.2.3-beta",
    });
    // @ts-expect-error — test-only mock of chrome.runtime
    globalThis.chrome = { runtime: { getManifest: mock } };
    expect(getExtensionVersion()).toBe("1.2.3-beta");
  });

  it("falls back to version when version_name is absent", () => {
    const mock = vi.fn().mockReturnValue({ version: "1.2.3" });
    // @ts-expect-error — test-only mock of chrome.runtime
    globalThis.chrome = { runtime: { getManifest: mock } };
    expect(getExtensionVersion()).toBe("1.2.3");
  });

  it('returns "unknown" when chrome.runtime is missing', () => {
    // @ts-expect-error — explicitly clearing
    delete globalThis.chrome;
    expect(getExtensionVersion()).toBe("unknown");
  });

  it('returns "unknown" when getManifest throws', () => {
    const mock = vi.fn(() => {
      throw new Error("no manifest in this context");
    });
    // @ts-expect-error — test-only mock of chrome.runtime
    globalThis.chrome = { runtime: { getManifest: mock } };
    expect(getExtensionVersion()).toBe("unknown");
  });
});

// `downloadDiagnostics` had no test at all: the suite runs on `environment:
// 'node'`, so there is no document and no URL.createObjectURL to exercise it
// against. Rather than leave the only user-facing export path unverified, stub
// the three globals it touches and assert the anchor it builds. This is what
// the source-grep test in feedback-diagnostics-coverage.test.ts cannot do —
// it would pass on a button whose handler never fires.
describe("downloadDiagnostics", () => {
  type FakeAnchor = {
    href: string;
    download: string;
    clicks: number;
    removed: boolean;
    click: () => void;
    remove: () => void;
  };

  let anchor: FakeAnchor;
  let appended: unknown[];
  let created: Blob[];
  let revoked: string[];
  let savedDocument: unknown;
  let savedURL: unknown;

  beforeEach(() => {
    appended = [];
    created = [];
    revoked = [];
    anchor = {
      href: "",
      download: "",
      clicks: 0,
      removed: false,
      click() {
        this.clicks += 1;
      },
      remove() {
        this.removed = true;
      },
    };

    savedDocument = (globalThis as Record<string, unknown>).document;
    savedURL = (globalThis as Record<string, unknown>).URL;

    (globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => {
        if (tag !== "a") throw new Error(`unexpected element: ${tag}`);
        return anchor;
      },
      body: {
        appendChild: (node: unknown) => {
          appended.push(node);
          return node;
        },
      },
    };

    (globalThis as Record<string, unknown>).URL = {
      createObjectURL: (blob: Blob) => {
        created.push(blob);
        return "blob:diagnostics-stub";
      },
      revokeObjectURL: (url: string) => {
        revoked.push(url);
      },
    };
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).document = savedDocument;
    (globalThis as Record<string, unknown>).URL = savedURL;
  });

  it("clicks an anchor carrying the requested filename, then detaches it", () => {
    downloadDiagnostics("report-body", "kaleidoswap-diagnostics-abc123.txt");

    expect(anchor.download).toBe("kaleidoswap-diagnostics-abc123.txt");
    expect(anchor.href).toBe("blob:diagnostics-stub");
    expect(anchor.clicks).toBe(1);
    // Left attached, the anchor accumulates in the popup DOM on every export.
    expect(anchor.removed).toBe(true);
    expect(appended).toEqual([anchor]);
  });

  it("hands over the exact text it was given, as plain text", async () => {
    const body = "KaleidoSwap diagnostics export\nReport: abc123\n";
    downloadDiagnostics(body, "d.txt");

    expect(created).toHaveLength(1);
    expect(created[0].type).toBe("text/plain;charset=utf-8");
    // The bytes the user receives must be the bytes we built — a mismatch here
    // means a support file that disagrees with the on-screen preview.
    expect(await created[0].text()).toBe(body);
  });

  it("revokes the object URL so the blob is not pinned for the session", () => {
    vi.useFakeTimers();
    try {
      downloadDiagnostics("body", "d.txt");
      expect(revoked).toEqual([]);
      vi.advanceTimersByTime(1000);
      expect(revoked).toEqual(["blob:diagnostics-stub"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("diagnostics correlation metadata", () => {
  it("prints the report id and client id when both are supplied", () => {
    const out = buildDiagnosticsBlob({
      ...baseCtx,
      reportId: "report-1234",
      clientId: "client-5678",
    });
    expect(out).toContain("Report:       report-1234");
    expect(out).toContain("Client:       client-5678");
  });

  it("omits the client line entirely when crash reporting is off", () => {
    const out = buildDiagnosticsBlob({ ...baseCtx, reportId: "report-1234" });
    expect(out).toContain("Report:       report-1234");
    // An empty `Client:` label would read as "we have an id and withheld it".
    expect(out).not.toContain("Client:");
  });

  it("omits both lines for a context that supplies neither", () => {
    const out = buildDiagnosticsBlob(baseCtx);
    expect(out).not.toContain("Report:");
    expect(out).not.toContain("Client:");
  });

  it("generates distinct report ids", () => {
    const ids = new Set(Array.from({ length: 50 }, () => generateReportId()));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id.length).toBeGreaterThanOrEqual(16);
  });

  it("tags each log line with the realm that produced it", () => {
    log.info("a background breadcrumb");
    const out = buildDiagnosticsBlob(baseCtx);
    // `scope` is free-form, so without this a reader cannot tell a
    // service-worker failure from a popup one.
    expect(out).toMatch(/<(background|popup|confirmation|content|page)>/);
  });
});
