/**
 * Create-wallet onboarding through the real extension popup.
 *
 * The faucet-funded specs all onboard via the IMPORT path (they need a known
 * mnemonic). This one drives the CREATE path — the wallet generates a fresh
 * mnemonic, so it exercises the backup step (reveal + confirm) that import
 * skips, plus the RGB-setup choice and the post-setup lock/unlock — and then
 * asserts the freshly created wallet is actually usable (reaches the dashboard
 * and opens the Deposit screen).
 *
 * No funds or network: this is a pure-UI flow, so it runs unconditionally
 * (no faucet, no *_INTEGRATION gate).
 */

import { test, expect, openPopup } from "../fixtures/extension";
import { OnboardingPage } from "../helpers/page-objects/onboarding";
import { DashboardPage } from "../helpers/page-objects/dashboard";
import { DepositPage } from "../helpers/page-objects/deposit";
import { TEST_PASSWORD } from "./helpers/_helpers";

test.describe("Onboarding — create wallet", () => {
  test("generates a new wallet, completes backup + setup, and lands on a usable dashboard", async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(3 * 60_000);

    const page = await openPopup(context, extensionId);

    // Drives: welcome → Create New Wallet → password → backup (reveal +
    // confirm) → [passkey/RGB-mode/RLN] → [lock → unlock] → dashboard.
    await new OnboardingPage(page).completeCreateOnboarding(TEST_PASSWORD);

    const dashboard = new DashboardPage(page);
    await dashboard.waitForDashboard(60_000);
    expect(
      await dashboard.isOnDashboard(),
      "a freshly created wallet should land on the dashboard (deposit/withdraw/swap actions present)",
    ).toBe(true);

    // Usable = the unlocked wallet can navigate into a real feature screen.
    // Assert the Deposit asset-selection screen renders (BTC asset chip) —
    // deliberately NOT generating an address, which would pull in a live
    // protocol connect + indexer; that path is covered by the funded specs.
    await dashboard.clickDeposit();
    await new DepositPage(page).waitForDeposit();
  });

  test("creates a wallet on test networks from the accounts step", async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(3 * 60_000);
    const page = await openPopup(context, extensionId);
    await new OnboardingPage(page).completeCreateOnboarding(TEST_PASSWORD, false, {
      testNetworks: true,
    });
    await new DashboardPage(page).waitForDashboard(60_000);
    const networks = await page.evaluate(
      async () => (await chrome.storage.local.get("protocols")).protocols,
    );
    expect(networks.rgbL1.network).toBe("mutinynet");
    expect(networks.spark.network).toBe("regtest");
    expect(networks.liquid.network).toBe("testnet");
  });
});
