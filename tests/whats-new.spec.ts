import { expect, test } from "./fixtures/extension";
import { openDashboard } from "./helpers/dashboard-fixture";

test("shows the release notes once after an update", async ({ context, extensionId }) => {
  const [background] = context.serviceWorkers();
  await background.evaluate(() => chrome.storage.local.set({ whatsNewFrom: "1.0.2.1000" }));
  const page = await openDashboard(context, extensionId);

  const sheet = page.getByTestId("whats-new-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText("Version 1.0.4");
  await page.setViewportSize({ width: 400, height: 600 });
  await page.screenshot({ path: test.info().outputPath("whats-new.png") });
  await sheet.getByRole("button", { name: "Got it" }).click();
  await expect(sheet).toBeHidden();
  await expect
    .poll(() => background.evaluate(() => chrome.storage.local.get("whatsNewFrom")))
    .toEqual({});
});

test("waits for the terms notice", async ({ context, extensionId }) => {
  const [background] = context.serviceWorkers();
  await background.evaluate(() => chrome.storage.local.set({ whatsNewFrom: "1.0.2.1000" }));
  const page = await openDashboard(context, extensionId, { showBetaNotice: true });

  await expect(page.getByRole("button", { name: "I understand" })).toBeVisible();
  await expect(page.getByTestId("whats-new-sheet")).toHaveCount(0);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "I understand" }).click();
  await expect(page.getByTestId("whats-new-sheet")).toBeVisible();
});

test("About shows the notes again", async ({ context, extensionId }) => {
  const page = await openDashboard(context, extensionId);
  await expect(page.getByTestId("whats-new-sheet")).toHaveCount(0);
  await page.getByRole("button", { name: "Settings" }).last().click();
  await page.getByText("About", { exact: true }).click();
  await page.getByRole("button", { name: /What's new/ }).click();
  await expect(page.getByTestId("whats-new-sheet")).toContainText("Version 1.0.4");
});
