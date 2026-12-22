/**
 * Shared scanner for user-facing string literals that bypass translation.
 *
 * The wallet is localized by a DOM walker that swaps whole text nodes against
 * `STATIC_KEYS`. A rendered literal absent from that dictionary is therefore
 * invisible to translation and ships as English in all eight locales — which is
 * what the community meant by "选择中文后仍有很多说明是英文的" (after selecting
 * Chinese, many explanations are still in English).
 *
 * Extraction is deliberately conservative: JSX text children and the three
 * attributes the localizer itself handles. It undercounts (interpolated strings
 * and text built in helpers are invisible to it) so the real gap is larger than
 * the number this reports — it is a ratchet, not an audit.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = new URL("../../src", import.meta.url).pathname;

/** Literals that look like prose but are code, markup or brand nouns. */
const NOT_PROSE = /^(Promise|Record|Partial|Array|Object|React|Boolean|Number|String)$/;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return walk(full);
    return full.endsWith(".tsx") || full.endsWith(".ts") ? [full] : [];
  });
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

export function extractLiterals(source: string): string[] {
  const clean = stripComments(source);
  const found = new Set<string>();

  // JSX text children, tolerating a wrapped line either side.
  for (const match of clean.matchAll(
    />\s*\n?\s*([A-Z][A-Za-z0-9 ,.'’!?()/–—-]{3,70}?)\s*\n?\s*</g,
  )) {
    found.add(match[1].split(/\s+/).join(" "));
  }
  // The attributes the DOM localizer localizes.
  for (const match of clean.matchAll(/(?:title|placeholder|aria-label)=\{?"([^"]{3,70})"/g)) {
    found.add(match[1].trim());
  }
  // Copy declared in plain .ts data tables (ACCOUNT_META, METHOD_META, …) and
  // rendered elsewhere — invisible to a JSX-only scan, but just as user-facing.
  for (const match of clean.matchAll(/\b(?:title|description|label|summary):\s*"([^"]{3,90})"/g)) {
    found.add(match[1].trim());
  }

  return [...found].filter((text) => !NOT_PROSE.test(text));
}

export function scanUntranslated(keys: readonly string[]): Record<string, number> {
  const dictionary = new Set(keys);
  const result: Record<string, number> = {};

  for (const file of walk(SRC)) {
    // Translation tables are reached through i18next, not the DOM localizer;
    // their `title:` entries are the translations, not literals bypassing them.
    if (relative(SRC, file).startsWith("i18n/locales/")) continue;
    const missing = extractLiterals(readFileSync(file, "utf8")).filter(
      (text) => !dictionary.has(text),
    );
    if (missing.length > 0) result[relative(SRC, file)] = missing.length;
  }

  return result;
}
