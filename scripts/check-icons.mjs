#!/usr/bin/env node
/**
 * Verify every Material Symbols icon used in src/ or the bundled kaleido-ui
 * appears in src/assets/icons-used.txt — the list `subset-material-symbols.mjs`
 * reads to build the subset woff2.
 *
 * Without this guard, a new `<Icon name="some_icon" />` in the code would
 * render as literal letters (because the subset woff2 doesn't include that
 * glyph) until someone notices and updates the icon list. The check fires
 * locally on `pnpm build` and in CI as part of the pre-build checks.
 *
 * If you see "missing from icons-used.txt" failures here:
 *   1. Add the icon name to src/assets/icons-used.txt
 *   2. Run `pnpm run build:icons` to regenerate the subset
 *   3. Commit both files together
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const ICONS_FILE = join(REPO_ROOT, "src/assets/icons-used.txt");
const SRC_DIR = join(REPO_ROOT, "src");
const KUI_FILES = [
  join(REPO_ROOT, "node_modules/kaleido-ui/dist/web/index.js"),
  join(REPO_ROOT, "node_modules/kaleido-ui/dist/web/index.cjs"),
];

// `<Icon name="..." />` or `<Icon name='...' />` (multi-line tolerated)
const ICON_USAGE_REGEX = /<Icon\s+name=["']([a-z0-9_]+)["']/g;
// `icon: "..."` in config/options objects (dynamic icon assignments that aren't
// direct <Icon> props — e.g. RequestConfig in the confirmation popup).
const ICON_PROP_REGEX = /\bicon:\s*["']([a-z0-9_]+)["']/g;
// In compiled kaleido-ui bundles the className + children pair is what
// indicates an actual material-symbols span.
const KUI_USAGE_REGEX =
  /className: ?"material-symbols-outlined[^"]*"[^}]{0,200}children: ?"([a-z0-9_]+)"/g;

const SOURCE_EXTS = new Set([".ts", ".tsx"]);

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist") continue;
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      yield* walk(full);
    } else {
      const ext = full.slice(full.lastIndexOf("."));
      if (SOURCE_EXTS.has(ext)) yield full;
    }
  }
}

function scanUsage() {
  const seen = new Set();
  for (const file of walk(SRC_DIR)) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(ICON_USAGE_REGEX)) {
      seen.add(match[1]);
    }
    for (const match of text.matchAll(ICON_PROP_REGEX)) {
      seen.add(match[1]);
    }
  }
  for (const file of KUI_FILES) {
    try {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(KUI_USAGE_REGEX)) {
        seen.add(match[1]);
      }
    } catch {
      // Optional file — kaleido-ui might be installed differently in
      // some environments. Skip silently.
    }
  }
  return seen;
}

function loadList() {
  const raw = readFileSync(ICONS_FILE, "utf8");
  return new Set(
    raw
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#")),
  );
}

function main() {
  const declared = loadList();
  const seen = scanUsage();

  const missing = [...seen].filter((name) => !declared.has(name)).sort();
  const stale = [...declared].filter((name) => !seen.has(name)).sort();

  if (missing.length > 0) {
    console.error(`✗ check-icons: ${missing.length} icon(s) used in code but missing from ${ICONS_FILE}:`);
    for (const name of missing) console.error(`    ${name}`);
    console.error(
      "\n  Add them to src/assets/icons-used.txt and run `pnpm run build:icons` to regenerate the subset.",
    );
    process.exit(1);
  }

  if (stale.length > 0) {
    // Warn but don't fail — stale entries just bloat the subset by a few
    // KB each, which is acceptable while a feature is in flight.
    console.warn(`! check-icons: ${stale.length} declared icon(s) appear unused:`);
    for (const name of stale) console.warn(`    ${name}`);
  }

  console.log(`✓ check-icons: ${declared.size} declared, ${seen.size} used, all matched.`);
}

main();
