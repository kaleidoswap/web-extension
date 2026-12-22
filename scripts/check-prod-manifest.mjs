#!/usr/bin/env node
/**
 * Verify the production-built `dist/manifest.json` does not leak dev-only
 * host_permissions or other artifacts that would be flagged in Chrome Web
 * Store / Firefox AMO review.
 *
 * Run after a prod build (`pnpm build`). Exits 1 on any finding.
 *
 * Adding a denylist entry: tighten this, never loosen it. If a host genuinely
 * needs to ship in prod, add it to `manifest.json#host_permissions`, not here.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const DIST_MANIFEST = path.resolve(process.cwd(), "dist", "manifest.json");

// Patterns that must NEVER appear in the shipped prod manifest's
// host_permissions. Keep this in sync with DEV_ONLY_HOST_PERMISSIONS in
// vite.config.ts — a divergence would let a dev URL ship silently.
const DEV_ONLY_PATTERNS = [
  /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/)/,
  /^https:\/\/api\.signet\.kaleidoswap\.com\//,
  /^https:\/\/api\.regtest\.kaleidoswap\.com\//,
  /^https?:\/\/(?:[^./:]+\.)*staging\.[^/]+\//i,
  /^https:\/\/mutinynet\.arkade\.sh\//,
  /^https:\/\/signet\.arkade\.sh\//,
];

// Hosts known to be dead code post-Spark-SDK-native-migration. If any of these
// show up the manifest is reverting an explicit cleanup — fail loud.
const KNOWN_DEAD_HOSTS = [
  /^https:\/\/spark-operator\.breez\.technology\//,
  /^https:\/\/.*\.breez\.technology\//,
  /^https:\/\/node-api\.thunderstack\.org\//,
];

function fail(msg) {
  console.error(`\n✗ ${msg}\n`);
  process.exitCode = 1;
}

export function checkProdManifest(manifest) {
  const hostPerms = Array.isArray(manifest.host_permissions)
    ? manifest.host_permissions
    : [];

  const offenders = [];

  // `manifest.key` is channel-dependent, so this check follows TARGET_CHANNEL.
  //
  //   store — must NOT carry it: CWS/AMO assign and re-sign the published ID and
  //           Chrome's linter warns on it.
  //   beta  — MUST carry it: a sideloaded extension's ID comes from `key` when
  //           present and from the install path otherwise, and
  //           chrome.storage.local is scoped per ID. A keyless beta zip hands
  //           every existing tester a new ID and an apparently empty wallet.
  //
  // Both directions are enforced; a missing key in a beta build is the more
  // damaging mistake and used to pass silently.
  const targetChannel = (process.env.TARGET_CHANNEL || "beta").toLowerCase();
  if (targetChannel === "store" && typeof manifest.key === "string") {
    offenders.push({
      host: "manifest.key",
      kind: "store-metadata",
      pattern: "manifest must not carry a `key` in a store build",
    });
  }
  if (targetChannel !== "store" && typeof manifest.key !== "string") {
    offenders.push({
      host: "manifest.key",
      kind: "beta-metadata",
      pattern:
        "beta build must carry `key` — without it the extension ID changes and testers lose access to their wallet data",
    });
  }

  // A store listing carries the plain product name; the "(Beta)" suffix is
  // appended by vite.config.ts only for sideloaded (non-store) builds.
  if (targetChannel === "store" && /beta/i.test(String(manifest.name ?? ""))) {
    offenders.push({
      host: "manifest.name",
      kind: "store-metadata",
      pattern: "store build must not carry a beta-marked name",
    });
  }

  // `browser_specific_settings` (gecko) is Firefox-only. A Chrome build carries
  // it only as an "Unrecognized manifest key" review warning, so it is stripped
  // unless TARGET_BROWSER=firefox. This check is Chrome-oriented; skip it when
  // building for AMO.
  if (
    (process.env.TARGET_BROWSER || "chrome").toLowerCase() !== "firefox" &&
    manifest.browser_specific_settings
  ) {
    offenders.push({
      host: "manifest.browser_specific_settings",
      kind: "store-metadata",
      pattern: "gecko settings must not ship in a Chrome build (set TARGET_BROWSER=firefox for AMO)",
    });
  }

  for (const host of hostPerms) {
    for (const pattern of DEV_ONLY_PATTERNS) {
      if (pattern.test(host)) {
        offenders.push({ host, kind: "dev-only", pattern: pattern.source });
        break;
      }
    }
    for (const pattern of KNOWN_DEAD_HOSTS) {
      if (pattern.test(host)) {
        offenders.push({ host, kind: "dead-code", pattern: pattern.source });
        break;
      }
    }
  }

  // localhost is intentionally present in the CSP connect-src in all builds.
  // The MV3 service worker follows extension_pages CSP — optional_host_permissions
  // cannot unblock a CSP-denied fetch at runtime, so connect-src must list
  // loopback statically. host_permissions for localhost is still optional
  // and granted at runtime.

  return { hostPerms, offenders };
}

export function runProdManifestCheck(manifestPath = DIST_MANIFEST) {
  if (!fs.existsSync(manifestPath)) {
    return {
      ok: false,
      error: `dist/manifest.json missing — run \`pnpm build\` before \`pnpm check:prod-manifest\`.`,
      hostPerms: [],
      offenders: [],
    };
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (err) {
    return {
      ok: false,
      error: `dist/manifest.json is not valid JSON: ${err.message}`,
      hostPerms: [],
      offenders: [],
    };
  }

  const { hostPerms, offenders } = checkProdManifest(manifest);
  return {
    ok: offenders.length === 0,
    error: "",
    hostPerms,
    offenders,
  };
}

function main() {
  const { ok, error, hostPerms, offenders } = runProdManifestCheck();

  if (error) {
    fail(error);
    return;
  }

  if (!ok) {
    console.error("✗ dist/manifest.json contains dev-only / dead-code entries:");
    for (const { host, kind, pattern } of offenders) {
      console.error(`    [${kind}] ${host}    (matched ${pattern})`);
    }
    console.error(
      "\n  These must not ship to prod — tighten DEV_ONLY_HOST_PERMISSIONS in\n" +
        "  vite.config.ts or remove the offending host from manifest.json.",
    );
    process.exit(1);
  }

  // Summary for the green path so CI logs are useful.
  console.log(
    `✓ dist/manifest.json clean — ${hostPerms.length} host_permissions, no dev-only / dead entries.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
