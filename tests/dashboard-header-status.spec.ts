import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures/extension";
import {
  type ElementBox,
  type NetworkId,
  networkUi,
  openDashboard,
} from "./helpers/dashboard-fixture";

const ALL_CONNECTED = { rgbMode: "rln-ready", connectSpark: true, connectLiquid: true } as const;

/** Bounding box, failing loudly when the element is missing. */
async function boxOf(
  locator: ReturnType<Page["locator"]>,
  description: string,
): Promise<ElementBox> {
  const box = await locator.boundingBox();
  expect(box, `${description} must have a bounding box`).not.toBeNull();
  return box!;
}

/** Preview icons (badges) currently rendered inside a selector trigger. */
function clusterIcons(trigger: ReturnType<Page["locator"]>) {
  // The overlapping cluster wraps each icon in a span; the chevron lives
  // outside the cluster container.
  return trigger.locator('[class*="-space-x-2"] > span');
}

/**
 * Waits until FitFilterDropdown's measured cluster space matches the live
 * DOM geometry. ResizeObserver delivery is frame-scheduled and lags in
 * headless automation, so fixed sleeps are not enough.
 */
async function waitForClusterSettled(page: Page, label: string) {
  await expect
    .poll(
      () =>
        page.evaluate((selectorLabel) => {
          const trigger = Array.from(document.querySelectorAll("button")).find(
            (button) => button.getAttribute("aria-label") === selectorLabel,
          );
          const wrapper = trigger?.closest("div")?.parentElement;
          if (!trigger || !wrapper) return false;
          const replicas = Array.from(
            wrapper.querySelectorAll(':scope > span[aria-hidden="true"]'),
          ) as HTMLElement[];
          if (replicas.length !== 2) return false;
          const expected =
            wrapper.clientWidth -
            26 /* FILTER_TRIGGER_CHROME_PX */ -
            replicas[0].clientWidth -
            replicas[1].clientWidth;
          return Number(wrapper.getAttribute("data-cluster-space")) === Math.round(expected);
        }, label),
      { timeout: 10_000 },
    )
    .toBe(true);
}

test.describe("Dashboard header network status", () => {
  test("spends colour only on networks that need attention", async ({ context, extensionId }) => {
    const page = await openDashboard(context, extensionId, { rgbMode: "rln-ready" });
    await page.setViewportSize({ width: 400, height: 800 });
    const { chip } = networkUi(page);

    // Connected RLN runs on regtest, connected Arkade on mainnet, Spark is
    // unconfigured. Under the exception model only the last two say anything:
    // mainnet-and-connected is the silent case.
    const arkadeBadge = chip("ARKADE").locator("span.rounded-full").first();
    await expect(arkadeBadge).not.toHaveClass(/destructive|warning|success/);
    await expect(chip("ARKADE").locator("span.size-1\\.5")).toHaveCount(0);

    const sparkBadge = chip("SPARK").locator("span.rounded-full").first();
    await expect(sparkBadge).toHaveClass(/destructive/);
    await expect(chip("SPARK").locator("span.bg-destructive")).toHaveCount(1);

    // A test network is not a fault, but it is worth not forgetting.
    await expect(chip("RGB").locator("span.bg-warning")).toHaveCount(1);

    // The controls still have no pill/circle background of their own.
    for (const id of ["RGB", "SPARK", "ARKADE"] as NetworkId[]) {
      await expect(chip(id)).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      const box = await boxOf(chip(id), `${id} circular status control`);
      expect(Math.abs(box.width - box.height)).toBeLessThanOrEqual(1);
    }
  });

  test("draws the RLN indicator as an RGB badge with a bolt that shares its tone", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId, { rgbMode: "rln-ready" });
    await page.setViewportSize({ width: 400, height: 800 });
    const { chip, logo } = networkUi(page);
    await expect(logo).toHaveClass(/\bh-8\b/);

    const badge = chip("RGB").getByTestId("dashboard-rgb-lightning-badge");
    await expect(badge).toBeVisible();
    const rgb = badge.locator("> span").first();

    // The bolt is a currentColor glyph, not the amber-circle asset: on a row
    // where every healthy chip is neutral, an <img> that cannot be tinted was
    // the one saturated thing left.
    await expect(badge.locator("> img")).toHaveCount(0);
    const bolt = badge.locator("svg").first();
    await expect(bolt).toBeVisible();

    const rgbBox = await boxOf(rgb, "RGB badge");
    const boltBox = await boxOf(bolt, "Lightning glyph");
    expect(rgbBox.width).toBeGreaterThanOrEqual(22);
    expect(boltBox.width).toBeLessThan(rgbBox.width * 0.75);
    // Bolt at the bottom-right; the status dot owns the top-right, so the two
    // can no longer collide the way they did at this size.
    expect(boltBox.x).toBeGreaterThan(rgbBox.x + rgbBox.width / 2);
    expect(boltBox.y).toBeGreaterThan(rgbBox.y + rgbBox.height / 2);
    const dot = chip("RGB").locator("span.bg-warning").first();
    const dotBox = await boxOf(dot, "status dot");
    expect(dotBox.y).toBeLessThan(rgbBox.y + rgbBox.height / 2);
  });

  test("keeps indicators clear of the logo and flat at every supported width", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId, ALL_CONNECTED);
    const { logo, chip } = networkUi(page);
    const chipIds = ["RGB", "SPARK", "ARKADE", "LIQUID"] as const;

    // The app enforces a global 320px min-width (src/index.css), so 320px is
    // the narrowest geometry the header can actually render at. Attribute
    // assertions poll until the measured layout has settled (ResizeObserver
    // delivery is frame-scheduled and can lag in headless automation).
    //
    // Nothing stacks any more. At most four indicators ever render (the RGB
    // slot is RLN *or* on-chain, never both), and at 32px plus a 4px gap that
    // is 140px against the 146px the header leaves at 320px. The overlap path
    // is what the 44px chips needed; the smaller ones simply fit.
    for (const width of [400, 360, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await page.setViewportSize({ width, height: 800 });
      await expect(chip("LIQUID")).toBeVisible();
      // Wait for the margin transition to settle before asserting geometry.
      // The horizontal clip protects the logo during this transition, but
      // boundingBox() intentionally reports the unclipped transformed box.
      const sparkMargin = expect.poll(() =>
        chip("SPARK")
          .locator("..")
          .evaluate((element) => Number.parseFloat(getComputedStyle(element).marginLeft)),
      );
      await sparkMargin.toBeGreaterThanOrEqual(0);
      const logoBox = await boxOf(logo, "logo");
      const chipBoxes = await Promise.all(
        chipIds.map((id) => boxOf(chip(id), `${id} chip at ${width}px`)),
      );
      const firstChip = chipBoxes.reduce((leftmost, box) => (box.x < leftmost.x ? box : leftmost));
      expect(
        logoBox.x + logoBox.width,
        `indicators must never overlap the logo at ${width}px`,
      ).toBeLessThanOrEqual(firstChip.x);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
        `no horizontal page overflow at ${width}px`,
      ).toBeLessThanOrEqual(1);
      const lastChip = chipBoxes.reduce((rightmost, box) =>
        box.x + box.width > rightmost.x + rightmost.width ? box : rightmost,
      );
      expect(
        lastChip.x + lastChip.width,
        `stacked indicators must stay inside the viewport at ${width}px`,
      ).toBeLessThanOrEqual(width);
    }

    // 400px fits every indicator side by side: no pairwise overlap. Poll the
    // inter-chip gap so the margin transition has settled before measuring.
    await page.setViewportSize({ width: 400, height: 800 });
    await expect
      .poll(async () => {
        const first = await chip("RGB").boundingBox();
        const second = await chip("SPARK").boundingBox();
        return second && first ? second.x - (first.x + first.width) : -1;
      })
      .toBeGreaterThanOrEqual(3);
    const flatBoxes = await Promise.all(chipIds.map((id) => boxOf(chip(id), `${id} chip`)));
    for (let index = 1; index < flatBoxes.length; index += 1) {
      expect(
        flatBoxes[index].x,
        `chips ${index - 1} and ${index} must not overlap at 400px`,
      ).toBeGreaterThanOrEqual(flatBoxes[index - 1].x + flatBoxes[index - 1].width - 1);
    }

    // 320px is the narrowest the app allows, and four indicators still fit
    // there, so they stay side by side rather than overlapping. This is the
    // assertion the old 44px chips could not make.
    await page.setViewportSize({ width: 320, height: 800 });
    await expect
      .poll(() =>
        chip("ARKADE")
          .locator("..")
          .evaluate((element) => Number.parseFloat(getComputedStyle(element).marginLeft)),
      )
      .toBeGreaterThanOrEqual(0);
    const narrowBoxes = await Promise.all(chipIds.map((id) => boxOf(chip(id), `${id} chip`)));
    for (let index = 1; index < narrowBoxes.length; index += 1) {
      expect(
        narrowBoxes[index].x,
        `chips ${index - 1} and ${index} must not overlap at 320px`,
      ).toBeGreaterThanOrEqual(narrowBoxes[index - 1].x + narrowBoxes[index - 1].width - 1);
      expect(narrowBoxes[index].x).toBeGreaterThan(narrowBoxes[index - 1].x);
    }
  });

  test("keeps filters behind the heading row until asked for", async ({ context, extensionId }) => {
    const page = await openDashboard(context, extensionId, ALL_CONNECTED);
    await page.setViewportSize({ width: 400, height: 800 });

    const heading = page.getByTestId("dashboard-assets-heading");
    const toggle = page.getByTestId("dashboard-filters-toggle");
    const manage = page.getByRole("button", { name: "Manage asset list" });
    const networkSelector = page.getByRole("button", { name: "Network", exact: true });

    // Collapsed by default, and both controls share the heading's row.
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(networkSelector).toHaveCount(0);

    const headingBox = await boxOf(heading, "assets heading");
    const toggleBox = await boxOf(toggle, "filters toggle");
    const manageBox = await boxOf(manage, "manage control");
    const centre = (b: { y: number; height: number }) => b.y + b.height / 2;
    expect(Math.abs(centre(toggleBox) - centre(headingBox))).toBeLessThanOrEqual(2);
    expect(Math.abs(centre(manageBox) - centre(headingBox))).toBeLessThanOrEqual(2);
    // The manage control is the row's right edge; the toggle sits just inside it.
    expect(toggleBox.x + toggleBox.width).toBeLessThanOrEqual(manageBox.x + 1);

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(networkSelector).toBeVisible();

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(networkSelector).toHaveCount(0);
  });

  test("selector previews fit the maximum icon count and keep every option in the panel", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId, ALL_CONNECTED);
    // Filters now live behind a disclosure in the assets heading row,
    // so they have to be revealed before the selectors exist.
    await page.getByTestId("dashboard-filters-toggle").click();
    const networkSelector = page.getByRole("button", { name: "Network", exact: true });
    const assetSelector = page.getByRole("button", { name: "Asset", exact: true });

    const counts: Record<number, number> = {};
    for (const width of [400, 360, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await waitForClusterSettled(page, "Network");
      await waitForClusterSettled(page, "Asset");
      counts[width] = await clusterIcons(networkSelector).count();
      // Hidden icons collapse into the "+N" overflow badge, not off-screen.
      if (counts[width] < 5) {
        await expect(networkSelector).toContainText(`+${5 - counts[width]}`);
      }
      expect(
        await networkSelector.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
        `Network selector must not overflow at ${width}px`,
      ).toBe(true);
      expect(
        await assetSelector.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
        `Asset selector must not overflow at ${width}px`,
      ).toBe(true);
    }

    // Measurement-driven: narrower geometry shows fewer preview icons.
    expect(counts[400]).toBeGreaterThanOrEqual(1);
    expect(counts[360]).toBeLessThanOrEqual(counts[400]);
    expect(counts[320]).toBeLessThan(counts[400]);

    // The opened selector still lists every option regardless of preview count.
    await page.setViewportSize({ width: 320, height: 800 });
    await networkSelector.click();
    const networkPanel = networkSelector.locator("xpath=following-sibling::div[1]");
    await expect(networkPanel.locator("button")).toHaveCount(6);
    for (const label of ["All", "On-chain", "Lightning", "Spark", "Arkade", "Liquid"]) {
      await expect(networkPanel.getByText(label, { exact: true })).toBeVisible();
    }
    const lightningOption = networkPanel.getByRole("button", { name: /Lightning/ });
    // Lightning uses a local currentColor bolt rather than the old raster badge.
    await expect(lightningOption.locator('svg[aria-hidden="true"]')).toBeVisible();
    await expect(lightningOption.locator('svg')).toHaveAttribute("fill", "currentColor");
    await networkSelector.click(); // toggle closed
    await expect(networkPanel).toHaveCount(0);

    await assetSelector.click();
    const assetPanel = assetSelector.locator("xpath=following-sibling::div[1]");
    await expect(assetPanel.locator("button")).toHaveCount(6);
    for (const label of ["All", "BTC", "RGB", "Spark", "Arkade", "Liquid"]) {
      await expect(assetPanel.getByText(label, { exact: true })).toBeVisible();
    }
  });
});
