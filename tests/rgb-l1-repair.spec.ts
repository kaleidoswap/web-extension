import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures/extension";
import { openSettings, settingsRgbFixture } from "./helpers/settings-fixture";

const txA = "e0f272a475d900eb6d266e27ba339b1d5f4fa273b68cd8a742b27441bd8424c4";
const txB = "6faed7e23a1d2b1fef931914febde7628e950c4dee705dd0805239796f7dfb82";
const refusal = `Connection failed: RGB wallet state is inconsistent: Data is inconsistent (spent bitcoins with another wallet: {"${txB}:0", "${txA}:0"}). Please check its integrity.`;

/**
 * Answer the RGB-L1 connect and repair messages: each connect takes the next
 * outcome from `connects` ("refuse" = the consistency check refused).
 */
async function stubRgbL1(page: Page, connects: ("refuse" | "ok")[]) {
  await page.evaluate(
    ({ connects, refusal }) => {
      const log: { action: string; data: unknown }[] = [];
      (window as unknown as { rgbL1Log: typeof log }).rgbL1Log = log;
      chrome.permissions.contains = (async () => true) as typeof chrome.permissions.contains;
      chrome.permissions.request = (async () => true) as typeof chrome.permissions.request;
      const original = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = ((message: unknown, ...args: unknown[]) => {
        const request = message as { action?: string; data?: { protocol?: string } };
        const callback = args.find(
          (arg): arg is (value: unknown) => void => typeof arg === "function",
        );
        const reply = (value: unknown) => {
          setTimeout(() => callback?.(value), 50);
          return undefined;
        };
        if (request.action === "CONNECT_PROTOCOL" && request.data?.protocol === "RGB_L1") {
          log.push({ action: "connect", data: request.data });
          return reply(connects.shift() === "ok" ? { success: true } : { error: refusal });
        }
        if (request.action === "RGB_L1_REPAIR_STORE") {
          log.push({ action: "repair", data: request.data });
          return reply({ success: true });
        }
        return Reflect.apply(original, chrome.runtime, [message, ...args]);
      }) as typeof chrome.runtime.sendMessage;
    },
    { connects, refusal },
  );
}

const calls = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { rgbL1Log: { action: string }[] }).rgbL1Log.map((c) => c.action),
  );

async function openNodeless(page: Page) {
  const accounts = page.getByRole("region", { name: "Accounts" });
  await accounts.getByRole("button", { name: "Accounts", exact: true }).click();
  await accounts.getByRole("button", { name: /^RGB/ }).click();
  await page.getByRole("button", { name: /^Bitcoin indexer/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Node-less" })).toBeVisible();
}

async function connectAndRepair(page: Page) {
  await page.getByRole("button", { name: /^(Re)?[Cc]onnect$/ }).click();
  const panel = page.getByTestId("rgb-l1-inconsistency");
  await expect(panel).toBeVisible();
  await expect(panel.getByText(`${txB}:0`, { exact: true })).toBeVisible();
  await expect(panel.getByText(`${txA}:0`, { exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Copy details" })).toBeVisible();

  await panel.getByTestId("rgb-l1-repair").click();
  const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  await expect(dialog).toContainText("no other device or app uses this wallet's seed");
  await dialog.getByRole("button", { name: "Repair", exact: true }).click();
  return panel;
}

test.describe("RGB-L1 consistency repair", () => {
  test("shows what the check refused, and the repair reconnects through the normal check", async ({
    context,
    extensionId,
  }) => {
    const page = await openSettings(context, extensionId, settingsRgbFixture);
    await openNodeless(page);
    await stubRgbL1(page, ["refuse", "ok"]);

    const panel = await connectAndRepair(page);
    await expect(page.getByText("Repaired", { exact: true })).toBeVisible();
    await expect(panel).toHaveCount(0);
    expect(await calls(page)).toEqual(["connect", "repair", "connect"]);
    const repair = await page.evaluate(
      () =>
        (window as unknown as { rgbL1Log: { action: string; data: unknown }[] }).rgbL1Log[1].data,
    );
    expect(repair).toMatchObject({ indexerUrl: "https://rgb-indexer.example.invalid/api" });
  });

  test("keeps the details when the check still refuses after the repair", async ({
    context,
    extensionId,
  }) => {
    const page = await openSettings(context, extensionId, settingsRgbFixture);
    await openNodeless(page);
    await stubRgbL1(page, ["refuse", "refuse"]);

    const panel = await connectAndRepair(page);
    await expect(page.getByText("Repair did not fix it", { exact: true })).toBeVisible();
    await expect(panel).toBeVisible();
    expect(await calls(page)).toEqual(["connect", "repair", "connect"]);
  });

  test("cancelling the confirmation repairs nothing", async ({ context, extensionId }) => {
    const page = await openSettings(context, extensionId, settingsRgbFixture);
    await openNodeless(page);
    await stubRgbL1(page, ["refuse"]);

    await page.getByRole("button", { name: /^(Re)?[Cc]onnect$/ }).click();
    const panel = page.getByTestId("rgb-l1-inconsistency");
    await panel.getByTestId("rgb-l1-repair").click();
    const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(panel).toBeVisible();
    expect(await calls(page)).toEqual(["connect"]);
  });
});
