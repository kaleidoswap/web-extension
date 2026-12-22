#!/usr/bin/env node
/**
 * License audit guard.
 *
 * Walks every prod dependency's resolved license and fails CI if any
 * fall outside the allowlist. The allowlist is intentionally narrow —
 * adding a new license requires an explicit decision because changes
 * here affect what we can include in the MIT-relicensed open-source
 * launch.
 *
 * Run after `pnpm install --frozen-lockfile`.
 *
 *   pnpm check:licenses           # fail on any new violator
 *   pnpm check:licenses --report  # also dump the full license tally
 *
 * The EXCEPTIONS map lets us pin a known-non-conforming dependency with
 * a rationale + a follow-up issue. Entries here are tech debt — keep
 * the list short.
 */
import { execFileSync } from "node:child_process";
import process from "node:process";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const ALLOW = new Set([
  "MIT",
  "ISC",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "0BSD",
  "Unlicense",
  "CC0-1.0",
  // SPDX dual-license expressions we've verified are MIT-compatible.
  "(MIT OR Apache-2.0)",
  "(Apache-2.0 AND BSD-3-Clause)",
  "(MIT OR CC0-1.0)",
  // lwk_node (Liquid Wallet Kit) — transitive via @kaleidorg/wallet-engine's
  // optional Liquid WDK dep. Dual MIT/BSD-2-Clause; both sides are already
  // allowed above, so the OR expression is permissive.
  "MIT OR BSD-2-Clause",
  // Data-only attribution license (caniuse-lite, mdn-data). Required
  // attribution is the URL/credit, not source disclosure.
  "CC-BY-4.0",
]);

/**
 * Explicit deny-listed packages. Even if their license is technically
 * in ALLOW (e.g. a re-licensed fork shows MIT today but used to be
 * GPL), we can pin them here. Format: `package@version` exact match.
 */
const DENY = new Set([
  // empty — populate when we hit a real case.
]);

/**
 * Known non-conforming dependencies with a documented rationale +
 * follow-up issue. CI keeps passing as long as the violation matches
 * an exception entry exactly. Drop the entry the moment the underlying
 * package is fixed/replaced — the audit script will then start failing
 * again if a regression reintroduces the same situation.
 */
const EXCEPTIONS = new Map();

// npm beta.3 omits license metadata. Its gitHead and matching release tag both
// point to this immutable source commit, whose LICENSE is MIT. This is scoped
// to the verified version; a new version with missing metadata must fail again.
// https://github.com/UTEXO-Protocol/rgb-lib-wasm/blob/5e38cfb1282d6067ebcdf741f32cf8cccbd654ab/LICENSE
// The notice ships in public/licenses/utexo-rgb-lib-wasm.txt.
// @kaleidorg/rgb-lib-wasm is KaleidoSwap's fork, installed under the
// @utexo/rgb-lib-wasm alias. 1.0.0-ks.1 omits license metadata the same way;
// it was built from this commit, whose LICENSE is byte-identical to that notice.
// https://github.com/kaleidoswap/rgb-lib-wasm/blob/de29d8665813a8db200696a9e3d3fcdb55265172/LICENSE
// npm beta.4 omits it too; its release tag points to this commit, whose LICENSE
// is byte-identical to that notice.
// https://github.com/UTEXO-Protocol/rgb-lib-wasm/blob/f0e266f039744896baa39e3a35766ef01c0f369a/LICENSE
// beta.5 omits it as well; its release tag points to this commit, with the same LICENSE.
// https://github.com/UTEXO-Protocol/rgb-lib-wasm/blob/e53d095e8789d2e26c8af7506d59574eca753c2f/LICENSE
// beta.7 omits it as well; its release tag points to this commit, with the same LICENSE.
// https://github.com/UTEXO-Protocol/rgb-lib-wasm/blob/dedab0f043e6c82da19eef2b8faebbdc52bac1db/LICENSE
// The fork's 1.0.0-ks.2 tag points to this commit, whose LICENSE is
// byte-identical to beta.4's.
// https://github.com/kaleidoswap/rgb-lib-wasm/blob/d62015ef34133a107379f836e9adb1665a3e9e83/LICENSE
// 1.0.0-ks.3 (tag at 313f651) carries the same LICENSE.
// https://github.com/kaleidoswap/rgb-lib-wasm/blob/313f651c8ed5e7eb1c5ae37ae38a47002899388e/LICENSE
// https://github.com/kaleidoswap/rgb-lib-wasm/blob/87a804b08ac928f5649c281ae42c4f94205371bf/LICENSE
// https://github.com/kaleidoswap/rgb-lib-wasm/blob/3e0db53f809cca3b76e327dfeab964fbd95d6312/LICENSE
// 1.0.0-ks.5 (tag at 32ab3aa, upstream beta.7 plus instant offers) carries the same
// LICENSE; its NOTICE credits code ported from Masked Wallet (MIT), shipped in
// public/licenses/masked-wallet-rgb-engine.txt.
// https://github.com/kaleidoswap/rgb-lib-wasm/blob/32ab3aaedc7976dd9e12bf9ee797cfabe3f25ced/LICENSE
// 1.0.0-ks.6 (tag at ffeb46b) carries the same LICENSE and NOTICE.
// https://github.com/kaleidoswap/rgb-lib-wasm/blob/ffeb46bdda7b09f5ade21fefe6b4e0f07afe91ab/LICENSE
// 1.0.0-ks.7 (tag at bc4837b) carries the same LICENSE and NOTICE.
// https://github.com/kaleidoswap/rgb-lib-wasm/blob/bc4837b4ba222b02a7a14186c00ac206f702d8e8/LICENSE
// 1.0.0-ks.8 (tag at bc8411e, adds the UDA and CFA schemas) carries the same LICENSE and NOTICE.
// https://github.com/kaleidoswap/rgb-lib-wasm/blob/bc8411e3f46e0dee0119b2077f1215849a91ecf2/LICENSE
// From 1.0.0-ks.9 the fork publishes as @kaleidoswap/rgb-lib-wasm. ks.9 (tag at
// b6b7329) is ks.8 with only the package name changed: same LICENSE and NOTICE.
// https://github.com/kaleidoswap/rgb-lib-wasm/blob/b6b732907c018219b345a3d2e932456cbe414b26/LICENSE
const VERIFIED_LICENSES = new Map([
  ["@utexo/rgb-lib-wasm@1.0.0-beta.3", "MIT"],
  ["@utexo/rgb-lib-wasm@1.0.0-beta.4", "MIT"],
  ["@utexo/rgb-lib-wasm@1.0.0-beta.5", "MIT"],
  ["@utexo/rgb-lib-wasm@1.0.0-beta.7", "MIT"],
  ["@kaleidorg/rgb-lib-wasm@1.0.0-ks.1", "MIT"],
  ["@kaleidorg/rgb-lib-wasm@1.0.0-ks.2", "MIT"],
  ["@kaleidorg/rgb-lib-wasm@1.0.0-ks.3", "MIT"],
  ["@kaleidorg/rgb-lib-wasm@1.0.0-ks.3.1", "MIT"],
  ["@kaleidorg/rgb-lib-wasm@1.0.0-ks.3.2", "MIT"],
  ["@kaleidorg/rgb-lib-wasm@1.0.0-ks.5", "MIT"],
  ["@kaleidorg/rgb-lib-wasm@1.0.0-ks.6", "MIT"],
  ["@kaleidorg/rgb-lib-wasm@1.0.0-ks.7", "MIT"],
  ["@kaleidorg/rgb-lib-wasm@1.0.0-ks.8", "MIT"],
  ["@kaleidoswap/rgb-lib-wasm@1.0.0-ks.9", "MIT"],
  ["@kaleidoswap/rgb-lib-wasm@1.0.0-ks.11", "MIT"],
  // https://github.com/kaleidoswap/rgb-lib-wasm/blob/060206b4d4037707875c7a90ba1f4012cdad766e/LICENSE
  ["@kaleidoswap/rgb-lib-wasm@1.0.0-ks.12", "MIT"],
  // ks.13 (tag at 10ae210) and ks.14 (tag at d181bc0) carry the same LICENSE and NOTICE.
  // https://github.com/kaleidoswap/rgb-lib-wasm/blob/10ae210a45c7d917cebc51e8b3801ac12d38c2cb/LICENSE
  ["@kaleidoswap/rgb-lib-wasm@1.0.0-ks.13", "MIT"],
  // https://github.com/kaleidoswap/rgb-lib-wasm/blob/d181bc0238d4f98a8cf3513b5da4346f403d9bc7/LICENSE
  ["@kaleidoswap/rgb-lib-wasm@1.0.0-ks.14", "MIT"],
  // https://github.com/kaleidoswap/rgb-lib-wasm/blob/b93551261b6e9ae81f3d5e07eb78b94c3f244955/LICENSE
  ["@kaleidoswap/rgb-lib-wasm@1.0.0-ks.15", "MIT"],
  // https://github.com/kaleidoswap/rgb-lib-wasm/blob/edcddd1cb9f788ce28fd6cc077f9f4ee863caecd/LICENSE
  ["@kaleidoswap/rgb-lib-wasm@1.0.0-ks.16", "MIT"],
  // https://github.com/kaleidoswap/rgb-lib-wasm/blob/5f7010ff26c859923fa3210f985069268c763b7f/LICENSE
  ["@kaleidoswap/rgb-lib-wasm@1.0.0-ks.17", "MIT"],
  // https://github.com/kaleidoswap/rgb-lib-wasm/blob/64969a094b9d8fb92364b7a0d24604e9b7b8196e/LICENSE
  ["@kaleidoswap/rgb-lib-wasm@1.0.0-ks.18", "MIT"],
  // https://github.com/kaleidoswap/rgb-lib-wasm/blob/f2971d42110862b3c3b9c0c2b652fb95b5ffa2bf/LICENSE
  ["@kaleidoswap/rgb-lib-wasm@1.0.0-ks.21", "MIT"],
]);

function loadProdLicenses() {
  const raw = execFileSync("pnpm", ["licenses", "list", "--prod", "--json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  // pnpm licenses list returns { "MIT": [{name, version, ...}, ...], ... }
  return JSON.parse(raw);
}

function main() {
  const wantsReport = process.argv.includes("--report");
  let licenses;
  try {
    licenses = loadProdLicenses();
  } catch (err) {
    console.error(`✗ Failed to read pnpm licenses: ${err.message}`);
    process.exit(1);
  }

  const violations = [];
  let total = 0;
  const tally = new Map();

  for (const [license, pkgs] of Object.entries(licenses)) {
    // pnpm can group multiple versions under one package. Check each version:
    // verifying beta.3 must never implicitly allow an unverified beta.4.
    const packages = pkgs.flatMap(({ versions, ...pkg }) =>
      (Array.isArray(versions) ? versions : [pkg.version ?? "unknown"])
        .map((version) => ({ ...pkg, version })),
    );
    for (const pkg of packages) {
      total++;
      const version = pkg.version;
      const id = `${pkg.name}@${version}`;
      const reportedLicense = license === "Unknown"
        ? VERIFIED_LICENSES.get(id) ?? license
        : license;
      tally.set(reportedLicense, (tally.get(reportedLicense) ?? 0) + 1);

      if (DENY.has(id)) {
        violations.push({
          id,
          license,
          reason: `explicit DENY entry`,
        });
        continue;
      }

      if (ALLOW.has(license)) continue;
      const verified = license === "Unknown" ? VERIFIED_LICENSES.get(id) : undefined;
      if (verified && ALLOW.has(verified)) {
        const notice = readFileSync(new URL("../public/licenses/utexo-rgb-lib-wasm.txt", import.meta.url));
        if (createHash("sha256").update(notice).digest("hex") !==
            "8295b7e63fbb3db4b2c990752f94e44e41e91fea12b0cd251ba1da9e0f23d5f6") {
          violations.push({ id, license, reason: "verified license notice missing or changed" });
          continue;
        }
        console.log(`✓ ${id}  ${verified} (verified release source; bundled license notice)`);
        continue;
      }

      const exception = EXCEPTIONS.get(id);
      if (exception && exception.license === license) {
        // Documented exception — print so reviewers see what's living
        // under the policy carve-out.
        console.warn(
          `! ${id}  ${license}  (exception, blocks gate ${exception.blocksGate})`,
        );
        continue;
      }

      violations.push({ id, license });
    }
  }

  if (wantsReport) {
    console.log(`\nLicense tally — ${total} prod packages:`);
    const sorted = [...tally.entries()].sort((a, b) => b[1] - a[1]);
    for (const [license, n] of sorted) {
      const status = ALLOW.has(license) ? "✓" : "!";
      console.log(`  ${status} ${String(n).padStart(4)}  ${license}`);
    }
    console.log("");
  }

  if (violations.length > 0) {
    console.error(
      `\n✗ License audit failed — ${violations.length} disallowed dependency license${
        violations.length === 1 ? "" : "s"
      }:`,
    );
    for (const { id, license, reason } of violations) {
      console.error(`    ${id}  ${license}${reason ? `  (${reason})` : ""}`);
    }
    console.error(
      "\n  Resolve by: removing the dep, replacing it with an allowed-license\n" +
        "  alternative, pinning to an earlier (allowed-license) version via\n" +
        "  pnpm.overrides, or — if there's a real business reason — adding an\n" +
        "  EXCEPTIONS entry with a rationale and a follow-up issue link in\n" +
        "  scripts/check-licenses.mjs.",
    );
    process.exit(1);
  }

  console.log(
    `✓ License audit passed — ${total} prod dependencies, all allowed, source-verified, or under a documented exception.`,
  );
}

main();
