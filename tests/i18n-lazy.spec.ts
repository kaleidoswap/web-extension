import { test, expect } from "./fixtures/extension";
import { STORAGE_KEYS } from "../src/lib/runtime/storage-keys";

test("saved Italian renders before first paint without fetching other locales", async ({ context, extensionId }) => {
  const background = context.serviceWorkers()[0];
  await background.evaluate(async (key) => {
    await chrome.storage.local.clear();
    await chrome.storage.local.set({ [key]: "it" });
  }, STORAGE_KEYS.LANGUAGE);
  const page = await context.newPage();
  const requested: string[] = [];
  page.on("request", (request) => requested.push(request.url()));
  await page.addInitScript(() => {
    // rAF samples the DOM that is about to paint, not intermediate React mutations.
    const observePaint = () => {
      if (document.body?.innerText.includes("Import Existing Wallet")) {
        document.documentElement.dataset.paintedEnglish = "true";
      }
      requestAnimationFrame(observePaint);
    };
    requestAnimationFrame(observePaint);
  });
  await page.goto(`chrome-extension://${extensionId}/index.html?view=popup`);
  await expect(page.getByRole("button", { name: "Importa wallet esistente" })).toBeVisible();
  expect(await page.locator("html").getAttribute("data-painted-english")).toBeNull();
  expect(requested.some((url) => /\/it-[^/]+\.js$/.test(url))).toBe(true);
  expect(requested.filter((url) => /\/(?:es|fr|de|pt|ja|ko|zh)-[^/]+\.js$/.test(url))).toEqual([]);
});
