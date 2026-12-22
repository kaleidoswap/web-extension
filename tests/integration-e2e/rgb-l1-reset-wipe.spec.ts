/**
 * Settings → Reset wallet leaves no RGB wallet data in the browser: rgb-lib's
 * IndexedDB store is deleted, and a wallet imported afterwards connects RGB-L1
 * on a fresh store. Needs the live Mutinynet indexer (RGB_L1_INTEGRATION=true).
 */
import { test, expect, openPopup } from "../fixtures/extension";
import { OnboardingPage } from "../helpers/page-objects/onboarding";
import { isIntegrationEnabled, TEST_PASSWORD } from "./helpers/_helpers";

// Public test vector: never funded.
const SEED =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const rgbDbs = (page: import("@playwright/test").Page) =>
  page.evaluate(async () =>
    (await indexedDB.databases())
      .map((d) => d.name ?? "")
      .filter((n) => /rgb[-_]?l1|rgb.?lib/i.test(n)),
  );

test.skip(
  !isIntegrationEnabled("RGB_L1_INTEGRATION"),
  "RGB_L1_INTEGRATION is not set to true — see tests/integration-e2e/README.md",
);

test("Reset wallet deletes rgb-lib's store and a new import connects RGB-L1", async ({
  context,
  extensionId,
}) => {
  test.setTimeout(300_000);
  const page = await openPopup(context, extensionId);
  await new OnboardingPage(page).completeImportOnboarding(SEED, TEST_PASSWORD);
  await expect.poll(() => rgbDbs(page), { timeout: 60_000 }).not.toEqual([]);

  await page.evaluate(async () => {
    await chrome.runtime.sendMessage({ action: "WALLET_RESET", data: {} });
    await chrome.storage.local.clear();
    await chrome.storage.session.clear();
  });
  await expect.poll(() => rgbDbs(page), { timeout: 60_000 }).toEqual([]);

  await page.reload();
  await new OnboardingPage(page).completeImportOnboarding(SEED, TEST_PASSWORD);
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const r = (await chrome.runtime.sendMessage({
            action: "GET_WALLET_STATE",
            data: {},
          })) as {
            protocols?: { rgbL1?: string };
          };
          return r?.protocols?.rgbL1;
        }),
      { timeout: 120_000 },
    )
    .toBe("connected");
});
