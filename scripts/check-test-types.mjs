#!/usr/bin/env node
/**
 * Type-check `tests/` against a per-file ratchet.
 *
 * `tsconfig.json` sets `exclude: ["tests"]`, so the `type-check` job has never
 * looked at a single spec file. That is not theoretical: a scope bug (a `const`
 * declared in a `try` and read in the matching `finally`) and a deleted helper
 * still referenced by a live spec both passed `type-check` and eslint on their
 * way to failing at runtime.
 *
 * Checking tests outright would mean fixing a long tail first, mostly fixtures
 * that drifted from types they were written against. So this ratchets instead,
 * like check-i18n does for untranslated literals: a file may not exceed its
 * recorded count, and a file absent from the baseline must be clean. New specs
 * are therefore held to zero from the start, and the tail can come down file by
 * file as people touch them.
 *
 * To update after fixing errors: `node scripts/check-test-types.mjs --write`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const BASELINE = "tests/type-errors-baseline.json";
const write = process.argv.includes("--write");

let output = "";
let compilerFailed = false;
try {
  execFileSync("node_modules/.bin/tsc", ["-p", "tsconfig.tests.json", "--noEmit"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
} catch (error) {
  compilerFailed = true;
  output = `${error.stdout ?? ""}${error.stderr ?? ""}`;
}

// Never interpret a crashed compiler or an error outside tests/ as a pass.
const diagnostics = output.split("\n").filter((line) => /error TS\d+/.test(line));
const outsideTests = diagnostics.filter((line) => !/^tests\//.test(line));
if (compilerFailed && (diagnostics.length === 0 || outsideTests.length > 0)) {
  console.error(output || "TypeScript failed before reporting diagnostics.");
  process.exit(1);
}

const counts = {};
for (const line of output.split("\n")) {
  const match = /^(tests\/[^(]+)\(\d+,\d+\): error TS\d+/.exec(line);
  if (match) counts[match[1]] = (counts[match[1]] ?? 0) + 1;
}
const total = Object.values(counts).reduce((sum, n) => sum + n, 0);

if (write) {
  const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(BASELINE, `${JSON.stringify({ total, files: sorted }, null, 2)}\n`);
  console.log(
    `check-test-types: wrote baseline — ${total} error(s) across ${Object.keys(counts).length} file(s)`,
  );
  process.exit(0);
}

const baseline = JSON.parse(readFileSync(BASELINE, "utf8"));
const regressions = Object.entries(counts)
  .filter(([file, count]) => count > (baseline.files[file] ?? 0))
  .map(([file, count]) => `  ${file}: ${baseline.files[file] ?? 0} → ${count}`);

if (regressions.length > 0) {
  console.error("✘ check-test-types: type errors increased in:\n" + regressions.join("\n"));
  console.error("\nFix them, or if you genuinely cannot, raise the entry knowingly.");
  process.exit(1);
}
if (total > baseline.total) {
  console.error(`✘ check-test-types: total rose from ${baseline.total} to ${total}.`);
  process.exit(1);
}
const improved = baseline.total - total;
console.log(
  improved > 0
    ? `✓ check-test-types: ${total} error(s), down ${improved} from the baseline — run with --write to lower it.`
    : `✓ check-test-types: ${total} error(s), no regression.`,
);
