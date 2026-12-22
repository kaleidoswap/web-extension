// @vitest-environment jsdom
//
// End-to-end exercise of the diagnostics export (ClickUp 86cb2fwk4), through
// the real Send Feedback screen.
//
// Submission is deliberately left out — the transport has its own spec, and
// crash+<clientId>@kaleidoswap.com is still unconfigured — so this covers the
// whole feature EXCEPT the send: real logger, real redaction, real
// blob construction, real component, real click. The transport is mocked out
// rather than stubbed loosely, so a regression that starts uploading on render
// would fail here instead of quietly reaching a dead endpoint.
//
// What it proves that the unit tests cannot: that the button a user actually
// presses produces the bytes we think it does.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Resolves keys against the real English catalog rather than a table of
// literals: the assertions below match on the strings a user sees, and a copy
// change in `en.ts` should move them, not silently pass against a stale stub.
// `initReactI18next` must be exported too — `@/i18n` calls `.use()` at load.
vi.mock("react-i18next", async () => {
  const { en } = await import("@/i18n/locales/en");
  return {
    initReactI18next: { type: "3rdParty", init: () => {} },
    useTranslation: () => ({
      t: (key: string) =>
        key
          .split(".")
          .reduce<unknown>(
            (node, part) =>
              typeof node === "object" && node !== null
                ? (node as Record<string, unknown>)[part]
                : undefined,
            en,
          ) ?? key,
    }),
  };
});

const harness = vi.hoisted(() => ({
  submitFeedback: vi.fn(),
  loadCrashReportingPref: vi.fn(),
  /** Every (content, filename) pair handed to downloadDiagnostics. */
  downloads: [] as Array<{ filename: string; body: string }>,
}));

// Recorded at the boundary, then delegated to the real implementation so the
// anchor/blob/revoke mechanics still execute. Reading the bytes back out of a
// jsdom Blob is unreliable across versions, and those mechanics already have
// direct behavioural coverage in diagnostics.test.ts — what this file needs is
// the CONTENT the component chose to export, and the filename it chose.
vi.mock("@/lib/diagnostics", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/diagnostics")>();
  return {
    ...actual,
    downloadDiagnostics: (body: string, filename: string) => {
      harness.downloads.push({ body, filename });
      return actual.downloadDiagnostics(body, filename);
    },
  };
});

// Mocked so nothing leaves the test, and so an accidental auto-submit is
// visible as a call rather than a silent network failure.
vi.mock("@/lib/feedback-transport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/feedback-transport")>()),
  submitFeedback: harness.submitFeedback,
  getActiveTransport: () => "mailto" as const,
}));

vi.mock("@/lib/crash-reporter", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/crash-reporter")>()),
  loadCrashReportingPref: harness.loadCrashReportingPref,
  watchCrashReportingPref: (onChange: (pref: { enabled: boolean; clientId: string }) => void) => {
    void harness.loadCrashReportingPref().then(onChange);
    return () => {};
  },
}));

// The Zustand slice drags module-level side effects into the suite and has
// corrupted shared chrome-mock state before (see feedback-diagnostics-coverage),
// so the store is replaced with a selector over a fixed snapshot.
vi.mock("@/store/wallet-store", () => {
  const snapshot = {
    setCurrentView: () => {},
    protocols: { rgbL1: "connected", spark: "error" },
    walletStatus: "unlocked",
  };
  return {
    useWalletStore: (selector: (s: typeof snapshot) => unknown) => selector(snapshot),
  };
});

import { SendFeedback } from "@/components/settings/SendFeedback";
import { log } from "@/lib/log";

// kaleido-ui's ScrollArea observes its viewport on mount, and jsdom ships no
// ResizeObserver. A no-op is sufficient: nothing here asserts on layout.
class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= NoopResizeObserver;

let root: Root | null = null;
let savedCreate: unknown;
let savedRevoke: unknown;

const downloads = harness.downloads;

/**
 * jsdom implements neither createObjectURL nor a real download. Stub both so
 * the real downloadDiagnostics can run to completion without touching them.
 */
function stubObjectUrls() {
  savedCreate = (URL as unknown as { createObjectURL?: unknown }).createObjectURL;
  savedRevoke = (URL as unknown as { revokeObjectURL?: unknown }).revokeObjectURL;
  (URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = () => "blob:stub";
  (URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = () => {};

  // The anchor is still created, given its href and download name, appended,
  // clicked and removed — only the browser's own navigation is suppressed,
  // which jsdom does not implement and which is not ours to test. The anchor
  // mechanics themselves are asserted directly in diagnostics.test.ts.
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
}

async function render() {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(createElement(SendFeedback));
    await Promise.resolve();
  });
  // The async cross-context blob replaces the sync one after mount.
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function buttonByText(text: string): HTMLButtonElement {
  const match = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
  if (!(match instanceof HTMLButtonElement)) throw new Error(`no button containing "${text}"`);
  return match;
}

async function clickDownload() {
  await act(async () => {
    buttonByText("Download diagnostics").click();
    await Promise.resolve();
  });
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  log.clear();
  harness.submitFeedback.mockResolvedValue({ ok: true });
  harness.loadCrashReportingPref.mockResolvedValue({ enabled: false, clientId: "" });
  harness.downloads.length = 0;
  stubObjectUrls();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "debug").mockImplementation(() => {});
});

afterEach(async () => {
  if (root) {
    const current = root;
    await act(async () => {
      current.unmount();
    });
    root = null;
  }
  document.body.innerHTML = "";
  (URL as unknown as { createObjectURL?: unknown }).createObjectURL = savedCreate;
  (URL as unknown as { revokeObjectURL?: unknown }).revokeObjectURL = savedRevoke;
  log.clear();
  vi.restoreAllMocks();
});

describe("Send Feedback — the download a user actually gets", () => {
  it("produces a report with the correlation id, named after it", async () => {
    log.scope("RGB").info("send begin");
    await render();
    await clickDownload();

    expect(downloads).toHaveLength(1);
    const { filename, body } = downloads[0];

    expect(filename).toMatch(/^kaleidoswap-diagnostics-[0-9a-f-]{16,}\.txt$/);
    expect(body).toContain("KaleidoSwap diagnostics export");
    expect(body).toMatch(/Report:\s+\S+/);

    // The filename's id and the id inside the file must be the same one, or a
    // support thread cannot be tied to a single export.
    const idInName = filename.replace("kaleidoswap-diagnostics-", "").replace(".txt", "");
    expect(body).toContain(idInName);
  });

  it("omits the client line while crash reporting is off", async () => {
    await render();
    await clickDownload();
    expect(downloads[0].body).not.toContain("Client:");
  });

  it("includes the client line once the user has opted in", async () => {
    harness.loadCrashReportingPref.mockResolvedValue({
      enabled: true,
      clientId: "client-abc-123",
    });
    await render();
    await clickDownload();

    // This is the only link between a support email and that wallet's crash
    // reports. Its destination is not configured yet, but the id must be
    // present now or the reports are unjoinable retrospectively.
    expect(downloads[0].body).toContain("Client:       client-abc-123");
  });

  it("tags each entry with the realm that produced it", async () => {
    log.scope("Withdraw").warn("retry gated");
    await render();
    await clickDownload();
    expect(downloads[0].body).toMatch(/<(background|popup|confirmation|content|page)>/);
  });

  it("redacts a seed phrase and an NWC URI before they reach the file", async () => {
    // Through the real logger and real redaction — the path a genuine leak
    // would take.
    log.info("restoring wallet", {
      mnemonic:
        "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    });
    log.info(
      "connecting nostr+walletconnect://b889ff5b1513b641e2a139f661a661364979c5beee91842f8f0ef42ab558e9d4?relay=wss%3A%2F%2Frelay.example&secret=deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
    );
    await render();
    await clickDownload();

    const { body } = downloads[0];
    expect(body).not.toContain("abandon abandon");
    expect(body).not.toContain("deadbeefdeadbeef");
    expect(body).not.toContain("b889ff5b1513b641");
    expect(body).toContain("<REDACTED>");
  });

  it("shows the same text in the preview that it writes to the file", async () => {
    log.scope("RGB").info("preview parity check");
    await render();

    // Diagnostics are opt-in; the preview only exists once the box is ticked.
    await act(async () => {
      document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
      await Promise.resolve();
    });
    await act(async () => {
      buttonByText("Preview").click();
      await Promise.resolve();
    });
    const preview = document.querySelector("pre")?.textContent ?? "";
    expect(preview).toContain("KaleidoSwap diagnostics export");

    await clickDownload();
    expect(downloads[0].body).toBe(preview);
  });

  it("leaves diagnostics out of a report until the user opts in", async () => {
    await render();
    expect(document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(false);
  });

  it("uploads nothing on render or on download", async () => {
    await render();
    await clickDownload();
    // The ticket's fourth criterion. Downloading is a local operation; only a
    // deliberate press of the send button may transmit anything.
    expect(harness.submitFeedback).not.toHaveBeenCalled();
  });
});
