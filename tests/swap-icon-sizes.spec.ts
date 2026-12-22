import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures/extension";
import { enterSwapReview, openSeededSwap } from "./helpers/swap-icon-fixture";

/*
 * Swap asset-icon size regression.
 *
 * The swap flow renders asset icons through the exact production
 * SwapAssetIcon → kaleido-ui AssetIcon path with clean, complete artwork
 * (blue disc, transparent outside, no matte/border). At the old sizes the
 * tiny raster produced unattractive aliased pixels, so all three swap
 * states use 40px icon containers, symmetric on both sides.
 *
 * Per state this asserts: both icon clip boxes are exactly 40x40 and equal;
 * the artwork renders 1:1 (transform:none, image box == clip box — nothing
 * crops or scales the artwork); the unregistered TEST asset decoded the
 * bundled generic RGB logo, never artwork picked by its ticker; both 16px Lightning badges are present, visible,
 * overlaid on the icon edge, and unclipped; and amounts/tickers neither
 * wrap nor overflow the 400px popup.
 */

const EXPECTED_ICON_SIZE = 40;

interface IconProbe {
  complete: boolean;
  naturalWidth: number;
  src: string;
  transform: string;
  imageWidth: number;
  imageHeight: number;
  clipWidth: number;
  clipHeight: number;
  badgeCount: number;
  badgeVisibleBoxes: { x: number; y: number; width: number; height: number }[];
  clipBox: { x: number; y: number; width: number; height: number };
}

async function probeIcon(icon: Locator): Promise<IconProbe> {
  await expect(icon).toBeVisible({ timeout: 15_000 });
  return icon.evaluate((image) => {
    const img = image as HTMLImageElement;
    const clip = img.parentElement as HTMLElement;
    const imageBox = img.getBoundingClientRect();
    const clipBox = clip.getBoundingClientRect();
    const wrapper = clip.parentElement as HTMLElement;
    const badges = [...wrapper.querySelectorAll("[data-swap-network-badge]")];
    return {
      complete: img.complete,
      naturalWidth: img.naturalWidth,
      src: img.src,
      transform: getComputedStyle(img).transform,
      imageWidth: imageBox.width,
      imageHeight: imageBox.height,
      clipWidth: clip.offsetWidth,
      clipHeight: clip.offsetHeight,
      badgeCount: badges.length,
      badgeVisibleBoxes: badges.map((badge) => {
        const box = badge.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      }),
      clipBox: { x: clipBox.x, y: clipBox.y, width: clipBox.width, height: clipBox.height },
    };
  });
}

function expectCleanIcon(probe: IconProbe, surface: string) {
  expect(probe.complete, `${surface}: icon must have finished loading`).toBe(true);
  expect(probe.naturalWidth, `${surface}: icon raster must have a natural size`).toBeGreaterThan(0);
  expect(
    probe.src,
    `${surface}: an unregistered asset must show the bundled generic RGB logo`,
  ).toMatch(/\/icons\/rgb\/rgb-protocol\.webp$/);
  expect(
    [probe.clipWidth, probe.clipHeight],
    `${surface}: icon clip must be exactly ${EXPECTED_ICON_SIZE}px (got ${probe.clipWidth}x${probe.clipHeight})`,
  ).toEqual([EXPECTED_ICON_SIZE, EXPECTED_ICON_SIZE]);
  expect(
    probe.transform,
    `${surface}: complete artwork must render 1:1, never scaled/cropped (got ${probe.transform})`,
  ).toBe("none");
  expect(
    [probe.imageWidth, probe.imageHeight],
    `${surface}: image box must equal its clip 1:1`,
  ).toEqual([probe.clipBox.width, probe.clipBox.height]);
  expect(probe.badgeCount, `${surface}: Lightning badge must be rendered`).toBe(1);
  const badge = probe.badgeVisibleBoxes[0];
  expect(badge.width, `${surface}: badge stays 16px`).toBe(16);
  // Overlaid: the badge crosses the clip's bottom-right edge but stays on screen.
  expect(
    badge.x < probe.clipBox.x + probe.clipBox.width &&
      badge.x + badge.width > probe.clipBox.x + probe.clipBox.width - 8,
    `${surface}: badge must overlay the icon edge`,
  ).toBe(true);
  expect(
    badge.x + badge.width <= 400 && badge.y + badge.height <= 800,
    `${surface}: badge must be unclipped inside the popup`,
  ).toBe(true);
}

function expectNoWrapOrOverflow(page: Page, surface: string) {
  return page.evaluate((where) => {
    const doc = document.documentElement;
    return {
      where,
      horizontalOverflow: doc.scrollWidth > 400,
    };
  }, surface);
}

async function expectScreenLayout(page: Page, surface: string) {
  const { horizontalOverflow } = await expectNoWrapOrOverflow(page, surface);
  expect(horizontalOverflow, `${surface}: no horizontal overflow at 400px`).toBe(false);
}

test.describe("swap asset icon sizes", () => {
  test("swap review renders both asset icons at 40px with clean 1:1 artwork", async ({
    context,
    extensionId,
  }) => {
    const page = await openSeededSwap(context, extensionId);
    await enterSwapReview(page);
    // Let the entrance zoom animation settle before reading geometry.
    await page.waitForTimeout(500);
    const review = page.locator('[data-testid="swap-review"]');

    const btc = await probeIcon(review.getByRole("img", { name: "BTC icon" }));
    const test = await probeIcon(review.getByRole("img", { name: "TEST icon" }));

    // BTC is the control: same 40px container, same 1:1 requirement.
    expect([btc.clipWidth, btc.clipHeight], "review BTC icon must be 40px").toEqual([40, 40]);
    expect(btc.transform, "review BTC icon must not be transformed").toBe("none");
    expect(btc.src).toMatch(/\/icons\/crypto\/btc\.png$/);
    expectCleanIcon(test, "swap review TEST");
    expect(test.clipWidth === btc.clipWidth, "review icons must be symmetric").toBe(true);

    // You Pay / You Receive rows: amounts stay on one line beside 40px icons.
    for (const text of ["1,000", "84.5"]) {
      const amount = review.getByText(text, { exact: true });
      await expect(amount).toBeVisible();
      const box = await amount.boundingBox();
      expect(box!.height, `review amount "${text}" must not wrap`).toBeLessThanOrEqual(30);
    }
    await expect(
      review.locator('[data-swap-network-badge="lightning"]'),
      "review: both Lightning badges",
    ).toHaveCount(2);
    await expectScreenLayout(page, "swap review");
    await page.close();
  });

  test("swap progress renders both asset icons at 40px with clean 1:1 artwork", async ({
    context,
    extensionId,
  }) => {
    const page = await openSeededSwap(context, extensionId, { deferConfirmSwap: true });
    await enterSwapReview(page);
    await page.getByRole("button", { name: "Confirm Swap" }).click();
    await expect(page.getByText("Completing", { exact: true })).toBeVisible();

    const btc = await probeIcon(page.getByRole("img", { name: "BTC icon" }));
    const test = await probeIcon(page.getByRole("img", { name: "TEST icon" }));
    expect([btc.clipWidth, btc.clipHeight], "progress BTC icon must be 40px").toEqual([40, 40]);
    expect(btc.transform, "progress BTC icon must not be transformed").toBe("none");
    expectCleanIcon(test, "swap progress TEST");
    expect(test.clipWidth === btc.clipWidth, "progress icons must be symmetric").toBe(true);

    // BTC legs print in the user's bitcoin unit (sats by default), never
    // the BTC ticker (9950dc9c): the 1,000-sat input reads "1,000 sats".
    const summary = page.getByTestId("swap-progress-from-amount");
    await expect(summary).toHaveText("1,000 sats");
    await expect(page.getByText("1000 BTC")).toHaveCount(0);
    const summaryBox = await summary.boundingBox();
    expect(summaryBox!.height, "progress summary must not wrap").toBeLessThanOrEqual(24);
    await expect(
      page.locator('[data-swap-network-badge="lightning"]'),
      "progress: both Lightning badges",
    ).toHaveCount(2);
    await expectScreenLayout(page, "swap progress");
    await page.close();
  });

  test("swap success renders both asset icons at 40px with clean 1:1 artwork", async ({
    context,
    extensionId,
  }) => {
    const page = await openSeededSwap(context, extensionId);
    await enterSwapReview(page);
    await page.getByRole("button", { name: "Confirm Swap" }).click();
    const success = page.locator('[data-testid="swap-success"]');
    await expect(success).toBeVisible({ timeout: 15_000 });
    await expect(success).toHaveAttribute("data-to-ticker", "TEST");
    // Let the entrance zoom animation settle before reading geometry.
    await page.waitForTimeout(600);

    const btc = await probeIcon(success.getByRole("img", { name: "BTC icon" }));
    const test = await probeIcon(success.getByRole("img", { name: "TEST icon" }));
    expect([btc.clipWidth, btc.clipHeight], "success BTC icon must be 40px").toEqual([40, 40]);
    expect(btc.transform, "success BTC icon must not be transformed").toBe("none");
    expectCleanIcon(test, "swap success TEST");
    expect(test.clipWidth === btc.clipWidth, "success icons must be symmetric").toBe(true);

    // The BTC leg is labelled in sats; the ticker stays on data-from-ticker.
    await expect(success).toHaveAttribute("data-from-ticker", "BTC");
    for (const [testId, text] of [
      ["swap-success-from-amount", "1,000 sats"],
      ["swap-success-to-amount", "84.5 TEST"],
    ] as const) {
      const amount = success.getByTestId(testId);
      await expect(amount).toHaveText(text);
      const box = await amount.boundingBox();
      expect(box!.height, `success amount "${text}" must not wrap`).toBeLessThanOrEqual(24);
    }
    await expect(
      success.locator('[data-swap-network-badge="lightning"]'),
      "success: both Lightning badges",
    ).toHaveCount(2);
    await expectScreenLayout(page, "swap success");
    await page.close();
  });
});
