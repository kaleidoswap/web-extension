/**
 * In-browser faucet helpers for the Spark/Arkade integration-e2e suites.
 *
 * Unlike RGB-L1/Liquid (whose SDKs — rgb-lib-wasm / lwk — run cleanly headless
 * in Node), the Spark (@buildonspark/spark-sdk) and Arkade (@arkade-os/sdk)
 * SDKs are browser-first: they persist wallet/leaf state in IndexedDB, drive
 * settlement over SSE (EventSource), and run background settle-poll loops. A
 * short-lived Node "faucet" therefore can't reliably SPEND their L2 balances
 * (Spark's claimed balance doesn't reconstruct from seed on reconnect; Arkade's
 * Node-side coin selection can't spend the settled VTXO). So for these two
 * protocols the faucet is itself a real extension popup — a third wallet driven
 * through the actual Deposit/Withdraw UI — so every L2 operation runs in the
 * browser where the SDKs are designed to work (and are device-proven).
 */

import type { BrowserContext, Page } from "@playwright/test";
import { openPopup } from "../../fixtures/extension";
import { OnboardingPage } from "../../helpers/page-objects/onboarding";
import { DashboardPage } from "../../helpers/page-objects/dashboard";
import { DepositPage } from "../../helpers/page-objects/deposit";
import { WithdrawPage } from "../../helpers/page-objects/withdraw";

export interface PopupWallet {
  page: Page;
  dashboard: DashboardPage;
}

/** Open a popup in `context`, import `mnemonic`, and land unlocked on the dashboard. */
export async function importWalletPopup(
  context: BrowserContext,
  extensionId: string,
  mnemonic: string,
  password: string,
): Promise<PopupWallet> {
  const page = await openPopup(context, extensionId);
  await new OnboardingPage(page).completeImportOnboarding(mnemonic, password);
  const dashboard = new DashboardPage(page);
  await dashboard.waitForDashboard(60000);
  return { page, dashboard };
}

/**
 * Drive the real Deposit screen to generate this wallet's receive address for a
 * given BTC L2 account ("arkade" | "spark"), then return to the dashboard. The
 * background auto-connect for the account can still be in flight on first
 * render, so it retries once after settling.
 */
export async function getPopupReceiveAddress(
  wallet: PopupWallet,
  account: "arkade" | "spark",
  password: string,
): Promise<string> {
  const { page, dashboard } = wallet;
  const deposit = new DepositPage(page);

  const pick = async (): Promise<boolean> => {
    await dashboard.clickDeposit();
    await deposit.waitForDeposit();
    await deposit.selectBitcoin();
    if (account === "spark") return deposit.chooseSparkRouteIfVisible();
    return deposit.chooseAccountIfVisible("arkade");
  };

  await page.waitForTimeout(5000);
  let picked = await pick();
  if (!picked) {
    await dashboard.returnToDashboard(4, 30000, password);
    await page.waitForTimeout(15000);
    picked = await pick();
  }
  if (!picked) {
    throw new Error(`${account} destination chip never became selectable on the Deposit screen`);
  }
  await deposit.waitForGeneratedAddress(60000);
  const address = await deposit.getGeneratedAddress();
  if (!address) throw new Error(`No ${account} receive address was generated`);
  await dashboard.returnToDashboard(4, 30000, password);
  return address;
}

/**
 * Refresh the wallet's balances, then drive the real Withdraw screen to send
 * `sats` (or the whole spendable balance with "max") to `destination`. Returns after the send settles. `refreshRounds`
 * forces the popup's own balance sync to pick up an out-of-band deposit before
 * the amount is entered (Review Payment stays disabled while "avail." is 0).
 */
export async function popupWithdraw(
  wallet: PopupWallet,
  destination: string,
  sats: number | "max",
  password: string,
  { refreshRounds = 8 }: { refreshRounds?: number } = {},
): Promise<void> {
  const { page, dashboard } = wallet;
  await dashboard.returnToDashboard(4, 30000, password);
  for (let i = 0; i < refreshRounds; i++) {
    await dashboard.clickRefresh(5000);
  }
  await dashboard.clickWithdraw();
  const withdraw = new WithdrawPage(page);
  await withdraw.waitForWithdraw();
  await withdraw.enterDestination(destination);
  if (sats === "max") await withdraw.clickMax();
  else await withdraw.fillAmount(sats);
  await withdraw.clickReviewPayment();
  await withdraw.clickConfirmAndSend();
  await withdraw.waitForSendSettled();
}
