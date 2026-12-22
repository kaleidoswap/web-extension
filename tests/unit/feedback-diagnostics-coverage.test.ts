import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Imported from the types module, NOT the store slice: pulling a Zustand slice
// into a unit test drags its module-level side effects along and corrupted
// shared chrome-mock state for whichever test file ran alongside it.
import { DEFAULT_PROTOCOL_STATUSES } from "@/lib/wallet/state";
import { buildDiagnosticsBlob } from "@/lib/diagnostics";
import { en } from "@/i18n/locales/en";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// A beta exists to produce signal. The feedback form used to forward only
// spark/arkade/rgb, so a Liquid or RGB-L1 report arrived without saying whether
// that account was even connected — and those are the two newest accounts, the
// ones most likely to be reported against.

describe("feedback diagnostics protocol coverage", () => {
  it("the store tracks all six accounts", () => {
    // If an account is added here it must reach diagnostics too; the spread in
    // SendFeedback is what makes that automatic.
    expect(Object.keys(DEFAULT_PROTOCOL_STATUSES).sort()).toEqual([
      "arkade",
      "bark",
      "liquid",
      "rgb",
      "rgbL1",
      "spark",
    ]);
  });

  it("every tracked account appears in the diagnostics blob", () => {
    const blob = buildDiagnosticsBlob({
      version: "0.2.0 (abc1234)",
      userAgent: "test-agent",
      walletStatus: "unlocked",
      protocols: { ...DEFAULT_PROTOCOL_STATUSES },
    });

    for (const account of Object.keys(DEFAULT_PROTOCOL_STATUSES)) {
      expect(blob, `account ${account} missing from diagnostics`).toContain(account);
    }
  });

  it("SendFeedback spreads the store map rather than hand-listing accounts", () => {
    // Guard the shape, not just today's output: a hand-written list is what
    // dropped Liquid and RGB-L1 in the first place.
    const source = readFileSync(
      resolve(repoRoot, "src/components/settings/SendFeedback.tsx"),
      "utf8",
    );
    expect(source).toContain("...DEFAULT_PROTOCOL_STATUSES");
    expect(source).not.toMatch(/protocols:\s*\{\s*spark:/);
  });

  it("SendFeedback reports the build, not just the version", () => {
    // "0.2.0" alone cannot identify a build, so a report can't be tied to one.
    const source = readFileSync(
      resolve(repoRoot, "src/components/settings/SendFeedback.tsx"),
      "utf8",
    );
    expect(source).toContain("getVersionLabel()");
  });
});

describe("popup crash reporting", () => {
  // The service worker reported its unhandled rejections; the popup reported
  // nothing, so the crashes a user actually sees never reached us.
  const main = readFileSync(resolve(repoRoot, "src/main.tsx"), "utf8");

  it("hooks both React 19 root error callbacks", () => {
    // onCaughtError covers errors an ErrorBoundary handles (the error screen the
    // user sees); onUncaughtError covers those no boundary catches.
    expect(main).toContain("onCaughtError");
    expect(main).toContain("onUncaughtError");
  });

  it("also reports popup async failures", () => {
    expect(main).toContain("unhandledrejection");
  });

  it("stays opt-in and never blocks a render", () => {
    expect(main).toContain("isCrashReportingEnabledSync");
    expect(main).toContain("watchCrashReportingPref");
  });
});

// The download button's wiring is asserted against source text because the
// unit suite runs on `environment: 'node'` with no DOM and no
// @testing-library/react — the component cannot be rendered here. What the
// export actually DOES is covered behaviourally by `downloadDiagnostics` in
// diagnostics.test.ts; this pair is the substitute for a render test, and the
// weaker half is deliberately narrow: it only pins the wiring, so it must not
// be read as evidence that the button works.
describe("user-controlled diagnostics export", () => {
  it("wires the download button to the same blob shown in the preview", () => {
    const source = readFileSync(
      resolve(repoRoot, "src/components/settings/SendFeedback.tsx"),
      "utf8",
    );

    // Same `diagnosticsBlob` the preview renders — not a freshly built one,
    // which could differ from what the user just read.
    expect(source).toContain("downloadDiagnostics(diagnosticsBlob,");
    expect(source).toContain("onClick={handleDownloadDiagnostics}");
    expect(source).toContain('t("feedback.download")');
    expect(en.feedback.download).toBe("Download diagnostics");
  });

  it("names the downloaded file after the report id", () => {
    const source = readFileSync(
      resolve(repoRoot, "src/components/settings/SendFeedback.tsx"),
      "utf8",
    );
    expect(source).toContain("kaleidoswap-diagnostics-${reportId}.txt");
  });

  it("only borrows the crash-reporting client id when the user enabled it", () => {
    const source = readFileSync(
      resolve(repoRoot, "src/components/settings/SendFeedback.tsx"),
      "utf8",
    );
    // Guard against a regression that would mint or attach an id for a user
    // who never opted into crash reporting.
    expect(source).toContain("crashPref?.enabled ? crashPref.clientId : undefined");
    expect(source).not.toContain("generateClientId");
  });

  it("does not claim the 30 KB trim applies to the downloaded file", () => {
    // The cap lives in the transport, so it bounds the attached copy only.
    // The old copy said "Trimmed to the most recent 30 KB" next to a button
    // that downloads the untrimmed export.
    expect(en.feedback.diagnosticsDescription).toContain(
      "The attached copy is trimmed to the most recent 30 KB",
    );
    expect(en.feedback.diagnosticsDescription).not.toMatch(
      /end of your message\. Trimmed to the most recent 30 KB\./,
    );
  });
});
