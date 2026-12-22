import { expect, test } from "./fixtures/extension";

async function rootFontSize(page: import("@playwright/test").Page) {
  return page.evaluate(() => getComputedStyle(document.documentElement).fontSize);
}

test.describe("surface-specific responsive scaling", () => {
  test("a tall 400×800 action popup stays on the 16px baseline", async ({ context, extensionId }) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 400, height: 800 });
    await page.goto(`chrome-extension://${extensionId}/index.html?view=popup`);

    await expect(page.locator("html")).toHaveClass(/ks-popup-view/);
    expect(await rootFontSize(page)).toBe("16px");
  });

  test("the same viewport may scale only when explicitly opened as a side panel", async ({
    context,
    extensionId,
  }) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 400, height: 800 });
    await page.goto(`chrome-extension://${extensionId}/index.html`);

    await expect(page.locator("html")).toHaveClass(/ks-side-panel/);
    expect(await rootFontSize(page)).toBe("17px");
  });
});
