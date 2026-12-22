import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures/extension";
import { measurePurpleFringe } from "./helpers/pixel-analysis";
import { enterSwapReview, openSeededSwap } from "./helpers/swap-icon-fixture";

/*
 * Swap asset-icon halo regression.
 *
 * kaleido-ui AssetIcon paints non-local (CDN/raster) icons on a purple-tinted
 * `bg-secondary` circular wrapper with an inset `shadow-inner`. The clean
 * TEST fixture is binary — opaque blue disc, transparent outside — so the
 * only way purple reaches the screen is the wrapper bleeding through the
 * resampled transparent perimeter. SwapAssetIcon therefore gives its
 * AssetIcon a transparent, shadow-free wrapper (`bg-transparent shadow-none`,
 * merged last by tailwind-merge inside kaleido-ui's cn()).
 *
 * Per swap state this asserts, on the computed style of the production
 * wrapper (never the source string): background alpha === 0 and
 * box-shadow === none; plus a rendered-pixel check that no purple
 * contamination (R − G > 8; impossible on this fixture's blue→dark
 * interpolation line) appears in the visible disc perimeter.
 */

async function probeWrapper(icon: Locator) {
  await expect(icon).toBeVisible({ timeout: 15_000 });
  return icon.evaluate((image) => {
    const wrapper = image.parentElement as HTMLElement;
    const style = getComputedStyle(wrapper);
    return { backgroundColor: style.backgroundColor, boxShadow: style.boxShadow };
  });
}

async function expectHaloFreeWrapper(icon: Locator, surface: string) {
  const wrapper = await probeWrapper(icon);
  const fringe = await measurePurpleFringe(icon, { excludeBadgeQuadrant: true });
  // Diagnostic line for CI logs and before/after comparison.
  console.info(
    `[halo] ${surface}: wrapper bg=${wrapper.backgroundColor} shadow=${wrapper.boxShadow === "none" ? "none" : "layers"} ` +
      `fringe maxRG=${fringe.maxRG} contaminated=${fringe.contaminated}/${fringe.sampledPixels}`,
  );
  expect(
    wrapper.backgroundColor,
    `${surface}: AssetIcon wrapper must be truly transparent (got ${wrapper.backgroundColor})`,
  ).toBe("rgba(0, 0, 0, 0)");
  // Tailwind v4 computes shadow-none as a list of zeroed transparent layers
  // rather than the literal "none" — assert no effective shadow either way.
  // (Whitespace is normalized first because rgba() itself contains commas.)
  const normalizedShadow = wrapper.boxShadow.replace(/\s+/g, "");
  const noEffectiveShadow =
    wrapper.boxShadow === "none" ||
    /^(rgba\(0,0,0,0\)0px0px0px0px,?)+$/.test(normalizedShadow);
  expect(
    noEffectiveShadow,
    `${surface}: AssetIcon wrapper must have no effective inset shadow (got ${wrapper.boxShadow})`,
  ).toBe(true);

  expect(
    fringe.contaminated,
    `${surface}: no purple-contaminated perimeter pixels ` +
      `(max R−G ${fringe.maxRG}, ${fringe.contaminated}/${fringe.sampledPixels} contaminated)`,
  ).toBe(0);
}

async function reachReview(page: Page) {
  await enterSwapReview(page);
  // Let the entrance zoom animation settle before reading pixels/geometry.
  await page.waitForTimeout(500);
  return page.locator('[data-testid="swap-review"]');
}

test.describe("swap asset icon halo", () => {
  test("swap review TEST icon wrapper is transparent and shadow-free", async ({
    context,
    extensionId,
  }) => {
    const page = await openSeededSwap(context, extensionId);
    const review = await reachReview(page);
    await expectHaloFreeWrapper(review.getByRole("img", { name: "TEST icon" }), "swap review");
    await page.close();
  });

  test("swap progress TEST icon wrapper is transparent and shadow-free", async ({
    context,
    extensionId,
  }) => {
    const page = await openSeededSwap(context, extensionId, { deferConfirmSwap: true });
    await enterSwapReview(page);
    await page.getByRole("button", { name: "Confirm Swap" }).click();
    await expect(page.getByText("Completing", { exact: true })).toBeVisible();
    await page.waitForTimeout(300);
    await expectHaloFreeWrapper(page.getByRole("img", { name: "TEST icon" }), "swap progress");
    await page.close();
  });

  test("swap success TEST icon wrapper is transparent and shadow-free", async ({
    context,
    extensionId,
  }) => {
    const page = await openSeededSwap(context, extensionId);
    await enterSwapReview(page);
    await page.getByRole("button", { name: "Confirm Swap" }).click();
    const success = page.locator('[data-testid="swap-success"]');
    await expect(success).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(600);
    await expectHaloFreeWrapper(success.getByRole("img", { name: "TEST icon" }), "swap success");
    await page.close();
  });
});
