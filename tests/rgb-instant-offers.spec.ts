import { expect, test } from "./fixtures/extension";
import { openSettings, settingsRgbFixture } from "./helpers/settings-fixture";

const ASSET = settingsRgbFixture.contract.assetId;

test.describe("RGB-L1 instant offers screen", () => {
  test("lists offers by stage, shows purchases, and cancels after the on-chain warning", async ({
    context,
    extensionId,
  }) => {
    const page = await openSettings(context, extensionId, settingsRgbFixture);
    await page.addInitScript((assetId) => {
      const calls: unknown[] = [];
      (window as unknown as { __offerCalls: unknown[] }).__offerCalls = calls;
      const now = 1_764_500_000;
      const offers = [
        { offerId: "t-ready", origin: "https://market.example", assetId, amount: "1250", priceSats: "20000", stage: "ready", createdAt: now },
        { offerId: "t-moving", origin: "https://market.example", assetId, amount: "500", priceSats: "9000", stage: "moving", createdAt: now - 60, txid: "cc".repeat(32) },
        { offerId: "t-sold", origin: "https://other.example", assetId, amount: "300", priceSats: "5000", stage: "sold", createdAt: now - 120, txid: "aa".repeat(32) },
      ];
      const purchases = [
        { txid: "ee".repeat(32), origin: "https://other.example", assetId, amount: "700", priceSats: "12000", createdAt: now - 30 },
      ];
      const original = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = ((message: unknown, ...args: unknown[]) => {
        const request = message as { action?: string; data?: unknown };
        const callback = args.find((arg): arg is (value: unknown) => void => typeof arg === "function");
        const reply = (value: unknown) => {
          queueMicrotask(() => callback?.(value));
          return undefined;
        };
        if (request.action === "RGB_INSTANT_OFFERS_LIST") return reply({ offers, purchases });
        if (request.action === "RGB_INSTANT_OFFER_CANCEL") {
          calls.push(request.data);
          offers[0] = { ...offers[0], stage: "cancelling", txid: "dd".repeat(32) };
          return reply({ stage: "cancelling", txid: "dd".repeat(32) });
        }
        return Reflect.apply(original, chrome.runtime, [message, ...args]);
      }) as typeof chrome.runtime.sendMessage;
    }, ASSET);
    await page.reload();

    await page.getByTestId("settings-accounts-toggle").click();
    await page.getByTestId("settings-protocol-rgb").click();
    const tile = page.getByRole("button", { name: /^Offers/ });
    await tile.scrollIntoViewIfNeeded();
    await tile.click();

    const list = page.getByTestId("rgb-instant-offers");
    await expect(list).toBeVisible();
    const rows = list.getByTestId("rgb-instant-offer");
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText("Live");
    await expect(rows.nth(0)).toContainText("20,000 sats");
    await expect(rows.nth(0)).toContainText("market.example");
    await expect(rows.nth(1)).toContainText("Moving tokens");
    await expect(rows.nth(2)).toContainText("Sold");
    await expect(rows.nth(2).getByRole("button", { name: "Cancel offer" })).toHaveCount(0);
    await expect(list.getByTestId("rgb-instant-purchase")).toContainText("12,000 sats");

    await rows.nth(0).getByRole("button", { name: "Cancel offer" }).click();
    const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
    await expect(dialog).toContainText("a buyer can still take the offer");
    await dialog.getByRole("button", { name: "Keep offer" }).click();
    expect(await page.evaluate(() => (window as unknown as { __offerCalls: unknown[] }).__offerCalls)).toEqual([]);

    await rows.nth(0).getByRole("button", { name: "Cancel offer" }).click();
    await dialog.getByRole("button", { name: "Cancel offer" }).click();
    await expect(rows.nth(0)).toContainText("Cancelling");
    expect(await page.evaluate(() => (window as unknown as { __offerCalls: unknown[] }).__offerCalls)).toEqual([
      { origin: "https://market.example", offerId: "t-ready" },
    ]);
  });
});
