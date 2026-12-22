#!/usr/bin/env node
/**
 * Extract the selected CHANGELOG section for the release description.
 *
 * Usage: node scripts/extract-release-notes.mjs [tag] [outfile]
 *        tag defaults to CI_COMMIT_TAG, outfile to release-notes.md
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Pull the body of a single `## [version]` section out of a changelog.
 * Returns `{ ok, body, error }` rather than exiting, so it can be unit-tested.
 */
export function extractReleaseNotes(changelog, tag) {
  if (!tag) {
    return {
      ok: false,
      body: null,
      error: "no tag given (set CI_COMMIT_TAG or pass one as an argument)",
    };
  }

  const version = tag.replace(/^v/, "");
  const heading = `## [${version}]`;
  const lines = changelog.split("\n");
  const start = lines.findIndex((line) => line.startsWith(heading));

  if (start === -1) {
    return { ok: false, body: null, error: `CHANGELOG.md has no "${heading}" section.` };
  }

  // Run to the next version heading, or the end of the file for the newest entry.
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i].startsWith("## [")) {
      end = i;
      break;
    }
  }

  // The release page already displays the version.
  const body = lines
    .slice(start + 1, end)
    .join("\n")
    .trim();

  if (!body) {
    return { ok: false, body: null, error: `The "${heading}" section is empty.` };
  }

  return { ok: true, body, error: null };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const tag = process.env.CI_COMMIT_TAG || process.argv[2];
  const outFile = process.argv[3] || resolve(repoRoot, "release-notes.md");
  const changelog = readFileSync(resolve(repoRoot, "CHANGELOG.md"), "utf8");

  const result = extractReleaseNotes(changelog, tag);

  if (!result.ok) {
    console.error(result.error);
    process.exit(1);
  }

  writeFileSync(outFile, `${result.body}\n`, "utf8");
  console.log(`Wrote ${outFile} (${result.body.split("\n").length} lines) for ${tag}.`);
}
