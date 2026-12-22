// @vitest-environment jsdom
//
// Regression test for the intermittent playground failure.
//
// `dev/provider-playground.html` is a dev tool, but its flakiness cost real
// debugging time, and the cause was a timing assumption that is cheap to pin
// down: providers are installed by an asynchronously-loaded page script, so the
// page can run either before or after `window.rgb` exists.
//
// The old code checked once immediately and once more 300ms later, and its
// ready-event listeners only logged. Any inject slower than 300ms left the
// pills dark for good. The second test below is that exact ordering, and fails
// against the old implementation.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const html = readFileSync(resolve(repoRoot, "dev/provider-playground.html"), "utf8");

/** The single inline <script> that drives the page. */
const pageScript = (() => {
  const blocks = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  if (blocks.length === 0) throw new Error("playground has no inline script");
  return blocks.reduce((a, b) => (a.length >= b.length ? a : b));
})();

/** Everything inside <body>, so the ids the script reaches for exist. */
const bodyMarkup = (() => {
  const match = html.match(/<body[^>]*>([\s\S]*)<\/body>/);
  if (!match) throw new Error("playground has no body");
  return match[1].replace(/<script[^>]*>[\s\S]*?<\/script>/g, "");
})();

function loadPage() {
  document.body.innerHTML = bodyMarkup;
  // Indirect eval keeps the script's top-level declarations off this module's
  // scope, so it can be loaded fresh in every test.
  (0, eval)(pageScript);
}

function pillFor(name: string): Element | undefined {
  return [...document.querySelectorAll("#pills .pill")].find((p) =>
    p.textContent?.includes(`window.${name}`),
  );
}

function isLit(name: string): boolean {
  return pillFor(name)?.className.includes("on") ?? false;
}

/** A stand-in for the injected provider — only presence matters here. */
function installRgbProvider() {
  Object.defineProperty(window, "rgb", {
    value: { enable: () => Promise.resolve() },
    configurable: true,
    writable: false,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  document.body.innerHTML = "";
  Reflect.deleteProperty(window, "rgb");
  vi.restoreAllMocks();
});

describe("playground provider detection", () => {
  it("lights the pill when the provider is already installed", () => {
    // The lucky ordering: inject won the race, so the immediate check sees it.
    installRgbProvider();
    loadPage();
    expect(isLit("rgb")).toBe(true);
  });

  it("lights the pill when the provider arrives after the page, on the ready event", () => {
    // The failing ordering. No provider at load, and the event lands later than
    // the old 300ms re-check would have tolerated.
    loadPage();
    expect(isLit("rgb")).toBe(false);

    vi.advanceTimersByTime(3000);
    installRgbProvider();
    window.dispatchEvent(new CustomEvent("rgb:ready", { detail: { version: "1.0.0" } }));

    expect(isLit("rgb")).toBe(true);
  });

  it("still lights the pill if no ready event ever fires", () => {
    // Backstop: covers a failed inject that later succeeds, or a rename of the
    // event names, without relying on any event at all.
    loadPage();
    expect(isLit("rgb")).toBe(false);

    installRgbProvider();
    vi.advanceTimersByTime(500);

    expect(isLit("rgb")).toBe(true);
  });

  it("stops polling once the provider is found", () => {
    const clearSpy = vi.spyOn(globalThis, "clearInterval");
    loadPage();
    installRgbProvider();
    vi.advanceTimersByTime(500);
    expect(clearSpy).toHaveBeenCalled();
  });

  it("gives up rather than polling forever when nothing is injected", () => {
    const clearSpy = vi.spyOn(globalThis, "clearInterval");
    loadPage();
    // ~10s of backstop attempts with no provider.
    vi.advanceTimersByTime(11_000);
    expect(clearSpy).toHaveBeenCalled();
    expect(isLit("rgb")).toBe(false);
  });

  it("reports the real cause when a button is pressed too early", () => {
    loadPage();
    const button = [...document.querySelectorAll("button")].find(
      (b) => b.dataset.call === "rgb.enable",
    );
    expect(button).toBeDefined();

    button?.click();

    // Without requireProvider this surfaced as "Cannot read properties of
    // undefined (reading 'enable')", which reads like a broken provider rather
    // than a page that is merely early.
    const logText = document.querySelector("#log")?.textContent ?? "";
    expect(logText).toContain("not injected yet");
    expect(logText).not.toContain("Cannot read properties of undefined");
  });
});
