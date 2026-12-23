#!/usr/bin/env node
/**
 * Release gate: the tag being built must match the version in the source tree,
 * and that version must have a CHANGELOG entry. A final release also needs its
 * notes in src/lib/whats-new.ts, which the extension shows after an update.
 *
 * Reads the tag from CI_COMMIT_TAG or the first CLI argument.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Escape a version string for safe use inside a RegExp. */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Pure checker — returns `{ ok, errors, version }` rather than exiting, so it
 * can be unit-tested without spawning a process.
 */
export function checkReleaseTag({ tag, pkgVersion, manifestVersion, changelog, whatsNew }) {
  if (!tag) {
    return {
      ok: false,
      version: null,
      errors: ["no tag given (set CI_COMMIT_TAG or pass one as an argument)"],
    };
  }

  // Tags are `v<version>` — `v0.2.0`, `v0.2.1-beta.1`.
  const match = /^v(.+)$/.exec(tag);
  if (!match) {
    return {
      ok: false,
      version: null,
      errors: [`tag "${tag}" does not start with "v" (expected e.g. "v0.2.0")`],
    };
  }
  const version = match[1];
  const errors = [];

  if (pkgVersion !== version) {
    errors.push(`package.json.version "${pkgVersion}" does not match tag version "${version}"`);
  }

  // manifest.version is the Chrome dotted-quad and cannot carry a pre-release
  // suffix, so compare it against the numeric part only. version_name carries
  // the full version and is already checked against package.json by
  // check-version-parity.mjs.
  const numericVersion = version.split("-")[0];
  if (manifestVersion !== numericVersion) {
    errors.push(
      `manifest.json.version "${manifestVersion}" does not match tag version "${numericVersion}"`,
    );
  }

  // A missing heading would produce empty release notes.
  if (!new RegExp(`^## \\[${escapeRegExp(version)}\\]`, "m").test(changelog ?? "")) {
    errors.push(`CHANGELOG.md has no "## [${version}]" section`);
  }

  if (!version.includes("-") && !(whatsNew ?? "").includes(`version: "${version}"`)) {
    errors.push(`src/lib/whats-new.ts has no entry for "${version}"`);
  }

  return { ok: errors.length === 0, version, errors };
}

export function runReleaseTagCheck(
  tag = process.env.CI_COMMIT_TAG || process.argv[2],
  root = repoRoot,
) {
  const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
  const manifest = JSON.parse(readFileSync(resolve(root, "manifest.json"), "utf8"));
  const changelog = readFileSync(resolve(root, "CHANGELOG.md"), "utf8");
  const whatsNew = readFileSync(resolve(root, "src/lib/whats-new.ts"), "utf8");

  const result = checkReleaseTag({
    tag,
    pkgVersion: pkg.version,
    manifestVersion: manifest.version,
    changelog,
    whatsNew,
  });

  return { ...result, pkgVersion: pkg.version, manifestVersion: manifest.version, tag };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = runReleaseTagCheck();

  if (!result.ok) {
    console.error(`Release tag check failed${result.tag ? ` for "${result.tag}"` : ""}:`);
    for (const err of result.errors) console.error(`  - ${err}`);
    console.error("\n  Bump package.json + manifest.json (version and version_name) and add a");
    console.error("  CHANGELOG entry and a src/lib/whats-new.ts entry before tagging.");
    process.exit(1);
  }

  console.log(
    `Release tag OK: ${result.tag} matches package ${result.pkgVersion} / manifest ${result.manifestVersion}, CHANGELOG entry present.`,
  );
}
