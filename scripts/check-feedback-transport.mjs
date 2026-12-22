#!/usr/bin/env node
/**
 * Check that the build contains the configured feedback transport.
 * Local builds may use mailto when no Web3Forms key is configured.
 * Release builds require the configured value in the output. Enable
 * strict mode with CI_COMMIT_TAG or REQUIRE_FEEDBACK_TRANSPORT=1.
 *
 * Run after a build (`pnpm build`). Exits 1 on any finding.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ENV_VAR = "VITE_WEB3FORMS_ACCESS_KEY";
const DIST_DIR = path.resolve(process.cwd(), "dist");

/**
 * Where the key is read from, in the same order Vite resolves it: a real
 * environment variable wins, then `.env`. `loadEnv(mode, cwd, "")` in
 * vite.config.ts has an empty prefix, so a CI/CD variable of this name reaches
 * the build without any further plumbing — which is why adding it to CI is the
 * whole fix.
 */
export function resolveAccessKey(cwd = process.cwd()) {
  const fromEnv = process.env[ENV_VAR];
  if (fromEnv) return fromEnv.trim();

  const envFile = path.resolve(cwd, ".env");
  if (!fs.existsSync(envFile)) return "";
  for (const line of fs.readFileSync(envFile, "utf8").split("\n")) {
    const match = line.match(new RegExp(`^\\s*${ENV_VAR}\\s*=\\s*(.*)$`));
    if (match) return match[1].trim().replace(/^["']|["']$/g, "");
  }
  return "";
}

/** Emitted bundles only — `.map` files would match the key without shipping it. */
function distBundles(distDir) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".js")) out.push(full);
    }
  };
  walk(distDir);
  return out;
}

export function runFeedbackTransportCheck({
  distDir = DIST_DIR,
  accessKey = resolveAccessKey(),
  strict = Boolean(process.env.CI_COMMIT_TAG) || process.env.REQUIRE_FEEDBACK_TRANSPORT === "1",
} = {}) {
  const base = { transport: accessKey ? "web3forms" : "mailto", strict, carriers: [] };

  if (!accessKey) {
    return {
      ...base,
      ok: !strict,
      error: strict
        ? `${ENV_VAR} is empty — this build falls back to mailto: and will not deliver feedback. ` +
          `Set it as a CI/CD variable on the project (it is a public form key, embedded in the bundle by design).`
        : "",
    };
  }

  if (!fs.existsSync(distDir)) {
    return {
      ...base,
      ok: false,
      error: `dist/ missing — run \`pnpm build\` before \`pnpm check:feedback-transport\`.`,
    };
  }

  const carriers = distBundles(distDir).filter((file) =>
    fs.readFileSync(file, "utf8").includes(accessKey),
  );

  return {
    ...base,
    carriers: carriers.map((file) => path.relative(distDir, file)),
    ok: carriers.length > 0,
    error:
      carriers.length > 0
        ? ""
        : `${ENV_VAR} resolves to a key here, but no bundle in dist/ carries it. Either the ` +
          `build ran with a different value — \`${ENV_VAR}= pnpm build\` empties it for that shell, ` +
          `and the shell wins over .env — so rebuild and re-check; or, if a plain \`pnpm build\` ` +
          `still fails this, the build-time \`define\` replacement broke: check ` +
          `"process.env.${ENV_VAR}" in vite.config.ts and build-scripts.js.`,
  };
}

function main() {
  const { ok, error, transport, carriers, strict } = runFeedbackTransportCheck();

  if (!ok) {
    console.error(`\n✗ ${error}\n`);
    process.exit(1);
  }

  if (transport === "mailto") {
    console.warn(
      `⚠ ${ENV_VAR} is empty — feedback falls back to mailto:. Fine for a local build; ` +
        `a tag pipeline fails on this.`,
    );
    return;
  }

  console.log(
    `✓ feedback transport = web3forms${strict ? " (strict)" : ""} — key present in ${carriers.join(", ")}.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
