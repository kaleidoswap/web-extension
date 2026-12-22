import type { BrowserContext } from "@playwright/test";
import { test, expect, openPopup, lockWallet } from "./fixtures/extension";
import { CONFIRMATION_POPUP_PATH, FAKE_DAPP_URL } from "./helpers/confirmation-popup";

// A locked passkey wallet unlocks from the dApp confirmation window. Real
// browser WebAuthn with a virtual PRF authenticator: no developer secrets.

/**
 * Create a passkey wallet in `page`, mark setup finished and lock it, then have
 * a dApp ask to connect. The pending request is rendered in `page` itself: the
 * virtual authenticator, with its PRF secret, belongs to that tab and cannot be
 * copied into the confirmation window's tab.
 */
async function lockedWalletWithPendingConnect(context: BrowserContext, extensionId: string) {
  const page = await openPopup(context, extensionId);
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      ctap2Version: "ctap2_1",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
      hasPrf: true,
    },
  });
  await page.getByRole("button", { name: "Create New Wallet" }).click();
  await page.getByRole("button", { name: "Create with passkey", exact: true }).click();
  await expect(page.getByText("Wallet created", { exact: true })).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByTestId("onboarding-accounts")).toBeVisible();
  // Onboarding is unfinished here: mark setup done and the session idle so the
  // background reports the wallet as locked.
  await page.evaluate(() => chrome.storage.local.set({ firstTimeSetup: true, lastActivityTime: 0 }));
  await lockWallet(page);

  await context.route(FAKE_DAPP_URL, (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: "<!doctype html><title>dapp</title><h1>dapp</h1>",
    }),
  );
  const dapp = await context.newPage();
  await dapp.goto(FAKE_DAPP_URL, { waitUntil: "domcontentloaded" });
  await dapp.waitForFunction(() => typeof window.webln !== "undefined", null, { timeout: 15_000 });
  const enable = dapp.evaluate(() =>
    (window.webln as { enable(): Promise<void> }).enable().then(
      () => "enabled",
      (e: Error) => `rejected: ${e.message}`,
    ),
  );
  const popup = await context.waitForEvent("page", {
    predicate: (p) => p.url().includes(CONFIRMATION_POPUP_PATH),
    timeout: 15_000,
  });
  await popup.waitForLoadState("domcontentloaded");
  const requestUrl = popup.url();
  await page.goto(requestUrl, { waitUntil: "domcontentloaded" });
  return { page, cdp, authenticatorId, enable };
}

test("a locked passkey wallet unlocks and connects from the confirmation window", async ({
  context,
  extensionId,
}) => {
  test.setTimeout(120_000);
  const { page, enable } = await lockedWalletWithPendingConnect(context, extensionId);

  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  await page.getByRole("button", { name: /Unlock with passkey/i }).click();

  await expect(page.getByText("Approved", { exact: true })).toBeVisible({ timeout: 20_000 });
  expect(await enable).toBe("enabled");
});

test("a failed passkey unlock offers a retry and does not point at a password", async ({
  context,
  extensionId,
}) => {
  test.setTimeout(120_000);
  const { page, cdp, authenticatorId, enable } = await lockedWalletWithPendingConnect(
    context,
    extensionId,
  );

  // The passkey is no longer on this device: the ceremony is refused.
  await cdp.send("WebAuthn.clearCredentials", { authenticatorId });
  await page.getByRole("button", { name: /Unlock with passkey/i }).click();

  await expect(page.getByText("Passkey unlock failed. Try again.", { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByText(/password/i)).toHaveCount(0);
  // The request stays open: it was neither approved nor denied.
  await expect(page.getByRole("button", { name: /Unlock with passkey/i })).toBeEnabled();
  expect(await Promise.race([enable, new Promise((r) => setTimeout(() => r("pending"), 500))])).toBe(
    "pending",
  );
});
