import { expect, test } from "./fixtures/extension";
import { openDashboard } from "./helpers/dashboard-fixture";

test.describe("Liquid asset receive", () => {
  test("a new Liquid asset is drawn as Liquid, not RGB or Bitcoin on-chain", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId, { connectLiquid: true });

    await page.locator('[data-testid="dashboard-action-deposit"]').first().click();
    await page.getByText("Add an asset", { exact: true }).click();
    await page.getByTestId("deposit-new-asset-liquid").click();

    await expect(page.getByText("tlq1qqfixtureliquidaddressforplaywright").first()).toBeVisible();
    await expect(page.locator('image[href="/icons/liquid/logo-liquid.svg"]')).toHaveCount(1);
    await expect(page.locator('image[href*="/icons/rgb/"], img[src*="/icons/rgb/"]')).toHaveCount(
      0,
    );
    await expect(page.locator('img[src*="/icons/bitcoin/"]')).toHaveCount(0);
  });
});
