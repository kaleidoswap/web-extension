import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures/extension";
import { networkUi, openDashboard } from "./helpers/dashboard-fixture";

/** Screenshot once the dialog's open transition has finished. */
async function snap(page: Page, name: string) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );
  await page.screenshot({ path: `test-results/network-mini-dashboard-${name}.png` });
}

test.describe("Network mini dashboard", () => {
  test("RGB on-chain chip shows UTXO classes and assets, with settings as its only action", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId);
    const { chip, dialog } = networkUi(page);

    await chip("RGB_L1").click();
    const dashboard = dialog.getByTestId("network-dashboard-RGB_L1");
    await expect(dashboard).toBeVisible();
    await expect(dashboard.getByText("Colored", { exact: true }).first()).toBeVisible();
    await expect(dashboard.getByText("Colorable", { exact: true }).first()).toBeVisible();
    await expect(dashboard.getByText("120,000 sats").first()).toBeVisible();
    await expect(dashboard.getByText("TST")).toBeVisible();

    // Nothing scrolls sideways, at the dialog or inside its scroll area.
    const content = page.getByRole("dialog");
    const overflow = await content.evaluate((el) =>
      Math.max(
        el.scrollWidth - el.clientWidth,
        ...[...el.querySelectorAll<HTMLElement>(".no-scrollbar")].map(
          (viewport) => viewport.scrollWidth - viewport.clientWidth,
        ),
      ),
    );
    expect(overflow).toBeLessThanOrEqual(0);

    // The chip only informs: actions live in the network's settings.
    await expect(dashboard.getByTestId("network-dashboard-create-utxos")).toHaveCount(0);
    await expect(dashboard.getByTestId("network-dashboard-issue-rgb")).toHaveCount(0);
    await expect(dashboard.getByText("Coming soon")).toHaveCount(0);
    await expect(dialog.getByTestId("account-status-edit-RGB_L1")).toBeVisible();
    await snap(page, "rgb");
  });

  test("issues an Arkade asset from Arkade settings, reached from the chip", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId);
    const { chip, dialog } = networkUi(page);

    await chip("ARKADE").click();
    await expect(dialog.getByTestId("network-dashboard-issue-arkade")).toHaveCount(0);
    await dialog.getByTestId("account-status-edit-ARKADE").click();

    await page.getByTestId("arkade-settings-issue-asset").click();
    await page.getByTestId("arkade-settings-issue-asset-ticker").fill("ARKX");
    await page.getByTestId("arkade-settings-issue-asset-name").fill("Ark Example");
    await page.getByTestId("arkade-settings-issue-asset-supply").fill("21000000");
    await page.getByTestId("arkade-settings-issue-asset-submit").click();
    await expect(page.getByText("ark:issued-by-playwright", { exact: true })).toBeVisible();
  });

  test("Arkade chip lists VTXOs and pending boarding", async ({ context, extensionId }) => {
    const page = await openDashboard(context, extensionId);
    const { chip, dialog } = networkUi(page);

    await chip("ARKADE").click();
    const dashboard = dialog.getByTestId("network-dashboard-ARKADE");
    await expect(dashboard.getByText("1 · Settled")).toBeVisible();
    await expect(dashboard.getByText("1 · Preconfirmed")).toBeVisible();
    await expect(dashboard.getByText("Awaiting confirmation (1)")).toBeVisible();
    await snap(page, "arkade");
  });

  test("Spark and Liquid chips show balance, assets and recent activity", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId, {
      includeUsdb: true,
      connectLiquid: true,
    });
    const { chip, dialog } = networkUi(page);

    await chip("SPARK").click();
    const spark = dialog.getByTestId("network-dashboard-SPARK");
    await expect(spark.getByText("USDB", { exact: true })).toBeVisible();
    await expect(spark.getByRole("button", { name: "Check L1 deposits" })).toHaveCount(0);
    await snap(page, "spark");
    await page.keyboard.press("Escape");

    await chip("LIQUID").click();
    const liquid = dialog.getByTestId("network-dashboard-LIQUID");
    await expect(liquid.getByText("+25,000 sats")).toBeVisible();
    await snap(page, "liquid");

    await expect(liquid.getByTestId("network-dashboard-issue-liquid")).toHaveCount(0);

    // Issuance moved to Liquid settings; it needs an issuer domain for the contract.
    await dialog.getByTestId("account-status-edit-LIQUID").click();
    await page.getByTestId("liquid-settings-issue-asset").click();
    await page.getByTestId("liquid-settings-issue-asset-ticker").fill("usd-k");
    await page.getByTestId("liquid-settings-issue-asset-name").fill("Kaleido Dollar");
    await page.getByTestId("liquid-settings-issue-asset-precision").fill("2");
    await page.getByTestId("liquid-settings-issue-asset-supply").fill("1000");
    await page.getByTestId("liquid-settings-issue-asset-submit").click();
    await expect(page.getByRole("alert")).toContainText("domain");
    await page.getByTestId("liquid-settings-issue-asset-domain").fill("kaleidoswap.com");
    await page.getByTestId("liquid-settings-issue-asset-submit").click();
    await expect(page.getByText("liquid:issued-by-playwright", { exact: true })).toBeVisible();
  });
});
