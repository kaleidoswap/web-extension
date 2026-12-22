#!/usr/bin/env node
/**
 * Generate a minimal Material Symbols Outlined woff2 containing only the
 * glyphs the extension actually uses.
 *
 * Pipeline:
 *  1. Read the canonical icon list from `src/assets/icons-used.txt`
 *  2. Pull the source font from `node_modules/material-symbols/material-symbols-outlined.woff2`
 *  3. Subset via `subset-font` (harfbuzz-subset under the hood) using the
 *     icon-name strings as `text` — harfbuzz traces the ligature lookups
 *     that turn `"home"` → home-glyph and keeps just those + a tiny fallback
 *     glyph set.
 *  4. Write the result to `src/assets/material-symbols-outlined-subset.woff2`.
 *
 * Run via `pnpm run build:icons` (also invoked from `pnpm build`).
 *
 * Why this script — and not pyftsubset / glyphhanger — is the source of
 * truth: it has zero non-npm dependencies, runs cross-platform in CI, and
 * the produced font is fully deterministic for the same input list.
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import subsetFont from "subset-font";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const ICONS_FILE = resolve(REPO_ROOT, "src/assets/icons-used.txt");
const SRC_FONT = resolve(
  REPO_ROOT,
  "node_modules/material-symbols/material-symbols-outlined.woff2",
);
const OUT_FONT = resolve(
  REPO_ROOT,
  "src/assets/material-symbols-outlined-subset.woff2",
);

function loadIcons() {
  const raw = readFileSync(ICONS_FILE, "utf8");
  const names = raw
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  if (names.length === 0) {
    throw new Error(`No icons in ${ICONS_FILE}`);
  }
  // Validate: each name must be lowercase alnum + underscore, the
  // character set Material Symbols uses for its ligature names.
  for (const name of names) {
    if (!/^[a-z0-9_]+$/.test(name)) {
      throw new Error(`Invalid icon name "${name}" in ${ICONS_FILE}`);
    }
  }
  return names;
}

async function main() {
  const icons = loadIcons();
  console.log(`[subset-material-symbols] ${icons.length} icons`);

  const source = readFileSync(SRC_FONT);

  // Pass the icon names as `text` joined with newlines. harfbuzz-subset
  // reads the string, traces ligature substitutions, and keeps the glyphs
  // referenced by any matching ligature lookup. The full charset
  // [a-z0-9_\n] is implicitly preserved because it appears in the text.
  const text = icons.join("\n");

  // Material Symbols Outlined is a variable font with 4 axes (FILL, wght,
  // GRAD, opsz). Each axis adds significant byte weight per glyph. We pin
  // every axis to what the extension actually uses:
  //
  //   All icons → FILL 0, wght 400, GRAD 0, opsz 24
  //
  // The `.material-symbols-outlined.filled` CSS class is defined but never
  // applied in any component — FILL is locked to 0. Locking all four axes
  // collapses the variable-font variation tables entirely and yields the
  // smallest possible subset.
  //
  // Without axis pinning, text-based subsetting alone only cuts ~10%
  // (axis variation dominates a Material Symbols glyph's bytes). With
  // all axes locked we get >95% reduction.
  const subset = await subsetFont(source, text, {
    targetFormat: "woff2",
    variationAxes: {
      FILL: 0,
      wght: 400,
      GRAD: 0,
      opsz: 24,
    },
  });

  mkdirSync(dirname(OUT_FONT), { recursive: true });
  writeFileSync(OUT_FONT, subset);

  const before = source.length;
  const after = subset.length;
  const saved = before - after;
  const pct = ((saved / before) * 100).toFixed(1);
  console.log(
    `[subset-material-symbols] ${(before / 1024).toFixed(1)} KiB → ${(after / 1024).toFixed(1)} KiB (-${pct}%)`,
  );
  console.log(`[subset-material-symbols] wrote ${OUT_FONT}`);
}

main().catch((err) => {
  console.error("[subset-material-symbols] failed:", err);
  process.exit(1);
});
