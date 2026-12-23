/**
 * Diagnostics export for the in-extension feedback flow.
 *
 * Pulls the in-memory log ring buffer (see `lib/log.ts`), redacts patterns
 * that could leak funds-controlling material, and produces a plain-text blob
 * the user can attach to a support email or download as a file.
 *
 * No network calls — the user is the transport.
 */

import { log, type LogEntry } from "@/lib/log";
import { redactSensitive } from "@/lib/redaction";
import {
  formatRgbL1Snapshot,
  readRgbL1Snapshot,
  type RgbL1Snapshot,
} from "@/lib/rgb-l1-diagnostics";

export { redactSensitive };

const MAX_LOG_LINES = 2000;
const MAX_ERROR_SUMMARY_LINES = 40;

export type DiagnosticAccountFilter = "all" | "rgb" | "spark" | "arkade" | "liquid" | "lightning";

export const DIAGNOSTIC_ACCOUNT_OPTIONS: ReadonlyArray<{
  id: DiagnosticAccountFilter;
  label: string;
}> = [
  { id: "all", label: "All / General" },
  { id: "rgb", label: "Bitcoin / RGB" },
  { id: "spark", label: "Spark" },
  { id: "arkade", label: "Arkade" },
  { id: "liquid", label: "Liquid" },
  { id: "lightning", label: "Lightning" },
];

const ACCOUNT_LOG_PATTERNS: Record<Exclude<DiagnosticAccountFilter, "all">, RegExp> = {
  rgb: /\b(rgb|rgb[-_]?l1|rgb[-_]?ln|utxo|vss|consignment|blind|witness|esplora|onchain)\b/i,
  spark: /\b(spark|flashnet|btkn|orchestra|deposit.?sweep)\b/i,
  arkade: /\b(arkade|ark|vtxo|intents|boarding|offboard|round|batch|maker)\b/i,
  liquid: /\b(liquid|lwk|l-btc|lbtc|waterfalls|boltz|unblind)\b/i,
  lightning: /\b(lightning|bolt11|bolt12|lnurl|nwc|rln|lnd|webln|channel|invoice)\b/i,
};

export type DiagnosticAccountId = Exclude<DiagnosticAccountFilter, "all">;

/** The accounts a context names, whether it used the multi-select or the older single one. */
export function diagnosticAccounts(
  ctx: Pick<DiagnosticsContext, "selectedAccount" | "selectedAccounts">,
): DiagnosticAccountId[] {
  const picked = ctx.selectedAccounts ?? (ctx.selectedAccount ? [ctx.selectedAccount] : []);
  return [...new Set(picked.filter((id): id is DiagnosticAccountId => id !== "all"))];
}

export function diagnosticAccountLabel(id: DiagnosticAccountFilter): string {
  return DIAGNOSTIC_ACCOUNT_OPTIONS.find((opt) => opt.id === id)?.label ?? id;
}

function matchesDiagnosticAccounts(entry: LogEntry, accounts: DiagnosticAccountId[]): boolean {
  if (accounts.length === 0) return true;
  if (entry.level === "error" || entry.level === "warn") return true;
  const text = `${entry.scope ?? ""} ${entry.message}`;
  return accounts.some((id) => ACCOUNT_LOG_PATTERNS[id].test(text));
}

function formatLogEntry(entry: LogEntry): string {
  const ts = new Date(entry.ts).toISOString();
  const context = entry.context ? `<${redactSensitive(entry.context)}>` : "";
  const scope = entry.scope ? `[${redactSensitive(entry.scope)}]` : "";
  const message = redactSensitive(entry.message);
  // Join only the parts that exist: an entry persisted before the realm field
  // existed has no tag, and interpolating it blind left a doubled space that
  // shifted the column for those lines only.
  return [ts, entry.level.toUpperCase().padEnd(5), context, scope, message]
    .filter(Boolean)
    .join(" ");
}

/**
 * Id shared by the diagnostics the user attaches and the copy they download,
 * so a support thread can be tied to one export.
 *
 * Not a security value — grouping only; mirrors `generateClientId` in
 * `crash-reporter.ts` so both survive a realm without `crypto.randomUUID`.
 */
export function generateReportId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const buf = new Uint8Array(8);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < 8; i++) buf[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

export interface DiagnosticsContext {
  /** Extension version_name from manifest. */
  version: string;
  /** navigator.userAgent at export time. */
  userAgent: string;
  /** Per-protocol connection status, e.g. { spark: "connected", ... }. */
  protocols: Record<string, string>;
  /** Whether the wallet is currently locked. */
  walletStatus: string;
  /** Per-export id, so an emailed report and a downloaded file can be paired. */
  reportId?: string;
  /**
   * Anonymous crash-reporting client id, when the user has crash reporting on.
   * Crash reports already carry it (`formatReportBody`), so including it here
   * is what lets a support email be matched to that user's crash reports.
   * Absent when crash reporting is off — there is no id to include.
   */
  clientId?: string;
  /** Account/network the user selected as the area where the issue happened. */
  selectedAccount?: DiagnosticAccountFilter;
  /** Several areas at once; wins over `selectedAccount`. Empty or absent means all. */
  selectedAccounts?: DiagnosticAccountId[];
  /** Per-account configured network (e.g. { RGB_L1: "mainnet", SPARK: "mainnet" }). */
  accountNetworks?: Record<string, string>;
}

const REPORT_TITLE = "KaleidoSwap diagnostics export";

/** Label the same export that the user previewed, using their current consent. */
export function withDiagnosticsClient(blob: string, clientId?: string): string {
  if (!clientId) return blob;
  return blob.replace(REPORT_TITLE, () => `${REPORT_TITLE}\nClient:       ${clientId}`);
}

export function formatDiagnosticsBlob(
  ctx: DiagnosticsContext,
  entries: LogEntry[],
  rgbL1Snapshot?: RgbL1Snapshot,
): string {
  const accounts = diagnosticAccounts(ctx);
  const filtered =
    accounts.length === 0
      ? entries
      : entries.filter((entry) => matchesDiagnosticAccounts(entry, accounts));
  const recent = filtered.slice(-MAX_LOG_LINES);
  const errorsAndWarnings = recent
    .filter((entry) => entry.level === "error" || entry.level === "warn")
    .slice(-MAX_ERROR_SUMMARY_LINES);

  const selectedLabel =
    accounts.length > 0
      ? accounts.map(diagnosticAccountLabel).join(", ")
      : ctx.selectedAccount !== undefined || ctx.selectedAccounts !== undefined
        ? diagnosticAccountLabel("all")
        : null;

  const headerLines = [
    REPORT_TITLE,
    `Generated:    ${new Date().toISOString()}`,
    ...(ctx.reportId ? [`Report:       ${ctx.reportId}`] : []),
    `Extension:    ${ctx.version}`,
    `User-Agent:   ${ctx.userAgent}`,
    `Wallet:       ${ctx.walletStatus}`,
    ...(selectedLabel ? [`Issue area:   ${selectedLabel}`] : []),
    `Protocols:    ${Object.entries(ctx.protocols)
      .map(([k, v]) => `${k}=${v}`)
      .join(", ")}`,
    ...(ctx.accountNetworks && Object.keys(ctx.accountNetworks).length > 0
      ? [
          `Networks:     ${Object.entries(ctx.accountNetworks)
            .map(([k, v]) => `${k}=${v}`)
            .join(", ")}`,
        ]
      : []),
  ];

  const errorBlock =
    errorsAndWarnings.length > 0
      ? [
          "",
          `Recent errors & warnings (last ${errorsAndWarnings.length}, redacted):`,
          "----------------------------------------------------------------",
          errorsAndWarnings.map(formatLogEntry).join("\n"),
        ]
      : [];

  const logHeading =
    accounts.length === 0
      ? `Recent log entries (last ${recent.length}, redacted):`
      : `Recent log entries for ${selectedLabel} + errors (last ${recent.length}, redacted):`;

  const includeRgbSnapshot = accounts.length === 0 || accounts.includes("rgb");

  const header = [
    ...headerLines,
    ...errorBlock,
    ...(includeRgbSnapshot ? formatRgbL1Snapshot(rgbL1Snapshot) : []),
    "",
    logHeading,
    "----------------------------------------------------------------",
  ].join("\n");

  const body = recent.map(formatLogEntry).join("\n");

  return withDiagnosticsClient(`${header}\n${body}\n`, ctx.clientId);
}

export function buildDiagnosticsBlob(ctx: DiagnosticsContext): string {
  return formatDiagnosticsBlob(ctx, log.getRecent());
}

export async function buildDiagnosticsBlobAsync(ctx: DiagnosticsContext): Promise<string> {
  const [entries, rgbL1Snapshot] = await Promise.all([
    log.getRecentPersisted(),
    readRgbL1Snapshot(),
  ]);
  return formatDiagnosticsBlob(ctx, entries, rgbL1Snapshot);
}

export function downloadDiagnostics(blob: string, filename: string): void {
  const url = URL.createObjectURL(new Blob([blob], { type: "text/plain;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Short commit the bundle was built from, or "local" outside CI.
 *
 * `getExtensionVersion()` cannot identify a build: every build off a branch
 * reports the same `version_name`, so "0.2.0" could be the released zip or any
 * intermediate dev build. Pair the two whenever a version is shown or reported.
 */
export function getBuildSha(): string {
  try {
    return process.env.VITE_BUILD_SHA || "local";
  } catch {
    return "local";
  }
}

/** Version and build together, e.g. `0.2.0 (a1b2c3d)` — the form to display. */
export function getVersionLabel(): string {
  const sha = getBuildSha();
  const version = getExtensionVersion();
  return sha && sha !== "local" ? `${version} (${sha})` : version;
}

export function getExtensionVersion(): string {
  try {
    const manifest = chrome?.runtime?.getManifest?.();
    return manifest?.version_name ?? manifest?.version ?? "unknown";
  } catch {
    return "unknown";
  }
}
