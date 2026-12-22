import type { BrowserContext, Page } from "@playwright/test";
import { test, expect } from "./fixtures/extension";
import {
  CONFIRMATION_POPUP_PATH,
  FAKE_DAPP_URL,
  clickPopupAction,
  expireConnectDenials,
} from "./helpers/confirmation-popup";
import { onboardUnlockedWallet } from "./helpers/unlocked-wallet";

/**
 * Approval popups, end to end: a window closed without an answer is not a
 * refusal, a refusal holds the site's prompts back for a while, and a prompt
 * survives the service worker restarting underneath it.
 */

type EnableResult = { ok: true } | { ok: false; code?: string; message?: string };

const seenRequestIds = new Set<string>();

async function openDapp(context: BrowserContext): Promise<Page> {
  await context.route(FAKE_DAPP_URL, (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: "<!doctype html><title>dapp</title><h1>dapp</h1>",
    }),
  );
  const page = await context.newPage();
  await page.goto(FAKE_DAPP_URL, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => typeof (window as never as { webln?: unknown }).webln !== "undefined",
  );
  return page;
}

function callEnable(page: Page): Promise<EnableResult> {
  return page.evaluate(async () => {
    try {
      await (window as never as { webln: { enable(): Promise<void> } }).webln.enable();
      return { ok: true as const };
    } catch (error) {
      const e = error as { code?: string; message?: string };
      return { ok: false as const, code: e.code, message: e.message };
    }
  });
}

/** A popup for a request that has not been answered yet, or null if none opens. */
async function nextPopup(context: BrowserContext, timeoutMs = 6000): Promise<Page | null> {
  const idOf = (url: string) => new URL(url).searchParams.get("requestId") ?? "";
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = context
      .pages()
      .find((p) => p.url().includes(CONFIRMATION_POPUP_PATH) && !seenRequestIds.has(idOf(p.url())));
    if (found) {
      seenRequestIds.add(idOf(found.url()));
      await found.waitForLoadState("domcontentloaded").catch(() => {});
      return found;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  return null;
}

const deny = (popup: Page) =>
  clickPopupAction(popup.getByRole("button", { name: "Deny", exact: true }));
const allow = (popup: Page) => clickPopupAction(popup.getByRole("button", { name: "Connect" }));

test.describe("Approval popups", () => {
  test.setTimeout(150_000);

  // A site can only connect to a wallet that is set up, and an unlocked one
  // connects without an unlock prompt of its own.
  test.beforeEach(async ({ context, extensionId }) => {
    await onboardUnlockedWallet(context, extensionId);
  });

  test("a closed window reads as POPUP_CLOSED and holds back only a short while", async ({
    context,
  }) => {
    const page = await openDapp(context);

    const first = callEnable(page);
    const popup = await nextPopup(context);
    expect(popup).not.toBeNull();
    await popup!.close();

    const closed = await first;
    expect(closed).toMatchObject({ ok: false, code: "POPUP_CLOSED" });
    expect(closed.ok === false && closed.message).not.toMatch(/cancel|denied|reject/i);

    // A page calling in a loop must not reopen the window each time it is
    // closed: the next ask is held back without a prompt, and not as a denial.
    expect(await callEnable(page)).toMatchObject({ ok: false, code: "CONNECT_BACKOFF" });
    expect(await nextPopup(context, 1000)).toBeNull();

    // Once that short back-off is gone the page can simply ask again.
    await expireConnectDenials(context);
    const second = callEnable(page);
    const again = await nextPopup(context);
    expect(again, "a second popup opens after a closed window").not.toBeNull();
    await allow(again!);
    expect(await second).toEqual({ ok: true });
  });

  test("a denial holds back every retry until the back-off is cleared", async ({ context }) => {
    const page = await openDapp(context);

    const first = callEnable(page);
    const popup = await nextPopup(context);
    expect(popup).not.toBeNull();
    await deny(popup!);
    expect(await first).toMatchObject({ ok: false, code: "USER_REJECTED" });

    // Past the page's own short hold-off, a retry is refused by the background
    // without a prompt, with a code that says why rather than a fresh rejection.
    await page.waitForTimeout(2_500);
    expect(await callEnable(page)).toMatchObject({ ok: false, code: "CONNECT_BACKOFF" });
    expect(await nextPopup(context, 1000)).toBeNull();

    // Once the back-off is gone the site can ask again.
    await expireConnectDenials(context);
    const retry = callEnable(page);
    const again = await nextPopup(context);
    expect(again, "a retry after the back-off prompts again").not.toBeNull();
    await allow(again!);
    expect(await retry).toEqual({ ok: true });
  });

  test("an approval given after the worker restarted is not lost", async ({ context }) => {
    const page = await openDapp(context);
    const worker = context.serviceWorkers()[0];
    await worker.evaluate(() => {
      (globalThis as never as Record<string, string>).__alive = "yes";
    });

    const first = callEnable(page);
    const popup = await nextPopup(context);
    expect(popup).not.toBeNull();

    // Stop the worker while the popup is open, then wake it.
    const cdp = await context.newCDPSession(page);
    await cdp.send("ServiceWorker.enable");
    await cdp.send("ServiceWorker.stopAllWorkers");
    await page.waitForTimeout(1500);
    await popup!.evaluate(() =>
      chrome.runtime.sendMessage({ action: "KEEP_ALIVE" }).catch(() => {}),
    );
    await page.waitForTimeout(500);
    const restarted = await context
      .serviceWorkers()
      .at(-1)!
      .evaluate(() => (globalThis as never as Record<string, string>).__alive ?? "gone");
    expect(restarted, "the worker really restarted").toBe("gone");

    await allow(popup!);

    // The page is told to try again, never that the user refused.
    expect(await first).toMatchObject({ ok: false, code: "REQUEST_INTERRUPTED" });

    // The approval was kept: once it has landed, the retry succeeds without
    // asking a second time.
    await expect.poll(() => popup!.isClosed(), { timeout: 10_000 }).toBe(true);
    expect(await callEnable(page)).toEqual({ ok: true });
    expect(await nextPopup(context, 1500)).toBeNull();
  });

  test("a retry after the worker restarted replaces the orphaned prompt", async ({ context }) => {
    const page = await openDapp(context);

    const first = callEnable(page);
    const orphan = await nextPopup(context);
    expect(orphan).not.toBeNull();

    const cdp = await context.newCDPSession(page);
    await cdp.send("ServiceWorker.enable");
    await cdp.send("ServiceWorker.stopAllWorkers");
    expect(await first).toMatchObject({ ok: false, code: "REQUEST_INTERRUPTED" });

    // The page retries on its own, before the user touched the old window.
    const retry = callEnable(page);
    const fresh = await nextPopup(context);
    expect(fresh, "the retry opens a new prompt").not.toBeNull();

    // One question, one window: the orphan is gone.
    await expect.poll(() => orphan!.isClosed(), { timeout: 10_000 }).toBe(true);
    await allow(fresh!);
    expect(await retry).toEqual({ ok: true });
  });
});
