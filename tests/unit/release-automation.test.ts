import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { checkReleaseTag } from "../../scripts/check-release-tag.mjs";
import { extractReleaseNotes } from "../../scripts/extract-release-notes.mjs";

// Release automation is only exercised on a tag pipeline, which is the worst
// place to discover it's broken — a bad gate either blocks a release or, worse,
// lets the wrong build ship under the right name. Cover the logic here.

const CHANGELOG = `# Changelog

Preamble text.

## [0.2.0] — 2026-07-27

Second closed beta.

### Added

- A thing.

## [0.1.0] — 2026-05-11

First closed beta.

### Added

- An older thing.
`;

describe("checkReleaseTag", () => {
  const base = {
    tag: "v0.2.0",
    pkgVersion: "0.2.0",
    manifestVersion: "0.2.0",
    changelog: CHANGELOG,
    whatsNew: '{ version: "0.2.0", items: [] }',
  };

  it("passes when tag, package, manifest and changelog all agree", () => {
    const result = checkReleaseTag(base);
    expect(result.ok).toBe(true);
    expect(result.version).toBe("0.2.0");
    expect(result.errors).toEqual([]);
  });

  it("rejects a tag whose version the source tree doesn't carry", () => {
    // The failure this gate exists for: tagging v0.3.0 on a 0.2.0 tree would
    // otherwise produce a 0.2.0 archive published as 0.3.0.
    const result = checkReleaseTag({ ...base, tag: "v0.3.0" });
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('package.json.version "0.2.0"'),
        expect.stringContaining('manifest.json.version "0.2.0"'),
        expect.stringContaining('CHANGELOG.md has no "## [0.3.0]" section'),
      ]),
    );
  });

  it("rejects a final release without its What's new notes", () => {
    const result = checkReleaseTag({ ...base, whatsNew: '{ version: "0.1.0", items: [] }' });
    expect(result.errors).toEqual(['src/lib/whats-new.ts has no entry for "0.2.0"']);
  });

  it("rejects a tag missing the v prefix", () => {
    const result = checkReleaseTag({ ...base, tag: "0.2.0" });
    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain('does not start with "v"');
  });

  it("rejects a missing tag", () => {
    const result = checkReleaseTag({ ...base, tag: undefined });
    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain("no tag given");
  });

  it("compares manifest.version against the numeric part of a pre-release tag", () => {
    // Chrome's manifest.version can't carry "-beta.1", so v0.2.1-beta.1 must
    // still match manifest 0.2.1 — otherwise pre-releases could never be cut.
    const result = checkReleaseTag({
      tag: "v0.2.1-beta.1",
      pkgVersion: "0.2.1-beta.1",
      manifestVersion: "0.2.1",
      changelog: "## [0.2.1-beta.1] — 2026-08-01\n\nNotes.\n",
      whatsNew: "",
    });
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("still catches a package.json that lags the tag on a pre-release", () => {
    const result = checkReleaseTag({
      tag: "v0.2.1-beta.1",
      pkgVersion: "0.2.0",
      manifestVersion: "0.2.1",
      changelog: "## [0.2.1-beta.1] — 2026-08-01\n\nNotes.\n",
      whatsNew: "",
    });
    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain("package.json.version");
  });

  it("does not let a version's dots match other characters in the changelog", () => {
    // Regex-escaping guard: "0.2.0" must not match a "0X2X0" heading.
    const result = checkReleaseTag({
      ...base,
      changelog: "## [0X2X0] — 2026-07-27\n\nNotes.\n",
    });
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(
      expect.arrayContaining([expect.stringContaining('has no "## [0.2.0]" section')]),
    );
  });
});

describe("extractReleaseNotes", () => {
  it("returns only the requested version's body", () => {
    const result = extractReleaseNotes(CHANGELOG, "v0.2.0");
    expect(result.ok).toBe(true);
    expect(result.body).toContain("Second closed beta.");
    // Must stop at the next version heading — leaking the previous release's
    // notes onto the release page is the bug this guards.
    expect(result.body).not.toContain("First closed beta.");
    expect(result.body).not.toContain("An older thing.");
  });

  it("strips the version heading itself", () => {
    const result = extractReleaseNotes(CHANGELOG, "v0.2.0");
    expect(result.body?.startsWith("## [")).toBe(false);
  });

  it("reads the last section to end-of-file", () => {
    const result = extractReleaseNotes(CHANGELOG, "v0.1.0");
    expect(result.ok).toBe(true);
    expect(result.body).toContain("An older thing.");
  });

  it("accepts a version with or without the v prefix", () => {
    expect(extractReleaseNotes(CHANGELOG, "0.2.0").body).toBe(
      extractReleaseNotes(CHANGELOG, "v0.2.0").body,
    );
  });

  it("fails on an unknown version instead of writing empty notes", () => {
    const result = extractReleaseNotes(CHANGELOG, "v9.9.9");
    expect(result.ok).toBe(false);
    expect(result.error).toContain('no "## [9.9.9]" section');
  });

  it("fails on a heading with no body", () => {
    const result = extractReleaseNotes("## [0.3.0]\n\n## [0.2.0]\n\nReal notes.\n", "v0.3.0");
    expect(result.ok).toBe(false);
    expect(result.error).toContain("is empty");
  });

  it("fails on a missing tag", () => {
    const result = extractReleaseNotes(CHANGELOG, undefined);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("no tag given");
  });
});

describe("the real CHANGELOG", () => {
  const changelog = readFileSync(resolve(__dirname, "../../CHANGELOG.md"), "utf8");
  const pkg = JSON.parse(readFileSync(resolve(__dirname, "../../package.json"), "utf8"));

  it("has an entry for the current package version, so it is always taggable", () => {
    const result = extractReleaseNotes(changelog, `v${pkg.version}`);
    expect(result.ok).toBe(true);
    expect(result.body?.length).toBeGreaterThan(0);
  });

  it("lists the current release first and preserves the first stable release", () => {
    const versions = [...changelog.matchAll(/^## \[([^\]]+)\]/gm)]
      .map((m) => m[1])
      .filter((version) => version !== "Unreleased");
    expect(versions[0]).toBe(pkg.version);
    expect(versions).toContain("1.0.0");
    expect(versions).toContain("1.0.1");
    expect(versions).toContain("1.0.2");
    expect(versions).toContain("1.0.3");
    expect(new Set(versions).size).toBe(versions.length);
  });
});
