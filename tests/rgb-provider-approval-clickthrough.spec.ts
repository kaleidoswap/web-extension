/**
 * window.rgb approval — clicking the real buttons.
 *
 * `rgb-provider-approval.spec.ts` (the sibling spec) proves only that a
 * confirmation window *appears*. That is a weaker claim than it looks: with no
 * wallet onboarded the background never reaches the RGB handler at all, because
 * `RGB_ISSUE_ASSET` maps to the `issueAsset` capability and every gated request
 * is funnelled through `ensureWalletUnlockedForDapp` first — so the window that
 * pops up is an `UNLOCK_WALLET` prompt, and "it prompted" is satisfied without
 * the issuance dialog ever rendering.
 *
 * This spec therefore onboards a real wallet, so the popup under test is the
 * genuine `RGB_ISSUE_ASSET` dialog, and then clicks its actual Deny / Confirm
 * controls to assert what each one does to the caller's promise:
 *
 *   Deny    → the request dies at approval ("cancelled by user").
 *   Confirm → the request passes approval and is handed to the wallet.
 *
 * That second assertion is deliberately weak about the *outcome*, because no
 * RGB node is connected here and what the wallet then does is out of scope.
 * The only thing observable from the dApp side — and the only thing claimed —
 * is that the settled result is no longer a cancellation. A success is accepted
 * for the same reason: it also proves the click carried the request onwards.
 *
 * Note the approve button reads "Create" for issuance. It is also disabled for
 * APPROVE_ARM_DELAY_MS (500ms) after the popup becomes ready, so it must be
 * awaited as enabled rather than clicked immediately.
 *
 * Run:  pnpm run build && npx playwright test tests/rgb-provider-approval-clickthrough.spec.ts
 */

import type { BrowserContext, Page, Worker } from "@playwright/test";
import { test, expect, openPopup, lockWallet } from "./fixtures/extension";
import { LockScreenPage } from "./helpers/page-objects/lock-screen";
import { OnboardingPage } from "./helpers/page-objects/onboarding";
import { TEST_CREDENTIALS } from "./helpers/test-data";
import { clickPopupAction } from "./helpers/confirmation-popup";

const DAPP_ORIGIN = "http://localhost:37651";

const DAPP_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>rgb clickthrough probe</title></head>
<body><h1>rgb clickthrough probe</h1></body></html>`;

/** Distinctive ticker so "the dialog names the asset" cannot pass by accident. */
const TICKER = "CLKTHRU";
const ASSET_NAME = "Clickthrough Asset";

const CONFIRMATION_PATH = "confirmation-popup.html";

async function getBackground(context: BrowserContext): Promise<Worker> {
  return (
    context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker", { timeout: 30000 }))
  );
}

/**
 * Onboard a real wallet through the popup and leave it unlocked.
 *
 * Two things here are load-bearing rather than incidental:
 *
 *  - `completeCreateOnboarding` drives the node-less RGB mode choice, which is
 *    what leaves an RGB-L1 config in storage for `connectRgbFamilyAfterUnlock`
 *    to connect against.
 *  - Onboarding ends by locking the wallet, and whether the page object then
 *    lands on the dashboard before or after that lock is a race. An explicit
 *    lock → reload → unlock makes "unlocked" deterministic, so `enable()` never
 *    meets an UNLOCK_WALLET prompt, and it is also the transition that connects
 *    RGB_L1 (`ensureAdapterConnected` has no RGB_L1 branch).
 *  - The popup page is returned, not closed. The background holds the unlocked
 *    mnemonic in service-worker memory; keeping an extension page alive keeps
 *    the worker from being evicted mid-test and silently re-locking the wallet,
 *    which would replace the issuance prompt with an UNLOCK_WALLET one.
 */
async function onboardUnlockedWallet(context: BrowserContext, extensionId: string): Promise<Page> {
  const page = await openPopup(context, extensionId);
  const onboarding = new OnboardingPage(page);
  await onboarding.completeCreateOnboarding(TEST_CREDENTIALS.password);

  await pinRgbL1ToMutinynet(context);
  // `lockWallet` locks the background, but the already-rendered dashboard does
  // not swap itself for the lock screen — reload so the popup mounts it and the
  // password field the page object fills actually exists.
  await lockWallet(page);
  await page.reload({ waitUntil: "domcontentloaded" });
  await new LockScreenPage(page).unlock(TEST_CREDENTIALS.password);
  return page;
}

/**
 * Pre-approve the dApp origin, so `enable()` does not need a prompt of its own
 * and the only confirmation in play is the issuance one.
 *
 * The record grants `issueAsset` explicitly: a record without a `methods` list
 * grants no capability, so the request would fail before any prompt with
 * "This site is not permitted to use issueAsset".
 *
 * Must run *after* onboarding — onboarding writes wallet state over
 * `chrome.storage.local` and a permission seeded earlier can be lost.
 */
async function approveOrigin(context: BrowserContext) {
  const background = await getBackground(context);
  await background.evaluate(async (origin) => {
    await chrome.storage.local.set({
      webappPermissions: { [origin]: { origin, approvedAt: Date.now(), methods: ["issueAsset"] } },
    });
  }, DAPP_ORIGIN);
}

async function openEnabledDapp(context: BrowserContext): Promise<Page> {
  await context.route(`${DAPP_ORIGIN}/`, (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: DAPP_HTML }),
  );
  const page = await context.newPage();
  await page.goto(`${DAPP_ORIGIN}/`, { waitUntil: "domcontentloaded" });
  // The provider is injected asynchronously via the content script relay.
  await page.waitForFunction(
    () => typeof (window as never as { rgb?: unknown }).rgb !== "undefined",
    null,
    { timeout: 15000 },
  );
  await page.evaluate(async () => {
    await (window as never as { rgb: { enable: () => Promise<void> } }).rgb.enable();
  });
  return page;
}

/**
 * Point the RGB-L1 wallet at the signet indexer before it connects.
 *
 * The shipped default network is mainnet, whose default indexer is the public
 * `https://blockstream.info/api`. That endpoint rate-limits: after a few dozen
 * onboarding runs it answers 429 for a while, RGB-L1 connect fails, and every
 * issuance test fails with "No RGB wallet is connected" — a failure that looks
 * exactly like a product bug but is really a shared public API pushing back.
 *
 * `esplora.mutinynet.kaleidoswap.com` is our own indexer and is already in the
 * manifest's `host_permissions` (required — `connectRgbFamilyAfterUnlock`
 * refuses any indexer without host access). Which chain the wallet syncs is
 * irrelevant to what this spec asserts, so pin it and stop depending on
 * someone else's rate limiter.
 */
async function pinRgbL1ToMutinynet(context: BrowserContext) {
  const background = await getBackground(context);
  await background.evaluate(async () => {
    const stored = await chrome.storage.local.get(["protocols", "rgbMode"]);
    const protocols = (stored.protocols ?? {}) as Record<string, Record<string, unknown>>;
    await chrome.storage.local.set({
      rgbMode: "l1",
      protocols: {
        ...protocols,
        rgbL1: {
          ...(protocols.rgbL1 ?? {}),
          network: "mutinynet",
          indexerUrl: "https://esplora.mutinynet.kaleidoswap.com",
        },
      },
    });
  });
}

/**
 * Wait for the node-less RGB-L1 adapter, connected by the unlock in
 * `onboardUnlockedWallet`, to report ready.
 *
 * This is the precondition the whole spec rests on: issuance resolves the RGB
 * adapter *before* it prompts, so with nothing connected the request dies as
 * "No RGB wallet is connected" and no dialog ever appears.
 *
 * The poll is deliberately slow. `getInfo` is the right probe — it's
 * read-only, never prompts, and reports readiness as data rather than throwing
 * — but a tight loop is counterproductive: a failed lazy-adapter load resets
 * `adapterPromise`, so hammering it restarts the wasm load and it never settles.
 */
async function connectRgbAndWait(dapp: Page, timeoutMs = 90000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    last = await dapp.evaluate(async () => {
      try {
        return await (
          window as never as { rgb: { getInfo: () => Promise<unknown> } }
        ).rgb.getInfo();
      } catch (e) {
        return { error: String((e as Error)?.message ?? e) };
      }
    });
    if ((last as { ready?: boolean })?.ready === true) return;
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(
    `RGB adapter never reported ready within ${timeoutMs}ms. Last getInfo: ${JSON.stringify(last)}`,
  );
}

function confirmationPages(context: BrowserContext): Page[] {
  return context.pages().filter((p) => p.url().includes(CONFIRMATION_PATH));
}

/**
 * Wait for the confirmation window and for it to finish its loading state.
 *
 * `dapp` is only used to enrich the failure message: when no window shows up,
 * the interesting fact is almost never "the window was slow" but what the
 * background told the caller instead.
 */
async function waitForConfirmation(
  context: BrowserContext,
  dapp: Page,
  timeoutMs = 20000,
): Promise<Page> {
  const deadline = Date.now() + timeoutMs;
  let popup: Page | undefined;
  while (Date.now() < deadline) {
    [popup] = confirmationPages(context);
    if (popup) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!popup) {
    // `RGB_ISSUE_ASSET` resolves the adapter and checks for `issueAssetNia`
    // *above* its `showUserConfirmation` call, so a capability miss aborts the
    // request with no UI at all. The caller's rejection says which it was.
    const settled = await readResult(dapp).catch(() => undefined);
    throw new Error(
      `No confirmation window appeared within ${timeoutMs}ms.\n` +
        `Caller result: ${JSON.stringify(settled)}\n` +
        `Open pages:\n` +
        context
          .pages()
          .map((p) => `  - ${p.url()}`)
          .join("\n"),
    );
  }
  await popup.waitForLoadState("domcontentloaded");
  // "ready" state is what arms the buttons; Deny renders only once there.
  await popup.getByRole("button", { name: "Deny", exact: true }).waitFor({
    state: "visible",
    timeout: 20000,
  });
  return popup;
}

/**
 * Assert the open dialog really is the RGB issuance one.
 *
 * Without this the Deny/Confirm clicks below would happily drive whatever else
 * the background put on screen — most plausibly an UNLOCK_WALLET prompt if the
 * wallet re-locked — and the spec would report a pass for the wrong dialog. The
 * failure message dumps the dialog's own text so that case is obvious.
 *
 * Keyed off the subtitle, not the config table's `title` ("Issue RGB Asset"):
 * that title is never rendered — the popup draws only the logo, a protocol
 * badge and the countdown in its header — so a title-based selector matches
 * nothing for any confirmation type.
 */
const ISSUANCE_SUBTITLE = "wants to mint a new RGB asset in your wallet";

async function expectIssuanceDialog(popup: Page) {
  const subtitle = popup.getByText(ISSUANCE_SUBTITLE, { exact: false }).first();
  if (!(await subtitle.isVisible().catch(() => false))) {
    const shown = (
      await popup
        .locator("body")
        .innerText()
        .catch(() => "<unreadable>")
    )
      .split("\n")
      .filter(Boolean)
      .slice(0, 12)
      .join(" | ");
    throw new Error(`Expected the RGB issuance dialog, got: ${shown}`);
  }
}

/** Fire a provider call without awaiting it — an approval call never settles until answered. */
async function callDetached(page: Page, expression: string) {
  await page.evaluate((expr) => {
    const w = window as never as Record<string, unknown>;
    w.__rgbResult = "pending";
    // eslint-disable-next-line no-new-func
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

function issueAssetCall(ticker: string): string {
  return `window.rgb.issueAsset({ schema: 'NIA', ticker: '${ticker}', name: '${ASSET_NAME}', amounts: [1000], precision: 0 })`;
}

type SettledResult = { ok: boolean; value?: unknown; error?: string };

async function readResult(page: Page): Promise<unknown> {
  return page.evaluate(() => (window as never as Record<string, unknown>).__rgbResult);
}

async function waitForSettled(page: Page, timeoutMs = 90000): Promise<SettledResult> {
  await page.waitForFunction(
    () => (window as never as Record<string, unknown>).__rgbResult !== "pending",
    null,
    { timeout: timeoutMs },
  );
  return (await readResult(page)) as SettledResult;
}

/** Wording the background uses when approval itself was refused. */
const CANCELLATION = /cancel|denied|rejected|refused|timed out/i;

test.describe("window.rgb issuance — the user actually clicks", () => {
  // Onboarding, a lock/unlock cycle and the RGB-L1 wasm connect (polled for up
  // to 90s) do not fit the 30s default.
  test.describe.configure({ timeout: 180_000 });

  test("Deny stops the request at approval", async ({ context, extensionId }) => {
    await onboardUnlockedWallet(context, extensionId);
    await approveOrigin(context);
    const dapp = await openEnabledDapp(context);
    await connectRgbAndWait(dapp);

    await callDetached(dapp, issueAssetCall(TICKER));

    const popup = await waitForConfirmation(context, dapp);
    await expectIssuanceDialog(popup);

    // Still undecided while the dialog is up — the click is what settles it.
    expect(await readResult(dapp)).toBe("pending");

    await clickPopupAction(popup.getByRole("button", { name: "Deny", exact: true }));

    const result = await waitForSettled(dapp, 30000);
    expect(result.ok, `Deny must not report success: ${JSON.stringify(result)}`).toBe(false);
    // The specific message proves the request died at the approval gate rather
    // than somewhere deeper in the wallet.
    expect(result.error ?? "").toMatch(/cancelled by user/i);
  });

  test("the dialog names the requested asset", async ({ context, extensionId }) => {
    await onboardUnlockedWallet(context, extensionId);
    await approveOrigin(context);
    const dapp = await openEnabledDapp(context);
    await connectRgbAndWait(dapp);

    await callDetached(dapp, issueAssetCall(TICKER));

    const popup = await waitForConfirmation(context, dapp);
    await expectIssuanceDialog(popup);

    // The ticker must be on screen — a dialog that asks the user to approve
    // minting an asset it does not name is not consent.
    await expect(popup.getByText(TICKER, { exact: false }).first()).toBeVisible();
    await expect(popup.getByText(ASSET_NAME, { exact: false }).first()).toBeVisible();
    // And the requesting site, so the user can tell who is asking. The popup
    // shows the bare hostname the background passed as `domain` — "localhost",
    // without the port — so don't assert on the full origin.
    await expect(popup.getByText("localhost", { exact: false }).first()).toBeVisible();

    await clickPopupAction(popup.getByRole("button", { name: "Deny", exact: true }));
  });

  test("Confirm carries the request past approval into the wallet", async ({
    context,
    extensionId,
  }) => {
    await onboardUnlockedWallet(context, extensionId);
    await approveOrigin(context);
    const dapp = await openEnabledDapp(context);
    await connectRgbAndWait(dapp);

    await callDetached(dapp, issueAssetCall("CONFIRMD"));

    const popup = await waitForConfirmation(context, dapp);
    await expectIssuanceDialog(popup);

    // Issuance approves with "Create". The button is disabled until the arm
    // delay elapses, so wait for enabled instead of
    // clicking blind — a click on the disabled button is silently dropped by
    // `handleResponse`'s `!approveArmed` guard and the test would then hang.
    const confirm = popup.getByRole("button", { name: /Create/, exact: false }).first();
    await expect(confirm).toBeEnabled({ timeout: 10000 });
    await clickPopupAction(confirm);

    // Issuance runs against rgb-lib with no funded, connected RGB node, so it
    // is expected to fail. The claim under test is only that it got past the
    // approval gate, which shows up as a failure that is NOT a cancellation.
    const result = await waitForSettled(dapp);
    if (result.ok) {
      // Nothing to prove — it reached the wallet and the wallet did the work.
      return;
    }
    expect(
      result.error ?? "",
      `Confirm must not surface as a cancellation: ${JSON.stringify(result)}`,
    ).not.toMatch(CANCELLATION);
    expect(result.error ?? "").not.toBe("");
  });

  test("read-only calls return data without prompting", async ({ context, extensionId }) => {
    await onboardUnlockedWallet(context, extensionId);
    await approveOrigin(context);
    const dapp = await openEnabledDapp(context);

    // getInfo is the one read that always answers with a payload — it reports
    // adapter readiness rather than throwing when no RGB wallet is connected.
    await callDetached(dapp, "window.rgb.getInfo()");
    const info = await waitForSettled(dapp, 30000);
    expect(info.ok, `getInfo must answer: ${JSON.stringify(info)}`).toBe(true);
    const payload = info.value as { methods?: unknown; network?: unknown };
    expect(Array.isArray(payload?.methods)).toBe(true);
    expect(payload).toHaveProperty("network");

    // No read may put a window in front of the user, whether it can answer from
    // a connected adapter or not.
    for (const expr of [
      "window.rgb.getInfo()",
      "window.rgb.listAssets()",
      "window.rgb.listTransfers()",
    ]) {
      await callDetached(dapp, expr);
      // Give the background a real chance to open a window before concluding it
      // did not — a bare check would pass by racing it.
      await dapp.waitForTimeout(1200);
      expect(confirmationPages(context), `${expr} must not prompt`).toHaveLength(0);
    }
  });
});
