import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "./fixtures/extension";
import { assetCardByName, openDashboard } from "./helpers/dashboard-fixture";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "collectibles");
const media = (name: string) => readFileSync(join(FIXTURES, name)).toString("base64");
const collectibles = { udaPng: media("uda.png"), cfaPng: media("cfa.png") };
const shot = (name: string) => test.info().outputPath(`${name}.png`);

test.describe("RGB collectibles", () => {
  test("keeps collectibles out of the asset list and shows them as an image grid", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId, { collectibles });

    await expect(assetCardByName(page, "Test Asset")).toBeVisible();
    await expect(page.getByText("Kaleido Genesis #1", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Sent Away #7", { exact: true })).toHaveCount(0);
    await expect(page.getByTestId("dashboard-view-collectibles")).toContainText("2");
    await page.screenshot({ path: shot("dashboard") });

    await page.getByTestId("dashboard-view-collectibles").click();
    const grid = page.getByTestId("collectible-grid");
    await expect(grid.getByTestId("collectible-tile")).toHaveCount(2);
    await expect(grid.getByText("Sent Away #7")).toHaveCount(0);
    await expect(grid.locator('img[alt="Kaleido Genesis #1"]')).toBeVisible();
    await expect(grid.locator('img[alt="Trading Cards S1"]')).toBeVisible();
    await expect(grid.getByText(/^×\d+$/)).toBeVisible();
    await expect(page.getByTestId("dashboard-asset-list")).toBeHidden();
    await page.waitForTimeout(300);
    await page.screenshot({ path: shot("collectibles-grid") });

    await grid.getByTestId("collectible-tile").first().click();
    const card = page.getByTestId("collectible-card");
    await expect(card).toBeVisible();
    await expect(card.getByText("Collectible", { exact: true })).toBeVisible();
    await expect(card.getByText(/One of one/)).toBeVisible();
    await expect(card.locator('img[alt="Kaleido Genesis #1"]')).toBeVisible();
    await expect(card.locator("img")).toHaveCount(2);
    await expect(
      page.getByTestId("asset-details-card").getByText("UDA", { exact: true }),
    ).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: shot("uda-detail") });
    await card.screenshot({ path: shot("uda-card") });
  });

  test("shows a CFA as a collectible series", async ({ context, extensionId }) => {
    const page = await openDashboard(context, extensionId, { collectibles });
    await page.getByTestId("dashboard-view-collectibles").click();
    await page.getByTestId("collectible-grid").getByText("Trading Cards S1").click();
    const card = page.getByTestId("collectible-card");
    await expect(card.getByText("Collectible series")).toBeVisible();
    await expect(card.locator('img[alt="Trading Cards S1"]')).toBeVisible();
    await expect(
      page.getByTestId("asset-details-card").getByText("CFA", { exact: true }),
    ).toBeVisible();
    await card.screenshot({ path: shot("cfa-card") });
  });

  test("the issue page offers the collectible schemas", async ({ context, extensionId }) => {
    const page = await openDashboard(context, extensionId, { collectibles });
    await page.evaluate(async () => {
      const raw = (await chrome.storage.local.get("popupUiState")).popupUiState as string;
      const state = JSON.parse(raw);
      await chrome.storage.local.set({
        popupUiState: JSON.stringify({ ...state, lastUnlockedView: "settings-rgb-issue" }),
      });
    });
    await page.reload();
    await expect(page.getByText("Collectible series")).toBeVisible({ timeout: 15_000 });
    await page.getByText("Collectible", { exact: true }).click();
    await expect(page.getByText("Attachments")).toBeVisible();
    await expect(page.getByLabel("Total supply")).toHaveCount(0);
    await page.getByLabel("Ticker").fill("KALEI");
    await page.getByLabel("Name").fill("Kaleido Genesis #2");
    await page.getByLabel("Description").fill("A second one of one.");
    await page.locator('input[type="file"]').first().setInputFiles(join(FIXTURES, "uda.png"));
    await expect(page.getByText("uda.png")).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({ path: shot("issue-uda"), fullPage: true });

    await page.getByText("Collectible series").click();
    await expect(page.getByLabel("Ticker")).toHaveCount(0);
    await page.waitForTimeout(400);
    await expect(page.getByLabel("Total supply")).toBeVisible();
    await page.screenshot({ path: shot("issue-cfa"), fullPage: true });
  });
});
