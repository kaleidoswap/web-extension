import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "./fixtures/extension";
import {
  clickPopupAction,
  CONFIRMATION_POPUP_PATH,
  expireConnectDenials,
  FAKE_DAPP_URL,
} from "./helpers/confirmation-popup";
import { DashboardPage } from "./helpers/page-objects/dashboard";
import { onboardUnlockedWallet } from "./helpers/unlocked-wallet";

// Wallet creation renders a recovery phrase; keep recordings off even on retries.
test.use({ trace: "off", video: "off", screenshot: "off" });

async function waitForProvider(site: Page) {
  await site.waitForFunction(() => typeof window.rgb?.enable === "function");
}

function siteHasSubscription(wallet: Page) {
  return wallet.evaluate(async (origin) => {
    const { rgbDappEventSubscriptions } = await chrome.storage.session.get(
      "rgbDappEventSubscriptions",
    );
    return Object.hasOwn(rgbDappEventSubscriptions ?? {}, origin);
  }, new URL(FAKE_DAPP_URL).origin);
}

function callProvider(site: Page, method: "enable" | "getInfo") {
  return site.evaluate(async (operation) => {
    if (!window.rgb) throw new Error("Missing RGB provider");
    try {
      const value = await window.rgb[operation]();
      return { ok: true as const, value };
    } catch (error) {
      const { code, message } = error as { code?: string; message?: string };
      return { ok: false as const, code, message };
    }
  }, method);
}

async function answerConnect(
  context: BrowserContext,
  site: Page,
  extensionId: string,
  answer: "Deny" | "Connect",
) {
  const confirmation = context.waitForEvent("page", {
    predicate: (page) =>
      page.url().split("?")[0] === `chrome-extension://${extensionId}/${CONFIRMATION_POPUP_PATH}`,
    timeout: 15_000,
  });
  const result = callProvider(site, "enable");
  const popup = await Promise.race([
    confirmation,
    result.then((early) => {
      throw new Error(`RGB enable() returned before a consent prompt: ${JSON.stringify(early)}`);
    }),
  ]);
  await expect(popup.getByText("wants to connect to your KaleidoSwap wallet")).toBeVisible();
  await expect(
    popup.getByText(new URL(FAKE_DAPP_URL).hostname, { exact: true }).first(),
  ).toBeVisible();
  const button = popup.getByRole("button", { name: answer, exact: true });
  await expect(button).toBeEnabled();
  await clickPopupAction(button);
  await expect.poll(() => popup.isClosed()).toBe(true);
  return result;
}

test("RGB site access can be refused, granted, and revoked for an open dApp", async ({
  context,
  extensionId,
}) => {
  test.setTimeout(150_000);
  const wallet = await onboardUnlockedWallet(context, extensionId);
  const dashboard = new DashboardPage(wallet);
  await dashboard.waitForDashboard(30_000);

  await context.route(FAKE_DAPP_URL, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>RGB permission test dApp</title>",
    }),
  );
  const site = await context.newPage();
  await site.goto(FAKE_DAPP_URL);
  await waitForProvider(site);
  expect(await answerConnect(context, site, extensionId, "Deny")).toMatchObject({
    ok: false,
    code: "USER_REJECTED",
  });
  expect(await callProvider(site, "getInfo")).toMatchObject({ ok: false, code: "NOT_ENABLED" });

  await dashboard.openSettings();
  await wallet.getByText("Connected Apps", { exact: true }).click();
  await expect(wallet.getByText("No apps connected yet", { exact: true })).toBeVisible();
  await wallet.getByRole("button", { name: /back/i }).click();

  // A denial pauses the site's connect prompts for a while; let it run out.
  await expireConnectDenials(context);
  await site.reload();
  await waitForProvider(site);
  expect(await answerConnect(context, site, extensionId, "Connect")).toMatchObject({ ok: true });
  await site.reload();
  await waitForProvider(site);
  expect(await callProvider(site, "enable")).toMatchObject({ ok: true });
  expect(await callProvider(site, "getInfo")).toMatchObject({
    ok: true,
    value: { ready: expect.any(Boolean) },
  });
  await site.evaluate(() => window.rgb!.on("transferReceived", () => {}));
  await expect.poll(() => siteHasSubscription(wallet)).toBe(true);

  await wallet.getByText("Connected Apps", { exact: true }).click();
  await expect(wallet.getByText("Connected apps (1)", { exact: true })).toBeVisible();
  await wallet.getByText(new URL(FAKE_DAPP_URL).hostname, { exact: true }).first().click();
  await wallet.getByRole("button", { name: "Revoke", exact: true }).click();
  await wallet.getByRole("dialog").getByRole("button", { name: "Continue", exact: true }).click();
  await expect(wallet.getByText("No apps connected yet", { exact: true })).toBeVisible();

  await expect.poll(() => siteHasSubscription(wallet)).toBe(false);
  await expect.poll(() => site.evaluate(() => window.rgb?.enabled)).toBe(false);
  expect(await callProvider(site, "getInfo")).toMatchObject({ ok: false, code: "NOT_ENABLED" });
  expect(await answerConnect(context, site, extensionId, "Deny")).toMatchObject({
    ok: false,
    code: "USER_REJECTED",
  });
  // The denial outlives a reload: the site cannot simply ask again.
  await site.reload();
  await waitForProvider(site);
  expect(await callProvider(site, "enable")).toMatchObject({ ok: false, code: "CONNECT_BACKOFF" });
  expect(context.pages().some((page) => page.url().includes(CONFIRMATION_POPUP_PATH))).toBe(false);
});
