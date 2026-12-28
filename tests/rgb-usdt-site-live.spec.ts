/**
 * A site asks a new mainnet wallet for a USDT invoice, with the real RGB engine
 * and the public mainnet indexer. The wallet holds nothing and nothing is sent.
 *
 * Run: pnpm run build && RGB_MAINNET_LIVE=1 npx playwright test tests/rgb-usdt-site-live.spec.ts
 */
import type { Page } from "@playwright/test";
import { expect, lockWallet, test } from "./fixtures/extension";
import {
  clickPopupAction,
  CONFIRMATION_POPUP_PATH,
  FAKE_DAPP_URL,
} from "./helpers/confirmation-popup";
import { LockScreenPage } from "./helpers/page-objects/lock-screen";
import { TEST_CREDENTIALS } from "./helpers/test-data";
import { onboardUnlockedWallet } from "./helpers/unlocked-wallet";

const USDT = "rgb:k5Xrr3uw-jJ38RVZ-dDWbmiW-4qBqh9i-uUR4V7X-R_yHB58";

test.skip(!process.env.RGB_MAINNET_LIVE, "Needs the public mainnet indexer");
// Wallet creation renders a recovery phrase; keep recordings off.
test.use({ trace: "off", video: "off", screenshot: "off" });

const ready = (site: Page) =>
  expect
    .poll(
      () =>
        site.evaluate(async () => {
          try {
            return (await (window as any).rgb.getInfo())?.ready === true;
          } catch {
            return false;
          }
        }),
      { timeout: 90_000, intervals: [2000] },
    )
    .toBe(true);

test("a site gets a USDT invoice once the wallet's first notice is accepted", async ({
  context,
  extensionId,
}) => {
  test.setTimeout(240_000);
  const wallet = await onboardUnlockedWallet(context, extensionId);
  const origin = new URL(FAKE_DAPP_URL).origin;
  // The state of a wallet that has not accepted the notice yet.
  await wallet.evaluate(async (site) => {
    await chrome.storage.local.remove("betaAckAt");
    await chrome.storage.local.set({
      mainnetRiskAckAt: false,
      webappPermissions: {
        [site]: { origin: site, approvedAt: Date.now(), methods: ["makeInvoice", "createInvoice"] },
      },
    });
  }, origin);
  // Reconnect without the acceptance, as at first start.
  await lockWallet(wallet);
  await wallet.reload({ waitUntil: "domcontentloaded" });
  await new LockScreenPage(wallet).unlock(TEST_CREDENTIALS.password);

  await context.route(`${origin}/**`, (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<h1>USDT shop</h1>" }),
  );
  const site = await context.newPage();
  await site.goto(FAKE_DAPP_URL);
  await site.waitForFunction(() => typeof (window as any).rgb?.enable === "function");
  await site.evaluate(() => (window as any).rgb.enable());
  await ready(site);

  const ask = async () => {
    const opened = context.waitForEvent("page", {
      predicate: (page) => page.url().includes(CONFIRMATION_POPUP_PATH),
      timeout: 30_000,
    });
    const answer = site.evaluate(async (assetId) => {
      try {
        return await (window as any).rgb.witnessReceive({ assetId, amount: 25_000_000 });
      } catch (error) {
        return { code: (error as any).code, message: (error as any).message };
      }
    }, USDT);
    const popup = await opened;
    const create = popup.getByRole("button", { name: "Create", exact: true });
    await expect(create).toBeEnabled({ timeout: 10_000 });
    if (process.env.RGB_UI_SHOTS)
      await popup.screenshot({ path: `${process.env.RGB_UI_SHOTS}/site-request.png` });
    await clickPopupAction(create);
    const result = await answer;
    await expect.poll(() => popup.isClosed()).toBe(true);
    return result;
  };

  expect(await ask()).toMatchObject({ code: "ASSET_NOT_FOUND" });

  await expect(wallet.getByText("Real funds at risk")).toBeVisible({ timeout: 30_000 });
  if (process.env.RGB_UI_SHOTS)
    await wallet.screenshot({ path: `${process.env.RGB_UI_SHOTS}/first-notice.png` });
  await wallet.getByRole("checkbox").check();
  await wallet.getByRole("button", { name: "I understand" }).click();

  const invoice = await ask();
  expect(invoice).toMatchObject({ invoice: expect.stringContaining("k5Xrr3uw") });
});
