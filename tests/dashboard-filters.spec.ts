import { expect, test } from "./fixtures/extension";
import { openDashboard } from "./helpers/dashboard-fixture";

test("keeps the network filters hidden until the filter button is used", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId, {
    connectSpark: true,
    connectLiquid: true,
  });
  const toggle = page.getByTestId("dashboard-filters-toggle");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("tab", { name: "Spark" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Network" })).toHaveCount(0);
  await toggle.scrollIntoViewIfNeeded();

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("button", { name: "Network" })).toBeVisible();
});
