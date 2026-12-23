/**
 * Live Spark (regtest, BTC) deposit → withdraw round-trip, driven entirely
 * through real extension popups. See tests/integration-e2e/README.md.
 *
 * IN-BROWSER FAUCET model (differs from RGB-L1/Liquid). The Spark SDK
 * (@buildonspark/spark-sdk) is browser-first — its claimed leaf balance is
 * persisted in IndexedDB and does not reconstruct from the seed on a fresh
 * headless Node reconnect — so a Node faucet can't reliably spend it. Here the
 * faucet is itself a real popup: a third wallet (FAUCET_MNEMONIC_B64 /
 * FAUCET_MNEMONIC_B64) that funds a fresh, single-use Alice by sending to her
 * Spark-native address (sparkrt1… on regtest) through the actual Withdraw UI —
 * an instant
 * Spark-to-Spark transfer, no on-chain confirmation. Alice then sweeps
 * everything back to the faucet's own Spark address (the fund recovery). Every
 * L2 operation runs in the browser, where the SDK is designed to work.
 *
 * Requires a build with `VITE_SPARK_DEFAULT_NETWORK=regtest` so the popups and
 * the regtest faucet agree on the network (see the CI job / README).
 */

import { test, expect, launchSecondaryExtensionContext } from "../fixtures/extension";
import { generateFreshMnemonic } from "./helpers/faucet";
import { isIntegrationEnabled, resolveFaucetMnemonic, TEST_PASSWORD } from "./helpers/_helpers";
import { importWalletPopup, getPopupReceiveAddress, popupWithdraw } from "./helpers/popup-faucet";

const integrationEnabled = isIntegrationEnabled("SPARK_INTEGRATION");

// Never capture traces/screenshots/videos — this spec imports a funded faucet mnemonic.
test.use({ trace: "off", screenshot: "off", video: "off" });

test.describe("Spark (regtest) — in-browser faucet deposit / withdraw", () => {
  test.skip(
    !integrationEnabled,
    "SPARK_INTEGRATION is not set to true — see tests/integration-e2e/README.md",
  );

  // Kept small: a run that dies between funding Alice and the sweep-back leaks
  // the funded amount (fresh mnemonic discarded). The sweep-back sends Alice's
  // whole balance so a passing run returns the faucet's funds.
  const FUND_AMOUNT_SATS = 5_000;

  test("faucet popup funds Alice → Alice deposits & sweeps back to faucet", async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(20 * 60_000);

    let faucetContext:
      | Awaited<ReturnType<typeof launchSecondaryExtensionContext>>["context"]
      | undefined;

    try {
      const faucetMnemonic = resolveFaucetMnemonic("spark");
      const aliceMnemonic = generateFreshMnemonic();

      // --- Faucet: its own popup + Spark receive address (sweep-back target) ---
      const faucetLaunch = await launchSecondaryExtensionContext();
      faucetContext = faucetLaunch.context;
      const faucet = await importWalletPopup(
        faucetLaunch.context,
        faucetLaunch.extensionId,
        faucetMnemonic,
        TEST_PASSWORD,
      );
      const faucetAddress = await getPopupReceiveAddress(faucet, "spark", TEST_PASSWORD);
      expect(faucetAddress, "faucet Spark-native address (sparkrt1…)").toMatch(/^spark/);

      // --- Alice: fresh wallet in the default context + Spark address ---
      const alice = await importWalletPopup(context, extensionId, aliceMnemonic, TEST_PASSWORD);
      const aliceAddress = await getPopupReceiveAddress(alice, "spark", TEST_PASSWORD);
      expect(aliceAddress, "Alice Spark-native address (sparkrt1…)").toMatch(/^spark/);

      // --- Faucet → Alice via the real Withdraw UI (instant Spark transfer) ---
      await popupWithdraw(faucet, aliceAddress, FUND_AMOUNT_SATS, TEST_PASSWORD);

      // --- Alice sweeps back to the faucet (recovers the funds) ---
      await popupWithdraw(alice, faucetAddress, "max", TEST_PASSWORD, {
        refreshRounds: 12,
      });
    } finally {
      await faucetContext?.close().catch(() => undefined);
    }
  });
});
