import type { BrowserContext, Page } from "@playwright/test";
import { expect, openPopup, test } from "./fixtures/extension";
import { OnboardingPage } from "./helpers/page-objects/onboarding";
import { TEST_CREDENTIALS } from "./helpers/test-data";

test.use({ extensionOffline: true, screenshot: "off", video: "off", trace: "off" });

async function openBackup(context: BrowserContext, extensionId: string) {
  const page = await openPopup(context, extensionId, {
    beforeGoto: async (popup) => {
      await popup.clock.install();
      await popup.addInitScript(() => {
        // Keep the generated phrase inside this page and off the system clipboard.
        let text = "";
        Object.defineProperty(navigator, "clipboard", {
          value: {
            readText: async () => text,
            writeText: async (value: string) => {
              text = value;
            },
          },
        });
      });
    },
  });
  const onboarding = new OnboardingPage(page);
  await onboarding.clickCreateNewWallet();
  await onboarding.completePasswordSetup(TEST_CREDENTIALS.password);
  await page.getByRole("button", { name: "Reveal" }).click();
  // Don't let slow CI workers advance the timer between user actions.
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(new Date(now + 60_000));
  return page;
}

async function copyPhrase(page: Page) {
  await page.getByRole("button", { name: "Copy to clipboard" }).click();
  await expect
    .poll(() =>
      page.evaluate(async () => (await navigator.clipboard.readText()).split(" ").length === 12),
    )
    .toBe(true);
}

async function isEmpty(page: Page) {
  return page.evaluate(async () => (await navigator.clipboard.readText()) === "");
}

test("copy expires thirty seconds after the most recent copy", async ({ context, extensionId }) => {
  const page = await openBackup(context, extensionId);
  await copyPhrase(page);
  await page.clock.fastForward(20_000);
  await copyPhrase(page);
  await page.clock.fastForward(29_999);
  expect(await isEmpty(page)).toBe(false);
  await page.clock.fastForward(1);
  await expect.poll(() => isEmpty(page)).toBe(true);
});

test("leaving backup clears the copy and preserves later clipboard contents", async ({
  context,
  extensionId,
}) => {
  const page = await openBackup(context, extensionId);
  await page.getByRole("checkbox").check();
  await copyPhrase(page);
  await page.evaluate(() => navigator.clipboard.writeText("a later copy"));
  await page.clock.fastForward(30_000);
  expect(
    await page.evaluate(async () => (await navigator.clipboard.readText()) === "a later copy"),
  ).toBe(true);
  await copyPhrase(page);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect.poll(() => isEmpty(page)).toBe(true);
});
