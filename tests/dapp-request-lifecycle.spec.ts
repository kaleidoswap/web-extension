import type { BrowserContext, Page } from "@playwright/test";
import { expect, openPopup, test } from "./fixtures/extension";
import {
  clickPopupAction,
  CONFIRMATION_POPUP_PATH,
  FAKE_DAPP_URL,
} from "./helpers/confirmation-popup";
import { OnboardingPage } from "./helpers/page-objects/onboarding";
import { TEST_CREDENTIALS } from "./helpers/test-data";

test.use({ extensionOffline: true, trace: "off", video: "off", screenshot: "off" });

async function openDapp(context: BrowserContext): Promise<Page> {
  await context.route(FAKE_DAPP_URL, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Wallet request tests</title>",
    }),
  );
  const page = await context.newPage();
  await page.goto(FAKE_DAPP_URL);
  await page.waitForFunction(() => typeof window.webln?.enable === "function");
  return page;
}

function nextConfirmation(context: BrowserContext, extensionId: string): Promise<Page> {
  return context.waitForEvent("page", {
    predicate: (page) =>
      page.url().split("?")[0] === `chrome-extension://${extensionId}/${CONFIRMATION_POPUP_PATH}`,
    timeout: 20_000,
  });
}

test("a fresh installation rejects enable without opening a prompt", async ({ context }) => {
  const dapp = await openDapp(context);
  const result = await dapp.evaluate(async () => {
    try {
      await window.webln!.enable();
      return { enabled: true };
    } catch (error) {
      return { code: (error as { code?: string }).code };
    }
  });

  expect(result).toEqual({ code: "NO_WALLET" });
  expect(context.pages().some((page) => page.url().includes(CONFIRMATION_POPUP_PATH))).toBe(false);
});

test("a timed-out Nostr connection reports the timeout, then the back-off", async ({
  context,
  extensionId,
}) => {
  test.setTimeout(90_000);
  const wallet = await openPopup(context, extensionId);
  await new OnboardingPage(wallet).completeOnboarding(TEST_CREDENTIALS.password);
  const dapp = await openDapp(context);
  const prompt = nextConfirmation(context, extensionId);
  const readKey = () =>
    dapp.evaluate(() =>
      window.nostr!.getPublicKey().then(
        () => null,
        (error) => (error as { code?: string }).code,
      ),
    );
  const first = readKey();

  const popup = await prompt;
  const requestId = new URL(popup.url()).searchParams.get("requestId");
  expect(requestId).toBeTruthy();
  await wallet.evaluate(
    (requestId) =>
      chrome.runtime.sendMessage({
        action: "CONFIRMATION_RESPONSE",
        data: { requestId, approved: false, responseData: { timedOut: true } },
      }),
    requestId,
  );
  expect(await first).toBe("CONNECTION_TIMED_OUT");
  await expect.poll(() => popup.isClosed()).toBe(true);
  expect(await readKey()).toBe("CONNECT_BACKOFF");
});

test("shows queued Nostr requests and the HTTP authorization target before signing", async ({
  context,
  extensionId,
}) => {
  test.setTimeout(90_000);
  const wallet = await openPopup(context, extensionId);
  await new OnboardingPage(wallet).completeOnboarding(TEST_CREDENTIALS.password);
  const dapp = await openDapp(context);
  const connect = nextConfirmation(context, extensionId);
  const target = "https://api.example.test/account/login?next=dashboard";
  const signResult = dapp.evaluate(async (url) => {
    const created_at = Math.floor(Date.now() / 1000);
    const sign = (kind: number, tags: string[][]) =>
      window.nostr!.signEvent({ kind, tags, content: "", created_at }).then(
        () => null,
        (error) => (error as { code?: string }).code,
      );
    return Promise.all([
      sign(27235, [
        ...Array.from({ length: 8 }, () => ["fixture", "value"]),
        ["u", url],
        ["method", "POST"],
      ]),
      sign(1, []),
    ]);
  }, target);

  const approval = await connect;
  const firstPending = nextConfirmation(context, extensionId);
  await clickPopupAction(approval.getByRole("button", { name: "Connect", exact: true }));
  const first = await firstPending;
  await expect(first.getByRole("status")).toHaveText("Request 1 of 2");
  await expect(first.getByText(`POST ${target}`, { exact: true })).toBeVisible();

  const secondPending = nextConfirmation(context, extensionId);
  await clickPopupAction(first.getByRole("button", { name: "Deny", exact: true }));
  const second = await secondPending;
  await expect(second.getByText("Request 1 of 2")).toHaveCount(0);
  await clickPopupAction(second.getByRole("button", { name: "Deny", exact: true }));
  expect(await signResult).toEqual(["USER_REJECTED", "USER_REJECTED"]);
});
