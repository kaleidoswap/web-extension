import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures/extension";
import { networkUi, openDashboard } from "./helpers/dashboard-fixture";

const ALL_CONNECTED = { rgbMode: "rln-ready", connectSpark: true, connectLiquid: true } as const;
const EVIDENCE_DIR = process.env.EVIDENCE_DIR ?? ".hermes/screenshots";

/** Screenshot the header strip (banner + a little breathing room). */
async function screenshotHeader(page: Page, path: string) {
  const bannerBox = await page.getByRole("banner").boundingBox();
  expect(bannerBox).not.toBeNull();
  const viewport = page.viewportSize()!;
  await page.screenshot({
    path,
    clip: {
      x: 0,
      y: 0,
      width: viewport.width,
      height: Math.min(bannerBox!.y + bannerBox!.height + 8, viewport.height),
    },
  });
}

test.describe("Dashboard header network status visuals", () => {
  test("captures flat, stacked, hover-expanded, focus-expanded, and selector states", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId, ALL_CONNECTED);
    const { chip } = networkUi(page);

    // Deterministic, settled data: fixed mock balances and node info. The
    // indicators are a plain flex row now, so there is no measured layout to
    // wait on before each screenshot — only the data itself.
    await page.setViewportSize({ width: 400, height: 800 });
    await expect(page.getByText("RLN Asset", { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(chip("LIQUID")).toBeVisible();
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${EVIDENCE_DIR}/10-header-status-400.png` });

    await page.setViewportSize({ width: 360, height: 800 });
    await page.waitForTimeout(300);
    await screenshotHeader(page, `${EVIDENCE_DIR}/11-header-status-360.png`);

    await page.setViewportSize({ width: 320, height: 800 });
    await page.waitForTimeout(300);
    await screenshotHeader(page, `${EVIDENCE_DIR}/12-header-status-320.png`);

    const sparkChip = chip("SPARK");
    const sparkBox = await sparkChip.boundingBox();
    expect(sparkBox).not.toBeNull();
    await sparkChip.hover({ position: { x: 4, y: sparkBox!.height / 2 } });
    await page.waitForTimeout(300);
    await screenshotHeader(page, `${EVIDENCE_DIR}/13-header-status-hover.png`);

    await page.mouse.move(0, 300);
    await chip("ARKADE").focus();
    await page.waitForTimeout(300);
    await screenshotHeader(page, `${EVIDENCE_DIR}/14-header-status-focus.png`);

    // Selector preview clusters at wide vs narrow geometry.
    await page.mouse.move(0, 300);
    await page.setViewportSize({ width: 400, height: 800 });
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${EVIDENCE_DIR}/15-selector-cluster-400.png` });

    await page.setViewportSize({ width: 320, height: 800 });
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${EVIDENCE_DIR}/16-selector-cluster-320.png` });

    // Filters now live behind a disclosure in the assets heading row,
    // so they have to be revealed before the selectors exist.
    await page.getByTestId("dashboard-filters-toggle").click();
    const networkSelector = page.getByRole("button", { name: "Network", exact: true });
    await networkSelector.click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${EVIDENCE_DIR}/17-selector-panel-all-options.png` });
  });
});
