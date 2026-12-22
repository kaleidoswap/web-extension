/**
 * Which window.rgb requests open the extension, and which do not.
 *
 * The provider has two classes of method and they must behave differently:
 * reads should answer silently once the origin is connected, while anything
 * that moves an asset or creates wallet state must put a confirmation window in
 * front of the user. This spec asserts the split empirically rather than by
 * reading the handler table, because the popup is created by
 * `chrome.windows.create` deep inside the background worker and nothing about
 * the provider surface reveals whether a given call reaches it.
 *
 * Run:  pnpm run build && npx playwright test tests/rgb-provider-approval.spec.ts
 */

import type { BrowserContext, Page, Worker } from "@playwright/test";
import { test, expect } from "./fixtures/extension";
import { onboardUnlockedWallet } from "./helpers/unlocked-wallet";

const DAPP_ORIGIN = "http://localhost:37651";

const DAPP_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>rgb approval probe</title></head>
<body><h1>rgb approval probe</h1></body></html>`;

async function getBackground(context: BrowserContext): Promise<Worker> {
  return (
    context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker", { timeout: 30000 }))
  );
}

/**
 * Pre-approve the origin so `enable()` does not itself need a prompt. Run it
 * after onboarding, which writes wallet state over `chrome.storage.local`.
 *
 * The record carries an explicit `issueAsset` grant: a record without a
 * `methods` list grants no capability, so issuance would be refused with
 * "not permitted" before any window opens.
 */
async function approveOrigin(context: BrowserContext) {
  const background = await getBackground(context);
  await background.evaluate(async (origin) => {
    await chrome.storage.local.set({
      webappPermissions: { [origin]: { origin, approvedAt: Date.now(), methods: ["issueAsset"] } },
    });
  }, DAPP_ORIGIN);
}

async function openDapp(context: BrowserContext): Promise<Page> {
  await context.route(`${DAPP_ORIGIN}/`, (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: DAPP_HTML }),
  );
  const page = await context.newPage();
  await page.goto(`${DAPP_ORIGIN}/`, { waitUntil: "domcontentloaded" });
  // Providers install together in one synchronous block, so waiting on rgb is
  // sufficient — and necessary, since the inject is asynchronous.
  await page.waitForFunction(
    () => typeof (window as never as { rgb?: unknown }).rgb !== "undefined",
    null,
    {
      timeout: 15000,
    },
  );
  return page;
}

/**
 * Count confirmation-popup pages currently open.
 *
 * The popup is a real extension page (`confirmation-popup.html`) opened in its
 * own window, so it shows up as a context page rather than anything the dApp
 * can see.
 */
function confirmationPages(context: BrowserContext): Page[] {
  return context.pages().filter((p) => p.url().includes("confirmation-popup.html"));
}

async function waitForConfirmation(
  context: BrowserContext,
  timeoutMs = 8000,
): Promise<Page | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const [popup] = confirmationPages(context);
    if (popup) return popup;
    await new Promise((r) => setTimeout(r, 150));
  }
  return null;
}

/** Fire a provider call without awaiting it — an approval call never settles until answered. */
async function callDetached(page: Page, expression: string) {
  await page.evaluate((expr) => {
    const w = window as never as Record<string, unknown>;
    w.__rgbResult = "pending";
    const fn = new Function(`return (${expr});`) as () => Promise<unknown>;
    void Promise.resolve()
      .then(fn)
      .then((v) => {
        w.__rgbResult = { ok: true, value: v };
      })
      .catch((e) => {
        w.__rgbResult = { ok: false, error: String((e as Error)?.message ?? e) };
      });
  }, expression);
}

/**
 * Wait for the node-less RGB-L1 wallet that the unlock connects in the
 * background. Issuance resolves the RGB adapter before it prompts, so asked
 * any earlier it fails with "No RGB wallet is connected" and no window opens.
 */
async function waitForRgbWallet(page: Page) {
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          (window as never as { rgb: { getInfo: () => Promise<{ ready?: boolean }> } }).rgb
            .getInfo()
            .then((info) => info?.ready === true)
            .catch(() => false),
        ),
      { timeout: 90_000, intervals: [2000] },
    )
    .toBe(true);
}

async function readResult(page: Page): Promise<unknown> {
  return page.evaluate(() => (window as never as Record<string, unknown>).__rgbResult);
}

test.describe("window.rgb — which requests open the extension", () => {
  test.setTimeout(150_000);

  // A site can only connect to a wallet that is set up, and an unlocked one
  // connects without an unlock prompt of its own.
  test.beforeEach(async ({ context, extensionId }) => {
    await onboardUnlockedWallet(context, extensionId);
    await approveOrigin(context);
  });

  test("read-only calls answer without opening a confirmation window", async ({ context }) => {
    const page = await openDapp(context);

    await page.evaluate(async () => {
      await (window as never as { rgb: { enable: () => Promise<void> } }).rgb.enable();
    });

    const reads = [
      "window.rgb.getInfo()",
      "window.rgb.listAssets()",
      "window.rgb.listTransfers()",
      "window.rgb.getTransferStatus('0')",
    ];

    for (const expr of reads) {
      await callDetached(page, expr);
      // Give the background a real chance to open a window before concluding
      // that it did not — a bare check would pass by racing it.
      await page.waitForTimeout(1200);
      expect(confirmationPages(context), `${expr} must not prompt`).toHaveLength(0);
    }
  });

  test("issueAsset opens a confirmation window and blocks until answered", async ({ context }) => {
    const page = await openDapp(context);
    await page.evaluate(async () => {
      await (window as never as { rgb: { enable: () => Promise<void> } }).rgb.enable();
    });
    await waitForRgbWallet(page);

    await callDetached(
      page,
      `window.rgb.issueAsset({ schema: 'NIA', ticker: 'PROBE', name: 'Probe Asset', amounts: [1], precision: 0 })`,
    );

    const popup = await waitForConfirmation(context);
    expect(popup, "issueAsset must prompt for approval").not.toBeNull();

    // The dApp promise must still be unsettled while the user decides.
    expect(await readResult(page)).toBe("pending");

    await popup!.close();
  });

  test("a rejected prompt surfaces as an error, not a silent success", async ({ context }) => {
    const page = await openDapp(context);
    await page.evaluate(async () => {
      await (window as never as { rgb: { enable: () => Promise<void> } }).rgb.enable();
    });
    await waitForRgbWallet(page);

    await callDetached(
      page,
      `window.rgb.issueAsset({ schema: 'NIA', ticker: 'PROBE2', name: 'Probe Two', amounts: [1], precision: 0 })`,
    );

    const popup = await waitForConfirmation(context);
    expect(popup).not.toBeNull();
    await popup!.close();

    // Closing the window is a rejection. The dApp must learn that.
    await page.waitForFunction(
      () => (window as never as Record<string, unknown>).__rgbResult !== "pending",
      null,
      { timeout: 15000 },
    );
    const result = (await readResult(page)) as { ok: boolean; error?: string };
    expect(result.ok).toBe(false);
    expect(result.error ?? "").not.toBe("");
  });

  test("an un-enabled origin cannot reach the wallet at all", async ({ context }) => {
    const page = await openDapp(context);
    // No enable() call. Reads must be refused by the provider itself.
    await callDetached(page, "window.rgb.listAssets()");
    await page.waitForFunction(
      () => (window as never as Record<string, unknown>).__rgbResult !== "pending",
      null,
      { timeout: 10000 },
    );
    const result = (await readResult(page)) as { ok: boolean; error?: string };
    expect(result.ok).toBe(false);
    expect(confirmationPages(context)).toHaveLength(0);
  });
});
