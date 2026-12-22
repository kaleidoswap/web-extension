/**
 * Shared utilities for the integration test suites under tests/integration/.
 *
 * Every test in this folder is OPT-IN behind a `*_INTEGRATION=true` gate and
 * needs a funded mnemonic + a network selection. The patterns below were
 * inlined in each test file before this module existed.
 */

import "dotenv/config";

export type SparkNetwork = "mainnet" | "regtest" | "testnet" | "signet";
export type ArkadeNetwork = "signet" | "mainnet";

/**
 * Throw a clear, actionable error when an integration suite is missing its
 * funded test mnemonic. Both `SPARK_MNEMONIC`/`ARKADE_MNEMONIC` and the
 * shared `TEST_MNEMONIC` fallback are checked.
 */
export function resolveMnemonic(
  primaryEnv: "SPARK_MNEMONIC" | "ARKADE_MNEMONIC",
  suiteName: string,
): string {
  const mnemonic =
    process.env[primaryEnv]?.trim() || process.env.TEST_MNEMONIC?.trim();
  if (!mnemonic) {
    throw new Error(
      `${primaryEnv} or TEST_MNEMONIC env var must be set for the ${suiteName} integration suite. ` +
        "See tests/integration/README.md.",
    );
  }
  return mnemonic;
}

const SPARK_NETWORKS: ReadonlySet<SparkNetwork> = new Set([
  "mainnet",
  "regtest",
  "testnet",
  "signet",
]);

export function resolveSparkNetwork(
  fallback: SparkNetwork = "regtest",
  envVar: string = "SPARK_NETWORK",
): SparkNetwork {
  const raw = (process.env[envVar] ?? fallback).trim().toLowerCase();
  if (SPARK_NETWORKS.has(raw as SparkNetwork)) return raw as SparkNetwork;
  throw new Error(`Unsupported ${envVar}: ${raw}`);
}

export function resolveArkadeNetwork(
  fallback: ArkadeNetwork = "signet",
): ArkadeNetwork {
  const raw = (process.env.ARKADE_NETWORK ?? fallback).trim().toLowerCase();
  if (raw === "signet" || raw === "mainnet") return raw;
  throw new Error(`Unsupported ARKADE_NETWORK: ${raw}`);
}

/**
 * Parse a positive integer env var. Falls back to `fallback` when unset/empty.
 * Returns `fallback` (does not throw) for invalid/non-positive inputs — these
 * env vars exist purely as tuning knobs, so an unparseable value should fall
 * through to the documented default rather than abort the suite.
 */
export function parsePositiveInt(
  value: string | undefined,
  fallback: number,
): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.floor(parsed);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
