import { expect, type Page } from "@playwright/test";

export async function checkLegalDocuments(wallet: Page) {
  const navigation = wallet.getByRole("navigation", { name: "Legal documents" });
  const context = wallet.context();
  for (const [label, url] of [
    ["Privacy Policy", "https://kaleidoswap.com/privacy"],
    ["Terms of Use", "https://kaleidoswap.com/terms"],
  ]) {
    const link = navigation.getByRole("link", { name: label, exact: true });
    await expect(link).toHaveAttribute("href", url);
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");

    // Intercept the new tab's first request so CI works without the live site.
    await context.route(url, (route) => route.fulfill({ contentType: "text/plain", body: label }), {
      times: 1,
    });
    const [page] = await Promise.all([context.waitForEvent("page"), link.click()]);
    try {
      await expect(page).toHaveURL(url);
      await expect(page.locator("body")).toHaveText(label);
      expect(await page.evaluate(() => window.opener === null)).toBe(true);
    } finally {
      await page.close();
    }
  }
}
