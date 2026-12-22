import { expect, test } from "./fixtures/extension";
import { openDashboard } from "./helpers/dashboard-fixture";

test.describe("Send from an asset page", () => {
  test("stays on that asset and refuses destinations that cannot receive it", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId);

    await page
      .locator("div.cursor-pointer")
      .filter({ has: page.getByText("TST", { exact: true }) })
      .last()
      .click();
    await page.getByRole("button", { name: "Send", exact: true }).click();

    await expect(page.getByRole("banner").getByText("Send TST")).toBeVisible();
    const lockedCard = page.getByTestId("withdraw-locked-asset");
    await expect(lockedCard).toContainText("Accepted destinations for TST");
    await expect(lockedCard).toContainText("RGB invoice");
    await expect(page.getByText("What you can send to")).toHaveCount(0);

    const destination = page.getByRole("textbox", { name: "Address, Invoice, or RGB Invoice" });
    await destination.fill("bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq");
    await expect(page.getByTestId("withdraw-locked-asset-error")).toContainText(
      "This destination can't receive TST.",
    );
    await expect(page.getByRole("button", { name: "Review Payment" })).toHaveCount(0);
    await expect(page.getByText("Fee rate", { exact: false })).toHaveCount(0);
    await page.screenshot({ path: "test-results/withdraw-asset-lock-mismatch.png" });

    await destination.fill("");
    await expect(page.getByTestId("withdraw-locked-asset-error")).toHaveCount(0);
    await expect(lockedCard).toBeVisible();
    await expect(page.getByRole("banner").getByText("Send TST")).toBeVisible();
  });
});
