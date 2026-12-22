#!/usr/bin/env node
/**
 * Translation-completeness report for kaleidoswap-extension.
 *
 * Translations live in per-language files that are typed against the English
 * source, so missing keys are already a compile error (`pnpm type-check`) and
 * a unit-test failure. This script is the human-readable coverage report on
 * top of that — the two assembled systems, both keyed off English:
 *   1. src/i18n/resources.ts       — assembles src/i18n/locales/<lang>.ts
 *                                     (i18next nested keys).
 *   2. src/i18n/static-translations.ts — assembles src/i18n/static/<lang>.ts
 *                                     (flat DOM string map).
 *
 * For each non-English language it reports:
 *   - resources: missing keys, extra keys, and keys identical to English;
 *   - static:    English strings with no translation entry for that language.
 *
 * The assembled modules are bundled with esbuild so their exports can be read
 * here without a TS runtime.
 *
 * Run:  node scripts/check-i18n.mjs [--json]
 * Exits 1 when any language is incomplete (useful in CI); --json prints the
 * full machine-readable report instead of the summary.
 */
import { build } from "esbuild";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import process from "node:process";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");

const LANGS = ["en", "es", "fr", "de", "pt", "ja", "it", "ko", "zh"];
const NON_EN = LANGS.filter((l) => l !== "en");

// Static strings that are intentionally identical across languages (brand
// names, language endonyms, version). Absent from a language map is fine.
const STATIC_NO_TRANSLATION = new Set([
  "English",
  "Español",
  "Français",
  "Deutsch",
  "Português",
  "日本語",
  "Italiano",
  "한국어",
  "中文",
]);
const isStaticFalsePositive = (s) =>
  STATIC_NO_TRANSLATION.has(s.trim()) || /^Version/.test(s) || /^[\d.,\s%$€£¥₩]+$/.test(s.trim());

async function loadModule(entry, outName, tmp) {
  const outfile = join(tmp, outName);
  await build({
    entryPoints: [join(ROOT, entry)],
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    logLevel: "error",
  });
  return import(pathToFileURL(outfile).href);
}

function flatten(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, path, out);
    else out[path] = v;
  }
  return out;
}

const tmp = mkdtempSync(join(tmpdir(), "i18n-audit-"));
const { resources } = await loadModule("src/i18n/resources.ts", "resources.mjs", tmp);
const { STATIC_TRANSLATIONS } = await loadModule(
  "src/i18n/static-translations.ts",
  "static.mjs",
  tmp,
);

// ---- resources.ts ----
const enFlat = flatten(resources.en.translation);
const enKeys = Object.keys(enFlat);
const enKeySet = new Set(enKeys);

const resReport = {};
for (const lang of NON_EN) {
  const tr = resources[lang]?.translation ?? {};
  const flat = flatten(tr);
  const keys = new Set(Object.keys(flat));
  resReport[lang] = {
    missing: enKeys.filter((k) => !keys.has(k)),
    extra: [...keys].filter((k) => !enKeySet.has(k)),
    sameAsEn: [...keys].filter((k) => enKeySet.has(k) && (flat[k] === "" || flat[k] === enFlat[k])),
  };
}

// ---- static-translations.ts ----
const staticEntries = Object.entries(STATIC_TRANSLATIONS);
const staticReport = {};
for (const lang of NON_EN) {
  const missingAll = staticEntries.filter(([, m]) => !m[lang]).map(([t]) => t);
  staticReport[lang] = {
    missing: missingAll.filter((t) => !isStaticFalsePositive(t)),
    missingIgnorable: missingAll.filter(isStaticFalsePositive),
  };
}

const report = {
  meta: { resourceKeys: enKeys.length, staticStrings: staticEntries.length },
  resources: resReport,
  static: staticReport,
};

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`\nRESOURCES.TS — ${enKeys.length} keys (source: en)`);
  for (const lang of NON_EN) {
    const r = resReport[lang];
    const cov = (((enKeys.length - r.missing.length) / enKeys.length) * 100).toFixed(1);
    console.log(
      `  ${lang}  ${cov.padStart(5)}%   missing ${String(r.missing.length).padStart(3)}   extra ${r.extra.length}   same-as-en ${r.sameAsEn.length}`,
    );
  }
  console.log(`\nSTATIC-TRANSLATIONS.TS — ${staticEntries.length} strings (source: en)`);
  for (const lang of NON_EN) {
    const s = staticReport[lang];
    const cov = (((staticEntries.length - s.missing.length) / staticEntries.length) * 100).toFixed(
      1,
    );
    console.log(
      `  ${lang}  ${cov.padStart(5)}%   missing ${String(s.missing.length).padStart(3)}   (+${s.missingIgnorable.length} no-translation-needed)`,
    );
  }
  console.log("\nRe-run with --json for the full list of missing keys/strings.");
}

const incomplete = NON_EN.some(
  (l) => resReport[l].missing.length > 0 || staticReport[l].missing.length > 0,
);
process.exit(incomplete ? 1 : 0);
