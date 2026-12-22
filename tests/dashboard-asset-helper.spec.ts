import { expect, test } from "./fixtures/extension";
import { openDashboard } from "./helpers/dashboard-fixture";
import { DashboardPage } from "./helpers/page-objects/dashboard";

// The live RGB-L1 specs end on DashboardPage.waitForAssetVisible; this pins
// the helper against the current dashboard layout without funded wallets.
test.describe("DashboardPage.waitForAssetVisible", () => {
  test("finds a row by name or ticker and returns its balance", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId);
    const dashboard = new DashboardPage(page);

    const byTicker = await dashboard.waitForAssetVisible("TST", { timeoutMs: 20_000 });
    expect(byTicker).toContain("Test Asset");
    expect(byTicker).toContain("10");

    const byName = await dashboard.waitForAssetVisible("Test Asset", { timeoutMs: 20_000 });
    expect(byName).toContain("TST");

    expect(
      await dashboard.waitForAssetVisible("BTC", { timeoutMs: 20_000, settled: true }),
    ).toContain("Bitcoin");
  });

  test("settled waits out a Pending row", async ({ context, extensionId }) => {
    const page = await openDashboard(context, extensionId);
    const dashboard = new DashboardPage(page);

    // The fixture's TST balance is half unconfirmed, so it stays Pending.
    await expect(
      dashboard.waitForAssetVisible("TST", { timeoutMs: 8_000, settled: true }),
    ).rejects.toThrow(/never appeared settled.*last seen: .*Test Asset/);
  });

  test("returns to the dashboard from another view first", async ({ context, extensionId }) => {
    const page = await openDashboard(context, extensionId);
    const dashboard = new DashboardPage(page);
    await dashboard.waitForReady();
    await dashboard.clickDeposit();
    await expect(dashboard.assetsHeading).toBeHidden();

    expect(await dashboard.waitForAssetVisible("TST", { timeoutMs: 30_000 })).toContain("10");
  });

  test("reports the listed rows when the asset never shows", async ({ context, extensionId }) => {
    const page = await openDashboard(context, extensionId);
    const dashboard = new DashboardPage(page);

    await expect(dashboard.waitForAssetVisible("NOPE", { timeoutMs: 3_000 })).rejects.toThrow(
      /Asset list showed: .*Bitcoin.*\|.*Test Asset/,
    );

    // The USDT home card above the list is not an asset row.
    await expect(page.getByText("USDT", { exact: true }).first()).toBeVisible();
    await expect(dashboard.waitForAssetVisible("USDT", { timeoutMs: 3_000 })).rejects.toThrow(
      /never appeared/,
    );
  });
});
