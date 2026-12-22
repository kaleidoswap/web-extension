/**
 * Shared gating utilities for tests/integration-e2e/ — mirrors
 * tests/integration/_helpers.ts. Every suite here is OPT-IN behind a
 * `*_INTEGRATION=true` gate and needs a funded faucet mnemonic.
 */

import "dotenv/config";

/**
 * The faucet wallet's BIP39 mnemonic.
 *
 * A single test phrase derives a separate account for each protocol.
 * FAUCET_MNEMONIC_B64 takes precedence over FAUCET_MNEMONIC. Both values
 * are sensitive and must stay out of logs and browser bundles.
 */
export function resolveFaucetMnemonic(suiteName: string): string {
  const encoded = process.env.FAUCET_MNEMONIC_B64?.trim();
  const mnemonic = encoded
    ? Buffer.from(encoded, "base64").toString("utf8").trim()
    : process.env.FAUCET_MNEMONIC?.trim();

  if (!mnemonic) {
    throw new Error(
      `FAUCET_MNEMONIC_B64 (preferred, maskable) or FAUCET_MNEMONIC must be set for the ` +
        `${suiteName} integration-e2e suite. See tests/integration-e2e/README.md.`,
    );
  }

  // A truncated or mis-pasted base64 value decodes to garbage rather than
  // failing, which would show up much later as an unfundable address.
  const words = mnemonic.split(/\s+/).filter(Boolean);
  if (words.length < 12) {
    throw new Error(
      `The faucet mnemonic decoded to ${words.length} words, expected at least 12 — ` +
        "check FAUCET_MNEMONIC_B64 is complete base64 of the phrase.",
    );
  }

  return mnemonic;
}

export function isIntegrationEnabled(envVar: string): boolean {
  return process.env[envVar] === "true";
}

export const TEST_PASSWORD = "IntegrationE2E-Test-Pw1!";
