#!/usr/bin/env node
/**
 * Token-discipline lint for kaleidoswap-extension. Mirrors kaleido-ui/scripts/check-tokens.ts
 * but tuned for app-local code: it permits raw colors in declared exception files
 * (e.g. icons, vendor exports), and bans introducing new ones.
 *
 * Scans `.ts`, `.tsx`, and `.css` files. Bans:
 *  - raw hex / rgba literals (incl. inside .css);
 *  - shadow-[…] / drop-shadow-[…] arbitraries;
 *  - invalid Tailwind class shapes like `border-[network-arkade]/30`;
 *  - Tailwind palette classes (`text-red-400`, `bg-blue-500/10`,
 *    `border-yellow-400/20`) — use semantic tokens instead.
 *
 * Run: pnpm run check:tokens
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = join(__dirname, '..')
const SCAN_ROOTS = [join(ROOT, 'src')]

const EXEMPT_PATHS = [
  'src/build-constants.d.ts',
  'src/icons',
  'src/fonts',
  // Bundled vendor types / generated files.
  'src/types',
  // Lightning protocol field — node color hex is part of the LN spec, not design language.
  'src/injected.ts',
  // Defines font-variation-settings for the Material Symbols icon class itself.
  'src/index.css',
]

const FILE_EXTS = new Set(['.ts', '.tsx', '.css'])

const RULES = [
  {
    name: 'raw-hex-color',
    pattern: /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6,8})\b/g,
    message:
      'Use a token from `kaleido-ui/tokens` (colors.network.*, colors.success, etc.) instead of a raw hex.',
  },
  {
    name: 'rgb-literal',
    pattern: /\brgba?\(\s*\d/g,
    message: 'Use a token CSS variable instead of a raw rgb()/rgba().',
  },
  {
    name: 'shadow-arbitrary',
    pattern: /\b(?:shadow|drop-shadow)-\[[^\]]+\]/g,
    message: 'Use a shadow token (shadow-glow-primary, drop-shadow-glow-primary-soft, …).',
  },
  {
    name: 'invalid-token-class',
    pattern:
      /\b(?:bg|text|border|ring|fill|stroke|shadow|from|to|via|decoration)-\[(?:network|primary|secondary|muted|accent|background|card|foreground|popover|destructive|success|warning|danger|info)[^\]]*\]/g,
    message: 'Drop the brackets — `border-network-arkade/30`, not `border-[network-arkade]/30`.',
  },
  {
    name: 'tailwind-palette-class',
    // Bans text/bg/border/ring/from/to/via/decoration with raw Tailwind palette names (red-400, blue-500/10, etc.).
    pattern:
      /\b(?:bg|text|border|ring|from|to|via|decoration|fill|stroke|outline|divide|placeholder|caret|accent|shadow)-(?:red|blue|green|yellow|amber|orange|purple|violet|fuchsia|pink|rose|sky|cyan|teal|emerald|lime|indigo|slate|gray|zinc|neutral|stone)-[0-9]{2,3}(?:\/[0-9]+)?\b/g,
    message:
      'Use a semantic token: `text-danger`, `bg-info/10`, `border-warning/20`, `text-network-arkade`, `text-muted-foreground`.',
  },
  {
    name: 'raw-material-symbol',
    pattern: /\bmaterial-symbols-outlined\b/g,
    message:
      'Use the `<Icon name="..." />` component from `kaleido-ui` instead of a raw `material-symbols-outlined` span.',
  },
  {
    name: 'arbitrary-icon-size',
    // text-[Npx] is covered by text-icon-*; size-[Npx] is covered by size-icon-*.
    pattern: /\b(?:text|size)-\[\d+px\]/g,
    message:
      'Use an icon-size token: `text-icon-lg` for font icons, or `size-icon-lg` / `size-icon-nav` / `size-icon-control` for SVG boxes.',
  },
]

function isExempt(absPath) {
  const rel = relative(ROOT, absPath).split('\\').join('/')
  return EXEMPT_PATHS.some((p) => rel === p || rel.startsWith(`${p}/`))
}

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (isExempt(full)) continue
    const stats = statSync(full)
    if (stats.isDirectory()) yield* walk(full)
    else if (FILE_EXTS.has(full.slice(full.lastIndexOf('.')))) yield full
  }
}

function scanFile(absPath) {
  const text = readFileSync(absPath, 'utf8')
  const lines = text.split('\n')
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    for (const rule of RULES) {
      rule.pattern.lastIndex = 0
      let m
      while ((m = rule.pattern.exec(line))) {
        out.push({
          file: relative(ROOT, absPath),
          line: i + 1,
          rule: rule.name,
          match: m[0],
        })
      }
    }
  }
  return out
}

const findings = []
for (const root of SCAN_ROOTS) {
  for (const file of walk(root)) {
    findings.push(...scanFile(file))
  }
}

if (findings.length === 0) {
  console.log('✓ check-tokens: no banned design literals found.')
  process.exit(0)
}

const byRule = new Map()
for (const f of findings) {
  if (!byRule.has(f.rule)) byRule.set(f.rule, [])
  byRule.get(f.rule).push(f)
}

console.error(`✗ check-tokens: ${findings.length} violation(s):`)
for (const [rule, items] of byRule) {
  const message = RULES.find((r) => r.name === rule)?.message ?? ''
  console.error(`\n  [${rule}] ${message}`)
  for (const item of items.slice(0, 80)) {
    console.error(`    ${item.file}:${item.line}  ${item.match}`)
  }
  if (items.length > 80) console.error(`    … and ${items.length - 80} more`)
}
process.exit(1)
