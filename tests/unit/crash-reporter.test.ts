import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  _resetCrashReporterForTests,
  buildCrashReport,
  formatReportBody,
  installGlobalErrorListeners,
  isCrashReportingEnabledSync,
  loadCrashReportingPref,
  sendReport,
  sendTestEvent,
  setCrashReportingEnabled,
  watchCrashReportingPref,
} from "@/lib/crash-reporter";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { log } from "@/lib/log";
import { clearStorage, mockStorageGet, mockStorageSet, seedStorage } from "./setup";

// `crash-reporter` posts through `feedback-transport.submitFeedback`. Mock
// the module so we can both observe what gets sent AND make the network
// behavior deterministic without re-importing the feedback module.
vi.mock("@/lib/feedback-transport", () => ({
  submitFeedback: vi.fn(),
  getActiveTransport: vi.fn(() => "mailto"),
  FEEDBACK_EMAIL: "support@kaleidoswap.com",
}));
vi.mock("@/lib/diagnostics", async () => {
  const actual = await vi.importActual<typeof import("@/lib/diagnostics")>("@/lib/diagnostics");
  return {
    ...actual,
    getExtensionVersion: vi.fn(() => "0.1.0-test"),
  };
});
import { submitFeedback } from "@/lib/feedback-transport";
const submitFeedbackMock = vi.mocked(submitFeedback);

beforeEach(() => {
  _resetCrashReporterForTests();
  clearStorage();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  submitFeedbackMock.mockResolvedValue({ ok: true });
});

afterEach(() => {
  _resetCrashReporterForTests();
  clearStorage();
  vi.unstubAllEnvs();
});

describe("loadCrashReportingPref", () => {
  it("returns the documented default (enabled=false, empty clientId) when nothing is stored", async () => {
    const pref = await loadCrashReportingPref();
    expect(pref).toEqual({ enabled: false, clientId: "" });
    expect(isCrashReportingEnabledSync()).toBe(false);
  });

  it("loads a persisted preference", async () => {
    seedStorage({
      [STORAGE_KEYS.CRASH_REPORTING_PREF]: {
        enabled: true,
        clientId: "uuid-1",
      },
    });
    const pref = await loadCrashReportingPref();
    expect(pref).toEqual({ enabled: true, clientId: "uuid-1" });
    expect(isCrashReportingEnabledSync()).toBe(true);
  });

  it("coerces a corrupt persisted value into the safe default (defensive)", async () => {
    seedStorage({
      [STORAGE_KEYS.CRASH_REPORTING_PREF]: "garbage",
    });
    const pref = await loadCrashReportingPref();
    expect(pref).toEqual({ enabled: false, clientId: "" });
  });

  it("coerces a partial persisted value (enabled-only) into a complete default", async () => {
    seedStorage({
      [STORAGE_KEYS.CRASH_REPORTING_PREF]: { enabled: "yes" } as unknown,
    });
    const pref = await loadCrashReportingPref();
    // "yes" is not boolean true — must collapse to false (safe default)
    expect(pref).toEqual({ enabled: false, clientId: "" });
  });

  it("returns the safe default when storage rejects", async () => {
    mockStorageGet.mockRejectedValueOnce(new Error("storage offline"));
    expect(await loadCrashReportingPref()).toEqual({
      enabled: false,
      clientId: "",
    });
  });
});

describe("setCrashReportingEnabled", () => {
  it("leaves reporting disabled when the storage write fails", async () => {
    mockStorageSet.mockRejectedValueOnce(new Error("write failed"));
    await expect(setCrashReportingEnabled(true)).rejects.toThrow("write failed");
    expect(isCrashReportingEnabledSync()).toBe(false);
  });

  it("honours an opt-out written in a second view before its change event arrives", async () => {
    const pref = await setCrashReportingEnabled(true);
    seedStorage({ [STORAGE_KEYS.CRASH_REPORTING_PREF]: { ...pref, enabled: false } });
    expect(await sendTestEvent()).toEqual({ ok: false, error: "disabled" });
    expect(submitFeedbackMock).not.toHaveBeenCalled();
  });

  it("keeps a live preference change over a stale in-flight read and unsubscribes", async () => {
    const addListener = vi.fn();
    const removeListener = vi.fn();
    const originalChrome = globalThis.chrome;
    vi.stubGlobal("chrome", {
      ...originalChrome,
      storage: { ...originalChrome.storage, onChanged: { addListener, removeListener } },
    });
    let finishRead!: (stored: Record<string, unknown>) => void;
    mockStorageGet.mockReturnValueOnce(
      new Promise((resolve) => {
        finishRead = resolve;
      }),
    );
    const onChange = vi.fn();
    const stop = watchCrashReportingPref(onChange);
    try {
      const changed = addListener.mock.calls[0][0];
      const key = STORAGE_KEYS.CRASH_REPORTING_PREF;
      changed({ [key]: { newValue: { enabled: true, clientId: "qa-test" } } }, "local");
      changed({ [key]: { newValue: undefined } }, "session");
      expect(isCrashReportingEnabledSync()).toBe(true);
      changed({ [key]: { newValue: undefined } }, "local");
      finishRead({ [key]: { enabled: true, clientId: "qa-test" } });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(isCrashReportingEnabledSync()).toBe(false);
      expect(onChange).toHaveBeenLastCalledWith({ enabled: false, clientId: "" });
      stop();
      expect(removeListener).toHaveBeenCalledWith(changed);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("mints a clientId on first opt-in", async () => {
    await loadCrashReportingPref();
    const pref = await setCrashReportingEnabled(true);
    expect(pref.enabled).toBe(true);
    expect(pref.clientId.length).toBeGreaterThan(0);

    const stored = mockStorageSet.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(stored[STORAGE_KEYS.CRASH_REPORTING_PREF]).toEqual(pref);
  });

  it("reuses the existing clientId on toggle-off-then-back-on", async () => {
    await loadCrashReportingPref();
    const first = await setCrashReportingEnabled(true);
    const off = await setCrashReportingEnabled(false);
    const second = await setCrashReportingEnabled(true);

    expect(off.clientId).toBe(first.clientId);
    expect(second.clientId).toBe(first.clientId);
  });

  it("updates the synchronous cache so listeners see the new value", async () => {
    await loadCrashReportingPref();
    expect(isCrashReportingEnabledSync()).toBe(false);
    await setCrashReportingEnabled(true);
    expect(isCrashReportingEnabledSync()).toBe(true);
    await setCrashReportingEnabled(false);
    expect(isCrashReportingEnabledSync()).toBe(false);
  });
});

describe("buildCrashReport", () => {
  it("redacts sensitive content from the error message and stack", async () => {
    const err = new Error("failed sending to bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq");
    err.stack = `Error: failed sending to bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq\n    at foo`;

    const report = buildCrashReport("test-scope", err);

    expect(report.errorMessage).toContain("bc1…<REDACTED>");
    expect(report.errorMessage).not.toContain("bc1qar0srrr7xfkvy");
    expect(report.stack).toContain("bc1…<REDACTED>");
    expect(report.stack).not.toContain("bc1qar0srrr7xfkvy");
    expect(report.errorName).toBe("Error");
    expect(typeof report.timestamp).toBe("string");
  });

  it("scrubs secret-keyed context fields outright", async () => {
    const report = buildCrashReport("ctx", new Error("boom"), {
      step: "decrypt",
      mnemonic: "abandon abandon abandon abandon",
      password: "hunter2",
      // Non-secret field — keeps the value (after value-level redaction).
      attempts: 3,
    });

    expect(report.context).toMatchObject({
      step: "decrypt",
      mnemonic: "<REDACTED>",
      password: "<REDACTED>",
      attempts: 3,
    });
  });

  it("renders string errors via redactSensitive", () => {
    const report = buildCrashReport(
      "fallback",
      "failure: lnbc1pjsecret123456789012345678901234567890",
    );
    expect(report.errorName).toBe("Error");
    expect(report.errorMessage).toContain("lnbc…<REDACTED>");
  });

  it("safely handles unserializable values without throwing", () => {
    type Cycle = { name: string; self?: Cycle };
    const obj: Cycle = { name: "root" };
    obj.self = obj;
    expect(() => buildCrashReport("cycle", obj)).not.toThrow();
  });

  it("preserves subclass error names (ProtocolError etc.)", () => {
    class ProtocolError extends Error {
      constructor(msg: string) {
        super(msg);
        this.name = "ProtocolError";
      }
    }
    const report = buildCrashReport("rgb", new ProtocolError("nope"));
    expect(report.errorName).toBe("ProtocolError");
  });

  it("attaches the extension environment (version, userAgent, locale)", () => {
    // Stub navigator — see the comment on the formatReportBody UA+Locale test
    // for why this matters across Node 20 (no navigator) and Node ≥21
    // (getter-only navigator).
    vi.stubGlobal("navigator", {
      userAgent: "Mozilla/5.0 (test stub)",
      language: "fr-CH",
    });
    try {
      const report = buildCrashReport("popup", new Error("x"));
      expect(report.environment.extensionVersion).toBe("0.1.0-test");
      expect(report.environment.userAgent).toBe("Mozilla/5.0 (test stub)");
      expect(report.environment.locale).toBe("fr-CH");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("attaches breadcrumbs sourced from the centralized logger (redacted)", () => {
    log.clear();
    log.info("ordinary log line");
    log.scope("Background").warn("user paid bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq");

    const report = buildCrashReport("popup", new Error("boom"));

    expect(report.breadcrumbs.length).toBeGreaterThanOrEqual(2);
    // Most recent two breadcrumbs should be ours, in chronological order.
    const tail = report.breadcrumbs.slice(-2);
    expect(tail[0].message).toBe("ordinary log line");
    expect(tail[0].level).toBe("info");
    expect(tail[1].scope).toBe("Background");
    expect(tail[1].level).toBe("warn");
    // The address must be scrubbed on the way into the report — defense-
    // in-depth even though the logger already redacts.
    expect(tail[1].message).toContain("bc1…<REDACTED>");
    expect(tail[1].message).not.toContain("bc1qar0srrr7xfkvy");
    log.clear();
  });

  it("caps breadcrumbs at 50 (newest retained)", () => {
    log.clear();
    for (let i = 0; i < 100; i++) log.info(`line-${i}`);
    const report = buildCrashReport("popup", new Error("x"));
    expect(report.breadcrumbs).toHaveLength(50);
    // Newest preserved: line-99 must be present, line-0 must not.
    const messages = report.breadcrumbs.map((b) => b.message);
    expect(messages).toContain("line-99");
    expect(messages).not.toContain("line-0");
    log.clear();
  });

  it("survives a logger that throws on getRecent (defensive — no breadcrumbs)", () => {
    const original = log.getRecent;
    log.getRecent = () => {
      throw new Error("ring buffer corrupted");
    };
    try {
      const report = buildCrashReport("popup", new Error("x"));
      expect(report.breadcrumbs).toEqual([]);
    } finally {
      log.getRecent = original;
    }
  });
});

describe("formatReportBody", () => {
  it("includes the version, scope, error, and client id", () => {
    const report = buildCrashReport("popup", new Error("boom"));
    const body = formatReportBody(report, "client-1");

    expect(body).toContain("Crash report");
    expect(body).toContain("Client:    client-1");
    expect(body).toContain("Extension: 0.1.0-test");
    expect(body).toContain("Scope:     popup");
    expect(body).toContain("Error:     Error: boom");
  });

  it("includes the stack when present", () => {
    const err = new Error("kaboom");
    err.stack = "Error: kaboom\n    at fake:1";
    const report = buildCrashReport("popup", err);
    const body = formatReportBody(report, "cid");
    expect(body).toContain("Stack (redacted):");
    expect(body).toContain("at fake:1");
  });

  it("includes context when non-empty", () => {
    const report = buildCrashReport("popup", new Error("x"), {
      step: "decode",
    });
    const body = formatReportBody(report, "cid");
    expect(body).toContain("Context (redacted):");
    expect(body).toContain('"step": "decode"');
  });

  it("omits the context block when context is undefined", () => {
    const report = buildCrashReport("popup", new Error("x"));
    const body = formatReportBody(report, "cid");
    expect(body).not.toContain("Context");
  });

  it("includes UA + Locale lines when the environment carries them", () => {
    // Node ≥21 exposes `globalThis.navigator` as a getter-only property and
    // Node 20 (the CI runner image) doesn't expose it at all. Use
    // `vi.stubGlobal` so the test exercises the populated-env path
    // deterministically regardless of the runtime. The "missing-env" case
    // is covered by the next test.
    vi.stubGlobal("navigator", {
      userAgent: "Mozilla/5.0 (test stub)",
      language: "en-US",
    });
    try {
      const report = buildCrashReport("popup", new Error("x"));
      const body = formatReportBody(report, "cid");
      expect(body).toContain("UA:        Mozilla/5.0 (test stub)");
      expect(body).toContain("Locale:    en-US");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("omits UA / Locale lines when the environment lacks them (SW with no navigator)", () => {
    log.clear();
    const report = buildCrashReport("popup", new Error("x"));
    // Hand-build a report missing the optional environment fields.
    const stripped = {
      ...report,
      environment: { extensionVersion: report.environment.extensionVersion },
      breadcrumbs: [],
    };
    const body = formatReportBody(stripped, "cid");
    expect(body).not.toContain("UA:");
    expect(body).not.toContain("Locale:");
  });

  it("includes the breadcrumb block when there are entries", () => {
    log.clear();
    log.info("breadcrumb-A");
    log.warn("breadcrumb-B");
    const report = buildCrashReport("popup", new Error("x"));
    const body = formatReportBody(report, "cid");
    expect(body).toContain("Breadcrumbs (last");
    expect(body).toContain("breadcrumb-A");
    expect(body).toContain("breadcrumb-B");
    log.clear();
  });

  it("omits the breadcrumb block when there are no entries", () => {
    log.clear();
    const report = buildCrashReport("popup", new Error("x"));
    expect(report.breadcrumbs).toEqual([]);
    const body = formatReportBody(report, "cid");
    expect(body).not.toContain("Breadcrumbs");
  });
});

describe("sendReport", () => {
  it("returns { ok:false, error:'disabled' } and does NOT call the transport when opt-in is off", async () => {
    await loadCrashReportingPref();
    const out = await sendReport(buildCrashReport("popup", new Error("x")));
    expect(out).toEqual({ ok: false, error: "disabled" });
    expect(submitFeedbackMock).not.toHaveBeenCalled();
  });

  it("submits via feedback-transport when opt-in is on", async () => {
    await loadCrashReportingPref();
    await setCrashReportingEnabled(true);
    submitFeedbackMock.mockResolvedValue({ ok: true });

    const report = buildCrashReport("popup", new Error("boom"));
    const out = await sendReport(report);

    expect(out).toEqual({ ok: true });
    expect(submitFeedbackMock).toHaveBeenCalledTimes(1);
    const arg = submitFeedbackMock.mock.calls[0][0];
    expect(arg.subject).toContain("[crash]");
    expect(arg.subject).toContain("popup");
    expect(arg.message).toContain("Error: boom");
    expect(arg.email).toMatch(/^crash\+/);
  });

  it("propagates the transport's ok:false result without throwing", async () => {
    await loadCrashReportingPref();
    await setCrashReportingEnabled(true);
    submitFeedbackMock.mockResolvedValue({
      ok: false,
      error: "Web3Forms 503",
    });

    const out = await sendReport(buildCrashReport("popup", new Error("x")));
    expect(out).toEqual({ ok: false, error: "Web3Forms 503" });
  });

  it("swallows transport errors — telemetry must never crash the wallet", async () => {
    await loadCrashReportingPref();
    await setCrashReportingEnabled(true);
    submitFeedbackMock.mockRejectedValue(new Error("network down"));

    const out = await sendReport(buildCrashReport("popup", new Error("x")));
    expect(out.ok).toBe(false);
    expect(out.error).toBe("network down");
  });
});

describe("removed crash transport", () => {
  it("uses feedback even if a legacy reporting DSN remains in the environment", async () => {
    vi.stubEnv("VITE_SENTRY_DSN", "https://unused.invalid/1");
    await loadCrashReportingPref();
    await setCrashReportingEnabled(true);
    const out = await sendReport(buildCrashReport("popup", new Error("test")));
    expect(out).toEqual({ ok: true });
    expect(submitFeedbackMock).toHaveBeenCalledTimes(1);
  });
});

describe("sendTestEvent", () => {
  it("rejects without calling the transport when opt-in is off", async () => {
    await loadCrashReportingPref();
    const out = await sendTestEvent();
    expect(out).toEqual({ ok: false, error: "disabled" });
    expect(submitFeedbackMock).not.toHaveBeenCalled();
  });

  it("sends a recognizable test report when opt-in is on", async () => {
    await loadCrashReportingPref();
    await setCrashReportingEnabled(true);
    await sendTestEvent();

    const arg = submitFeedbackMock.mock.calls[0][0];
    expect(arg.subject).toContain("test-event");
    expect(arg.message).toContain("opt-in test event");
  });
});

describe("installGlobalErrorListeners", () => {
  it("registers both 'error' and 'unhandledrejection' on the target", () => {
    const addEventListener = vi.fn();
    installGlobalErrorListeners({ addEventListener }, "popup");

    const events = addEventListener.mock.calls.map((c) => c[0]);
    expect(events).toContain("error");
    expect(events).toContain("unhandledrejection");
  });

  it("the 'error' listener short-circuits when opt-in is off (no transport call)", async () => {
    await loadCrashReportingPref();
    const listeners: { onError?: EventListener } = {};
    installGlobalErrorListeners(
      {
        addEventListener: (name: unknown, fn: unknown) => {
          if (name === "error") listeners.onError = fn as EventListener;
        },
      },
      "popup",
    );

    listeners.onError?.({ error: new Error("boom") } as unknown as Event);
    // Give the void-promise from inside the listener a tick to settle.
    await Promise.resolve();
    expect(submitFeedbackMock).not.toHaveBeenCalled();
  });

  it("fires through sendReport when opt-in is on (unhandledrejection path)", async () => {
    await loadCrashReportingPref();
    await setCrashReportingEnabled(true);

    const listeners: { onRejection?: EventListener } = {};
    installGlobalErrorListeners(
      {
        addEventListener: (name: unknown, fn: unknown) => {
          if (name === "unhandledrejection") listeners.onRejection = fn as EventListener;
        },
      },
      "background",
    );

    listeners.onRejection?.({ reason: new Error("background failure") } as unknown as Event);
    // Flush the microtask the listener kicked off.
    await new Promise((r) => setTimeout(r, 0));

    expect(submitFeedbackMock).toHaveBeenCalledTimes(1);
    const arg = submitFeedbackMock.mock.calls[0][0];
    expect(arg.subject).toContain("background");
    expect(arg.message).toContain("Error: background failure");
  });
});
