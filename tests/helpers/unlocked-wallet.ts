import type { BrowserContext, Page } from "@playwright/test";

import { expect, lockWallet, openPopup } from "../fixtures/extension";
import { LockScreenPage } from "./page-objects/lock-screen";
import { OnboardingPage } from "./page-objects/onboarding";
import { TEST_CREDENTIALS } from "./test-data";

/**
 * Create a wallet through the popup and leave the background unlocked, so a
 * site's connect request meets neither NO_WALLET nor an unlock prompt.
 *
 * Onboarding ends by locking the wallet, and whether the page object lands on
 * the dashboard before or after that lock is a race. An explicit lock, reload
 * and unlock makes "unlocked" deterministic.
 *
 * Seed per-site storage (permissions etc.) only after this returns:
 * onboarding writes wallet state over `chrome.storage.local`.
 */
export async function onboardUnlockedWallet(
  context: BrowserContext,
  extensionId: string,
): Promise<Page> {
  const page = await openPopup(context, extensionId);
  await new OnboardingPage(page).completeOnboarding(TEST_CREDENTIALS.password);
  await lockWallet(page);
  await page.reload({ waitUntil: "domcontentloaded" });
  await new LockScreenPage(page).unlock(TEST_CREDENTIALS.password);
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const state = (await chrome.runtime.sendMessage({ action: "GET_WALLET_STATE" })) as {
            walletStatus?: string;
          };
          return state?.walletStatus;
        }),
      { timeout: 30_000 },
    )
    .not.toBe("locked");
  return page;
}
