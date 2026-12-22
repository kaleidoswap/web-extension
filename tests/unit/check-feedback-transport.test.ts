import { describe, expect, it, afterEach, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  resolveAccessKey,
  runFeedbackTransportCheck,
} from "../../scripts/check-feedback-transport.mjs";

// The guard reads emitted bundles out of `dist/`. Each case stands up a temp
// dir and calls the exported checker directly, so assertions don't depend on
// child-process stdout capture.
const cleanupDirs: string[] = [];

function distWith(files: Record<string, string>): string {
  const dir = mkdtempSync(resolve(tmpdir(), "kswap-feedback-test-"));
  cleanupDirs.push(dir);
  const dist = resolve(dir, "dist");
  mkdirSync(resolve(dist, "chunks"), { recursive: true });
  for (const [name, contents] of Object.entries(files)) {
    writeFileSync(resolve(dist, name), contents);
  }
  return dist;
}

afterEach(() => {
  while (cleanupDirs.length) {
    rmSync(cleanupDirs.pop()!, { recursive: true, force: true });
  }
});

const KEY = "11111111-2222-3333-4444-555555555555";

describe("check-feedback-transport", () => {
  it("passes when a bundle carries the key", () => {
    const distDir = distWith({ "popup.js": `const a="${KEY}";` });
    const result = runFeedbackTransportCheck({ distDir, accessKey: KEY, strict: true });

    expect(result.ok).toBe(true);
    expect(result.transport).toBe("web3forms");
    expect(result.carriers).toEqual(["popup.js"]);
  });

  it("finds the key in nested chunks", () => {
    const distDir = distWith({ "popup.js": "const a=1;", "chunks/vendor.js": `x="${KEY}"` });
    const result = runFeedbackTransportCheck({ distDir, accessKey: KEY, strict: true });

    expect(result.ok).toBe(true);
    expect(result.carriers).toEqual([join("chunks", "vendor.js")]);
  });

  // A sourcemap mentioning the key proves nothing — the shipped bundle is what
  // the popup executes, and maps are not loaded at runtime.
  it("does not accept a sourcemap as the carrier", () => {
    const distDir = distWith({ "popup.js": "const a=1;", "popup.js.map": `{"x":"${KEY}"}` });
    const result = runFeedbackTransportCheck({ distDir, accessKey: KEY, strict: false });

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/rebuild and re-check/);
  });

  // The plumbing failure fails in both modes: the build was handed a key and
  // dropped it, which is a bug regardless of who is building.
  it("fails on a dropped replacement even when not strict", () => {
    const distDir = distWith({ "popup.js": "const a=1;" });
    expect(runFeedbackTransportCheck({ distDir, accessKey: KEY, strict: false }).ok).toBe(false);
  });

  it("reports mailto and passes without a key outside strict mode", () => {
    const distDir = distWith({ "popup.js": "const a=1;" });
    const result = runFeedbackTransportCheck({ distDir, accessKey: "", strict: false });

    expect(result.ok).toBe(true);
    expect(result.transport).toBe("mailto");
  });

  it("fails without a key in strict mode", () => {
    const distDir = distWith({ "popup.js": "const a=1;" });
    const result = runFeedbackTransportCheck({ distDir, accessKey: "", strict: true });

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/mailto/);
  });

  it("reads the key from .env when the environment does not set it", () => {
    // vitest loads the repo's own .env into process.env, and the real variable
    // would win over the fixture — resolveAccessKey prefers the environment.
    vi.stubEnv("VITE_WEB3FORMS_ACCESS_KEY", "");
    const dir = mkdtempSync(resolve(tmpdir(), "kswap-feedback-env-"));
    cleanupDirs.push(dir);
    writeFileSync(resolve(dir, ".env"), `OTHER=1\nVITE_WEB3FORMS_ACCESS_KEY="${KEY}"\n`);

    expect(resolveAccessKey(dir)).toBe(KEY);
    vi.unstubAllEnvs();
  });
});
