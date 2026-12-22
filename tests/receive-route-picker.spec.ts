import { expect, test } from "./fixtures/extension";
import { openDashboard } from "./helpers/dashboard-fixture";
import { DepositPage } from "./helpers/page-objects/deposit";

const ALL_CONNECTED = { rgbMode: "rln-ready", connectSpark: true, connectLiquid: true } as const;

/**
 * The receive-route picker, which replaced the "Destination Account" and
 * "Transfer Method" chip rows.
 *
 * The rows stated the two axes separately and left the user to combine them.
 * One picker now presents the same matrix from either side: "by method" answers
 * "how is the sender paying?", "by account" answers "top up this balance".
 * Nothing asserted on the old rows, so this is the first coverage either way.
 */
test.describe("receive route picker", () => {
  test("offers both axes, each shaped to the question it answers", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId, ALL_CONNECTED);
    await page.setViewportSize({ width: 400, height: 800 });

    await page.locator('[data-testid="dashboard-action-deposit"]').first().click();
    const deposit = new DepositPage(page);
    await deposit.waitForDeposit();
    await deposit.selectBitcoin();

    const summary = page.locator('[data-testid="receive-route-summary"]');
    await expect(summary).toBeVisible({ timeout: 20_000 });
    await expect(summary).toHaveAttribute("aria-expanded", "false");

    await summary.click();
    await expect(summary).toHaveAttribute("aria-expanded", "true");

    // Both axes exist and are mutually exclusive.
    const byMethod = page.locator('[data-testid="receive-axis-method"]');
    const byAccount = page.locator('[data-testid="receive-axis-account"]');
    await expect(byMethod).toHaveAttribute("aria-pressed", "true");
    await expect(byAccount).toHaveAttribute("aria-pressed", "false");

    // The two axes ask different questions and so have different shapes: "by
    // method" groups rails and expands to the accounts serving each, while "by
    // account" is a flat list of destinations with no rail to pick.
    const groupsByMethod = await page.locator('[data-testid="receive-route-group"]').count();
    expect(groupsByMethod).toBeGreaterThan(0);

    await byAccount.click();
    await expect(byAccount).toHaveAttribute("aria-pressed", "true");
    await expect(byMethod).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator('[data-testid="receive-route-group"]')).toHaveCount(0);
    expect(await page.locator('[data-testid="receive-route-row"]').count()).toBeGreaterThan(0);
  });

  test("selecting a rail settles the choice and collapses the panel", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId, ALL_CONNECTED);
    await page.setViewportSize({ width: 400, height: 800 });

    await page.locator('[data-testid="dashboard-action-deposit"]').first().click();
    const deposit = new DepositPage(page);
    await deposit.waitForDeposit();
    await deposit.selectBitcoin();

    const summary = page.locator('[data-testid="receive-route-summary"]');
    await expect(summary).toBeVisible({ timeout: 20_000 });

    // Naming the rail rather than clicking a chip and hoping the default
    // method follows — the thing the two-row layout could not express.
    expect(await deposit.selectReceiveRoute("SPARK", "spark")).toBe(true);
    await expect(summary).toHaveAttribute("aria-expanded", "false");
    await expect(summary).toContainText(/Spark/i);
  });

  test("offers each destination once, with no rail left to pick", async ({
    context,
    extensionId,
  }) => {
    // Picking a rail inside an account chose nothing the sender was bound by:
    // every account returns all of its addresses at once, so the same URI came
    // back either way and the rail only moved which address the QR showed. The
    // axis is now one row per destination, and the rails are the outcome listed
    // under the QR.
    const page = await openDashboard(context, extensionId, ALL_CONNECTED);
    await page.setViewportSize({ width: 400, height: 800 });

    await page.locator('[data-testid="dashboard-action-deposit"]').first().click();
    const deposit = new DepositPage(page);
    await deposit.waitForDeposit();
    await deposit.selectBitcoin();

    await page.locator('[data-testid="receive-route-summary"]').click();
    await page.locator('[data-testid="receive-axis-account"]').click();

    const rows = page.locator('[data-testid="receive-route-row"]');
    await expect(rows.first()).toBeVisible({ timeout: 20_000 });

    // Exactly one row per account that can receive BTC — no duplicates from a
    // per-rail expansion, and nothing to expand.
    const accounts = await rows.evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("data-account")),
    );
    expect(accounts).toHaveLength(new Set(accounts).size);
    expect(new Set(accounts)).toEqual(new Set(["RGB", "SPARK", "ARKADE", "LIQUID"]));
    await expect(page.locator('[data-testid="receive-route-group"]')).toHaveCount(0);
  });

  test("a destination pick keeps the QR on the URI carrying every rail", async ({
    context,
    extensionId,
  }) => {
    // The point of dropping the rail question: what the user copies still covers
    // all of them. That the method axis can still narrow the QR to one rail is
    // covered by "selecting a rail settles the choice" above — asserting it
    // here as well would depend on the fixture actually producing that rail's
    // invoice, which `rln-ready` does not.
    const page = await openDashboard(context, extensionId, ALL_CONNECTED);
    await page.setViewportSize({ width: 400, height: 800 });

    await page.locator('[data-testid="dashboard-action-deposit"]').first().click();
    const deposit = new DepositPage(page);
    await deposit.waitForDeposit();
    await deposit.selectBitcoin();

    // RGB's unified result is a bitcoin: URI carrying the on-chain address and
    // the Lightning invoice together.
    await page.locator('[data-testid="receive-route-summary"]').click();
    await page.locator('[data-testid="receive-axis-account"]').click();
    await page.locator('[data-testid="receive-route-row"][data-account="RGB"]').first().click();
    await expect(page.getByRole("button", { name: /Copy Bitcoin URI/i })).toBeVisible({
      timeout: 20_000,
    });

    // And the rails it carries are listed under it, as the outcome of the pick.
    await expect(page.getByText(/Available addresses/i)).toBeVisible();
    await expect(page.locator('svg image[href^="/icons/"]')).toHaveCount(0);
    if (process.env.RGB_UI_SHOTS)
      await page.screenshot({ path: `${process.env.RGB_UI_SHOTS}/universal-qr.png` });
  });
});

test("single methods select directly and multi-account methods show account artwork", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId, ALL_CONNECTED);
  await page.setViewportSize({ width: 400, height: 850 });
  await page.getByTestId("dashboard-action-deposit").first().click();
  const deposit = new DepositPage(page);
  await deposit.waitForDeposit();
  await deposit.selectBitcoin();
  const summary = page.getByTestId("receive-route-summary");
  await summary.click();
  const sheet = page.getByTestId("receive-route-sheet");
  for (const method of ["spark", "liquid", "arkade"]) {
    const row = sheet.locator(`[data-testid="receive-route-row"][data-method="${method}"]`);
    await expect(row).toHaveCount(1);
    await expect(row).not.toHaveAttribute("aria-expanded");
  }
  if (process.env.RGB_UI_SHOTS)
    await page.screenshot({ path: `${process.env.RGB_UI_SHOTS}/receive-methods.png` });
  for (const label of [/Bitcoin address/i, /Lightning/i]) {
    const group = sheet.getByTestId("receive-route-group").filter({ hasText: label }).first();
    await group.click();
    await expect(group).toHaveAttribute("aria-expanded", "true");
    const rows = group.locator("..").getByTestId("receive-route-row");
    expect(await rows.count()).toBeGreaterThan(1);
    for (const row of await rows.all()) await expect(row.locator("img").first()).toBeVisible();
    if (process.env.RGB_UI_SHOTS)
      await page.screenshot({
        path: `${process.env.RGB_UI_SHOTS}/receive-${label.source.startsWith("Bitcoin") ? "bitcoin" : "lightning"}-accounts.png`,
      });
  }
  await sheet.locator('[data-testid="receive-route-row"][data-method="spark"]').click();
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await expect(summary).toContainText("Spark");
});
