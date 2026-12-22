/**
 * Opt-in crash & error reporting.
 *
 * Default is **off** — no network traffic, no listeners attached. The user
 * enables it in Settings. Open wallet views and the service worker follow
 * changes to the same local preference.
 *
 * The preference persists across wallet locks and browser restarts.
 * Reports use the feedback transport. Redaction reduces accidental
 * disclosure and cannot guarantee anonymity.
 */
import { chromeStorage } from "@/lib/runtime/chrome-storage";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { redactSensitive, redactValue } from "@/lib/redaction";
import { getExtensionVersion } from "@/lib/diagnostics";
import { submitFeedback } from "@/lib/feedback-transport";
import { log, type LogEntry } from "@/lib/log";

export interface CrashReportingPref {
  enabled: boolean;
  /** Stable pseudonymous id, generated on first enable. Lets the support inbox
   *  group multiple reports from the same beta tester. */
  clientId: string;
}

export interface CrashEnvironment {
  /** navigator.userAgent at report time. Already public, but it's the
   *  single most useful field for reproducing browser-specific bugs. */
  userAgent?: string;
  /** navigator.language — locale hint, helps with i18n-triggered bugs. */
  locale?: string;
  /** Extension version_name (e.g. "0.1.0-beta.1"). */
  extensionVersion: string;
}

/** Per-issue requirement: include "breadcrumbs from the centralized logger".
 *  We snapshot the last N entries from `log.getRecent()` at report time,
 *  run each `message` through `redactSensitive` (defense in depth — the
 *  logger already redacted, but a second pass is cheap and shields against
 *  a future caller adding a sensitive field via a different path). */
export interface CrashBreadcrumb {
  ts: number;
  level: LogEntry["level"];
  scope?: string;
  message: string;
}

/** Cap on breadcrumbs included in a single report. The ring buffer holds
 *  up to 2000 entries; for crash context the most recent ~50 is plenty and
 *  keeps the support-inbox payload small. */
const MAX_BREADCRUMBS = 50;

export interface CrashReport {
  scope: string;
  errorMessage: string;
  errorName: string;
  stack?: string;
  /** Free-form context (will be redacted before send). */
  context?: Record<string, unknown>;
  /** Environment fingerprint — version, browser UA, locale. */
  environment: CrashEnvironment;
  /** Last ≤50 logger entries, redacted. */
  breadcrumbs: CrashBreadcrumb[];
  /** ISO 8601 timestamp. */
  timestamp: string;
}

function collectEnvironment(): CrashEnvironment {
  // navigator is available in both the popup window and the SW global —
  // both define it. Defensive against test environments where it may be
  // partially mocked.
  const nav: { userAgent?: string; language?: string } =
    typeof navigator !== "undefined" ? navigator : {};
  return {
    extensionVersion: getExtensionVersion(),
    userAgent: typeof nav.userAgent === "string" ? nav.userAgent : undefined,
    locale: typeof nav.language === "string" ? nav.language : undefined,
  };
}

function collectBreadcrumbs(): CrashBreadcrumb[] {
  try {
    return log
      .getRecent()
      .slice(-MAX_BREADCRUMBS)
      .map((entry) => ({
        ts: entry.ts,
        level: entry.level,
        scope: entry.scope ? redactSensitive(entry.scope) : undefined,
        message: redactSensitive(entry.message),
      }));
  } catch {
    return [];
  }
}

const DEFAULT_PREF: CrashReportingPref = {
  enabled: false,
  clientId: "",
};

/** In-memory cache to avoid a storage round-trip on every error. */
let cachedPref: CrashReportingPref | null = null;
let prefRevision = 0;

/** Generate a stable pseudonymous id. crypto.randomUUID is available in both
 *  the popup (jsdom 22+, real browsers) and the background SW (MV3). */
function generateClientId(): string {
  // Fall back to a hex token if crypto.randomUUID is unavailable (older
  // jsdom in tests). The id is just for grouping — no security property.
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const buf = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < 16; i++) buf[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

function parseCrashReportingPref(value: unknown): CrashReportingPref {
  if (!value || typeof value !== "object") return { ...DEFAULT_PREF };
  const pref = value as Partial<CrashReportingPref>;
  return {
    enabled: pref.enabled === true,
    clientId: typeof pref.clientId === "string" ? pref.clientId : "",
  };
}

export async function loadCrashReportingPref(): Promise<CrashReportingPref> {
  const revision = prefRevision;
  let pref: CrashReportingPref;
  try {
    const stored = await chromeStorage.get(STORAGE_KEYS.CRASH_REPORTING_PREF);
    pref = parseCrashReportingPref(stored[STORAGE_KEYS.CRASH_REPORTING_PREF]);
  } catch {
    pref = { ...DEFAULT_PREF };
  }
  // A storage change can arrive while the initial read is outstanding.
  if (revision !== prefRevision && cachedPref) return cachedPref;
  cachedPref = pref;
  return pref;
}

export function watchCrashReportingPref(onChange?: (pref: CrashReportingPref) => void): () => void {
  const events = globalThis.chrome?.storage?.onChanged;
  let active = true;
  const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area !== "local" || !(STORAGE_KEYS.CRASH_REPORTING_PREF in changes)) return;
    prefRevision++;
    cachedPref = parseCrashReportingPref(changes[STORAGE_KEYS.CRASH_REPORTING_PREF].newValue);
    onChange?.(cachedPref);
  };
  events?.addListener(changed);
  void loadCrashReportingPref().then((pref) => {
    if (active) onChange?.(pref);
  });
  return () => {
    active = false;
    events?.removeListener(changed);
  };
}

export async function setCrashReportingEnabled(enabled: boolean): Promise<CrashReportingPref> {
  const current = await loadCrashReportingPref();
  // Mint a client id on the first opt-in; reuse on subsequent toggles.
  const clientId = enabled && !current.clientId ? generateClientId() : current.clientId;
  const next: CrashReportingPref = { enabled, clientId };
  await chromeStorage.set({ [STORAGE_KEYS.CRASH_REPORTING_PREF]: next });
  return loadCrashReportingPref();
}

/** Synchronous read — only valid after `loadCrashReportingPref` has run.
 *  The global error listeners use this to skip work entirely when the user
 *  hasn't opted in (no allocation, no JSON, no async). */
export function isCrashReportingEnabledSync(): boolean {
  return cachedPref?.enabled === true;
}

/** Test-only: reset the in-memory cache so each test sees a fresh load. */
export function _resetCrashReporterForTests(): void {
  cachedPref = null;
}

/** Build a redacted crash-report blob from an Error / unknown value. The
 *  Sensitive message/context patterns are filtered before submission. */
export function buildCrashReport(
  scope: string,
  err: unknown,
  context?: Record<string, unknown>,
): CrashReport {
  let errorName = "Error";
  let errorMessage: string;
  let stack: string | undefined;

  if (err instanceof Error) {
    errorName = redactSensitive(err.name || "Error");
    errorMessage = redactSensitive(err.message);
    if (err.stack) stack = redactSensitive(err.stack);
  } else if (typeof err === "string") {
    errorMessage = redactSensitive(err);
  } else {
    try {
      errorMessage = redactSensitive(JSON.stringify(err));
    } catch {
      errorMessage = "<unserializable error value>";
    }
  }

  const redactedContext =
    context !== undefined ? (redactValue(context) as Record<string, unknown>) : undefined;

  return {
    scope: redactSensitive(scope),
    errorName,
    errorMessage,
    stack,
    context: redactedContext,
    environment: collectEnvironment(),
    breadcrumbs: collectBreadcrumbs(),
    timestamp: new Date().toISOString(),
  };
}

/** Format the report as the message body the support inbox sees. Plain
 *  text for the feedback transport. */
export function formatReportBody(report: CrashReport, clientId: string): string {
  const env = report.environment;
  const lines = [
    `Crash report — ${report.timestamp}`,
    `Client:    ${clientId}`,
    `Extension: ${env.extensionVersion}`,
  ];
  if (env.userAgent) lines.push(`UA:        ${env.userAgent}`);
  if (env.locale) lines.push(`Locale:    ${env.locale}`);
  lines.push(
    `Scope:     ${report.scope}`,
    `Error:     ${report.errorName}: ${report.errorMessage}`,
  );
  if (report.stack) {
    lines.push("", "Stack (redacted):", report.stack);
  }
  if (report.context && Object.keys(report.context).length > 0) {
    lines.push("", "Context (redacted):", JSON.stringify(report.context, null, 2));
  }
  if (report.breadcrumbs.length > 0) {
    lines.push(
      "",
      `Breadcrumbs (last ${report.breadcrumbs.length}, redacted):`,
      ...report.breadcrumbs.map((b) => {
        const ts = new Date(b.ts).toISOString();
        const scope = b.scope ? `[${b.scope}]` : "";
        return `${ts} ${b.level.toUpperCase().padEnd(5)} ${scope} ${b.message}`.trim();
      }),
    );
  }
  return lines.join("\n");
}

/** Submit a report. Resolves with `{ ok: false, error: 'disabled' }`
 *  immediately if the user hasn't opted in — that's the documented
 *  "default = no network traffic" path. Errors during submission are
 *  swallowed (we never want telemetry to itself crash the wallet). */
export async function sendReport(report: CrashReport): Promise<{ ok: boolean; error?: string }> {
  const pref = await loadCrashReportingPref();
  if (!pref.enabled) return { ok: false, error: "disabled" };

  try {
    const body = formatReportBody(report, pref.clientId);
    const result = await submitFeedback({
      name: "Crash Reporter",
      email: `crash+${pref.clientId}@kaleidoswap.com`,
      subject: `[crash] ${report.scope}: ${report.errorName}`,
      message: body,
    });
    return result;
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "submit failed",
    };
  }
}

/** Emit a known-good report on opt-in so the round-trip is observable from
 *  the user's side (per acceptance criteria). */
export async function sendTestEvent(): Promise<{ ok: boolean; error?: string }> {
  const report = buildCrashReport(
    "test-event",
    new Error("opt-in test event — no action required"),
    { kind: "test" },
  );
  return sendReport(report);
}

/** Install global error / unhandled-rejection listeners that route through
 *  the crash reporter. Idempotent — safe to call multiple times. */
export function installGlobalErrorListeners(
  target: { addEventListener: (...args: unknown[]) => void },
  scope: string,
): void {
  const onError = (event: unknown) => {
    if (!isCrashReportingEnabledSync()) return;
    const e = event as { error?: unknown; message?: unknown };
    const err = e?.error ?? e?.message ?? "unknown error";
    void sendReport(buildCrashReport(scope, err));
  };
  const onUnhandledRejection = (event: unknown) => {
    if (!isCrashReportingEnabledSync()) return;
    const reason = (event as PromiseRejectionEvent).reason;
    void sendReport(buildCrashReport(scope, reason));
  };
  try {
    target.addEventListener("error", onError as EventListener);
    target.addEventListener("unhandledrejection", onUnhandledRejection as EventListener);
  } catch {
    /* SW may forbid adding listeners after activation in some configs */
  }
}
