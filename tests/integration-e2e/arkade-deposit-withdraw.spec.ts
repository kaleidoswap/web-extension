/**
 * Live Arkade (signet / mutinynet, BTC VTXOs) deposit → withdraw round-trip,
 * driven entirely through real extension popups. See
 * tests/integration-e2e/README.md.
 *
 * IN-BROWSER FAUCET model (differs from RGB-L1/Liquid). The Arkade SDK
 * (@arkade-os/sdk) is browser-first — IndexedDB persistence, SSE settlement,
 * background settle-poll loops — so a short-lived Node faucet can't reliably
 * spend a VTXO balance. Here the faucet is itself a real popup: a third wallet
 * (FAUCET_MNEMONIC_B64) that funds a fresh, single-use
 * Alice by sending through the actual Withdraw UI. Alice deposits (real Deposit
 * screen, Arkade chip → tark1), then sweeps everything back to the faucet's own
 * Arkade address — the sweep-back IS the fund recovery. Every L2 operation runs
 * in the browser, where the SDK is designed to work.
 *
 * Requires a build with `VITE_ARKADE_DEFAULT_NETWORK=signet` so the popups and
 * the signet faucet agree on the network (see the CI job / README).
 */

import { test, expect, launchSecondaryExtensionContext } from "../fixtures/extension";
import { generateFreshMnemonic } from "./helpers/faucet";
import { isIntegrationEnabled, resolveFaucetMnemonic, TEST_PASSWORD } from "./helpers/_helpers";
import { importWalletPopup, getPopupReceiveAddress, popupWithdraw } from "./helpers/popup-faucet";

const integrationEnabled = isIntegrationEnabled("ARKADE_INTEGRATION");

// Never capture traces/screenshots/videos — this spec imports a funded faucet mnemonic.
test.use({ trace: "off", screenshot: "off", video: "off" });

test.describe("Arkade (signet) — in-browser faucet deposit / withdraw", () => {
  test.skip(
    !integrationEnabled,
    "ARKADE_INTEGRATION is not set to true — see tests/integration-e2e/README.md",
  );

  // Kept modest: a run that dies between funding Alice and the sweep-back leaks
  // the funded amount (fresh mnemonic discarded), so small amounts cap the drain
  // per failed run. Each hop keeps headroom for Arkade's (small) VTXO fees.
  const FUND_AMOUNT_SATS = 50_000;
  const SWEEP_BACK_SATS = 40_000;

  test("faucet popup funds Alice → Alice deposits & sweeps back to faucet", async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(20 * 60_000);

    let faucetContext:
      | Awaited<ReturnType<typeof launchSecondaryExtensionContext>>["context"]
      | undefined;

    try {
      const faucetMnemonic = resolveFaucetMnemonic("arkade");
      const aliceMnemonic = generateFreshMnemonic();

      // --- Faucet: its own popup + Arkade receive address (sweep-back target) ---
      const faucetLaunch = await launchSecondaryExtensionContext();
      faucetContext = faucetLaunch.context;
      const faucet = await importWalletPopup(
        faucetLaunch.context,
        faucetLaunch.extensionId,
        faucetMnemonic,
        TEST_PASSWORD,
      );
      const faucetAddress = await getPopupReceiveAddress(faucet, "arkade", TEST_PASSWORD);
      expect(faucetAddress, "faucet Arkade address should be a tark1 signet address").toContain(
        "tark1",
      );

      // --- Alice: fresh wallet in the default context + Arkade deposit address ---
      const alice = await importWalletPopup(context, extensionId, aliceMnemonic, TEST_PASSWORD);
      const aliceAddress = await getPopupReceiveAddress(alice, "arkade", TEST_PASSWORD);
      expect(aliceAddress, "Alice Arkade address should be a tark1 signet address").toContain(
        "tark1",
      );

      // --- Faucet → Alice via the real Withdraw UI ---
      await popupWithdraw(faucet, aliceAddress, FUND_AMOUNT_SATS, TEST_PASSWORD);

      // --- Alice sweeps back to the faucet (this recovers the funds) ---
      // Extra refresh rounds: Alice must first see the just-arrived VTXO in her
      // own popup's balance sync before Withdraw's Review Payment enables.
      await popupWithdraw(alice, faucetAddress, SWEEP_BACK_SATS, TEST_PASSWORD, {
        refreshRounds: 12,
      });
    } finally {
      await faucetContext?.close().catch(() => undefined);
    }
  });
});
