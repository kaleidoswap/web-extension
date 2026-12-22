#!/usr/bin/env node
/**
 * Bundle-size budget enforcement.
 *
 * Reads bundle-budget.json, walks dist/, prints a per-entry table, and exits
 * non-zero if any entry exceeds its declared limit. Run `pnpm size-check`
 * after `pnpm build` to reproduce the CI check locally.
 *
 * No dependencies; Node 20+. Keeping this self-contained means it can run
 * before/without npm install.
 */
import { readFileSync, readdirSync, statSync } from "node:fs"
import { resolve, relative, join } from "node:path"
import { fileURLToPath } from "node:url"
import process from "node:process"

const ROOT = resolve(fileURLToPath(import.meta.url), "..", "..")
const DIST = resolve(ROOT, "dist")
const BUDGET_PATH = resolve(ROOT, "bundle-budget.json")

const SIZE_UNITS = {
  B: 1,
  KB: 1024,
  MB: 1024 * 1024,
  GB: 1024 * 1024 * 1024,
}

/** "600 KB" -> 614400 */
function parseSize(spec) {
  const match = String(spec).trim().match(/^([\d.]+)\s*(B|KB|MB|GB)$/i)
  if (!match) {
    throw new Error(`Invalid size spec: ${JSON.stringify(spec)} (use "600 KB", "3.5 MB", etc.)`)
  }
  const [, n, unit] = match
  return Math.round(parseFloat(n) * SIZE_UNITS[unit.toUpperCase()])
}

/** Format bytes as a short human string, e.g. "612 KB" or "3.26 MB" */
function formatSize(bytes) {
  if (bytes < SIZE_UNITS.KB) return `${bytes} B`
  if (bytes < SIZE_UNITS.MB) return `${(bytes / SIZE_UNITS.KB).toFixed(1)} KB`
  return `${(bytes / SIZE_UNITS.MB).toFixed(2)} MB`
}

/** Recursively walk a directory, yielding relative paths. */
function* walk(dir, base = dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      yield* walk(full, base)
    } else if (entry.isFile()) {
      yield relative(base, full)
    }
  }
}

// Minimal glob to regex. Supports `*` (any chars except `/`) and `**` (any
// chars including `/`). A double-star followed by `/` matches zero or more
// path components, so the pattern "double-star slash star" matches both
// `popup.js` and `chunks/nested/deep.js`.
function globToRegExp(pattern) {
  let out = ""
  let i = 0
  while (i < pattern.length) {
    const ch = pattern[i]
    if (ch === "*" && pattern[i + 1] === "*") {
      if (pattern[i + 2] === "/") {
        out += "(?:.*/)?"
        i += 3
      } else {
        out += ".*"
        i += 2
      }
      continue
    }
    if (ch === "*") {
      out += "[^/]*"
      i++
      continue
    }
    if (/[.+^${}()|[\]\\?]/.test(ch)) {
      out += "\\" + ch
    } else {
      out += ch
    }
    i++
  }
  return new RegExp(`^${out}$`)
}

function matches(path, pattern) {
  return globToRegExp(pattern).test(path)
}

function statOrNull(p) {
  try {
    return statSync(p)
  } catch {
    return null
  }
}

function main() {
  let budget
  try {
    budget = JSON.parse(readFileSync(BUDGET_PATH, "utf8"))
  } catch (err) {
    console.error(`✗ Could not read ${relative(ROOT, BUDGET_PATH)}: ${err.message}`)
    process.exit(2)
  }

  const distStat = statOrNull(DIST)
  if (!distStat || !distStat.isDirectory()) {
    console.error(`✗ ${relative(ROOT, DIST)} does not exist. Run \`pnpm build\` first.`)
    process.exit(2)
  }

  const rows = []
  let failed = 0

  // Per-file entries
  for (const entry of budget.entries ?? []) {
    const filePath = resolve(DIST, entry.path)
    const st = statOrNull(filePath)
    const limit = parseSize(entry.limit)
    if (!st) {
      rows.push({
        kind: "missing",
        name: entry.name,
        detail: entry.path,
        current: 0,
        limit,
        over: true,
      })
      failed++
      continue
    }
    const over = st.size > limit
    if (over) failed++
    rows.push({
      kind: "file",
      name: entry.name,
      detail: entry.path,
      current: st.size,
      limit,
      over,
    })
  }

  // Totals — walk dist once
  const allFiles = [...walk(DIST)]
  for (const total of budget.totals ?? []) {
    const includes = Array.isArray(total.include) ? total.include : [total.include ?? "**/*"]
    const excludes = Array.isArray(total.exclude)
      ? total.exclude
      : total.exclude
        ? [total.exclude]
        : []
    const matched = allFiles.filter(
      (f) => includes.some((p) => matches(f, p)) && !excludes.some((p) => matches(f, p)),
    )
    const sum = matched.reduce((acc, f) => acc + statSync(resolve(DIST, f)).size, 0)
    const limit = parseSize(total.limit)
    const over = sum > limit
    if (over) failed++
    rows.push({
      kind: "total",
      name: total.name,
      detail: `${matched.length} files`,
      current: sum,
      limit,
      over,
    })
  }

  // Render a fixed-width table.
  const headers = ["", "Entry", "Path / scope", "Size", "Limit", "Headroom"]
  const lines = [headers]
  for (const r of rows) {
    const pct = r.limit > 0 ? (r.current / r.limit) * 100 : 0
    const headroom = r.over
      ? `+${formatSize(r.current - r.limit)} OVER`
      : `${formatSize(r.limit - r.current)} (${(100 - pct).toFixed(0)}% free)`
    const marker = r.over ? "✗" : "✓"
    lines.push([
      marker,
      r.name,
      r.detail,
      formatSize(r.current),
      formatSize(r.limit),
      headroom,
    ])
  }
  const widths = headers.map((_, i) =>
    Math.max(...lines.map((row) => String(row[i] ?? "").length)),
  )
  const fmt = (row) =>
    row.map((cell, i) => String(cell ?? "").padEnd(widths[i])).join("  ").trimEnd()
  const rule = widths.map((w) => "-".repeat(w)).join("  ")

  console.log("")
  console.log(fmt(lines[0]))
  console.log(rule)
  for (const row of lines.slice(1)) {
    console.log(fmt(row))
  }
  console.log("")

  if (failed > 0) {
    console.error(
      `✗ Bundle-size check failed: ${failed} entr${failed === 1 ? "y" : "ies"} over budget.`,
    )
    console.error(
      "  Tighten the regressing bundle or update bundle-budget.json with a rationale.",
    )
    process.exit(1)
  }

  console.log(`✓ Bundle-size check OK: ${rows.length} entries all within budget.`)
}

main()
