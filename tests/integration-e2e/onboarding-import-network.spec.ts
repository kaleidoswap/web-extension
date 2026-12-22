import { test, expect, openPopup } from "../fixtures/extension";
import { OnboardingPage } from "../helpers/page-objects/onboarding";
import { TEST_PASSWORD } from "./helpers/_helpers";

test("preserves test networks when an import is resumed after closing the popup", async ({
  context,
  extensionId,
}) => {
  test.setTimeout(180_000);
  let page = await openPopup(context, extensionId);
  const onboarding = new OnboardingPage(page);
  await onboarding.waitForReadyState();
  await onboarding.clickImportWallet();
  await page
    .getByTestId("import-network-set")
    .getByRole("button", { name: /Test networks/ })
    .click();
  await onboarding.enterImportMnemonic("abandon ".repeat(11) + "about");
  await onboarding.setPassword(TEST_PASSWORD);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page
    .getByRole("button", { name: "Skip for now", exact: true })
    .waitFor({ timeout: 60_000 });
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const value = await chrome.storage.local.get("popupUiState");
        return JSON.parse(value.popupUiState).importNetworkSet;
      }),
    )
    .toBe("test");
  await page.close();
  page = await openPopup(context, extensionId);
  await page.getByPlaceholder("Password", { exact: true }).fill(TEST_PASSWORD);
  await page.getByRole("button", { name: "Unlock Wallet" }).click();
  // Resume the import and reach network persistence, without using any funds.
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const stored = await page.evaluate(
      async () => (await chrome.storage.local.get("protocols")).protocols,
    );
    if (stored?.spark?.network === "regtest" && stored?.rgbL1?.network === "mutinynet") break;
    const skip = page.getByRole("button", { name: "Skip for now", exact: true });
    if (await skip.isVisible()) await skip.click();
    else {
      const next = page.getByRole("button", { name: "Continue", exact: true });
      if (await next.isVisible()) await next.click();
    }
    await page.waitForTimeout(500);
  }
  await expect
    .poll(() =>
      page.evaluate(
        async () => (await chrome.storage.local.get("protocols")).protocols?.rgbL1?.network,
      ),
    )
    .toBe("mutinynet");
  const networks = await page.evaluate(
    async () => (await chrome.storage.local.get("protocols")).protocols,
  );
  expect(networks.spark.network).toBe("regtest");
  expect(networks.arkade.network).toBe("signet");
  expect(networks.liquid.network).toBe("testnet");
});
