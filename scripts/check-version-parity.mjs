#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8'));
const manifest = JSON.parse(readFileSync(resolve(repoRoot, 'manifest.json'), 'utf8'));

const errors = [];

// Chrome requires `version` to match 1-4 dot-separated integers (no pre-release tags).
const CHROME_VERSION_RE = /^\d+(\.\d+){0,3}$/;
if (!CHROME_VERSION_RE.test(manifest.version)) {
  errors.push(
    `manifest.version "${manifest.version}" is not a Chrome-compatible dotted-quad (expected e.g. "1.0.0.1")`
  );
}

// `version_name` is the human-readable version Chrome shows in the UI; Firefox ignores it.
// For pre-release builds it must match package.json.version so tooling has a single source of truth.
if (manifest.version_name !== pkg.version) {
  errors.push(
    `manifest.version_name "${manifest.version_name}" must equal package.json.version "${pkg.version}"`
  );
}

if (errors.length > 0) {
  console.error('Version parity check failed:');
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}

console.log(`Version parity OK: package ${pkg.version} / manifest ${manifest.version} (${manifest.version_name})`);
