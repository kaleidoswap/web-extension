/**
 * USDT-RGB swaps with the signet maker through the real popup.
 *
 * Opt-in: MAKER_RGB_SIGNET_MNEMONIC is a Mutinynet wallet holding BTC (and,
 * for the sell step, the maker's BFA USDT) on its RGB-L1 account. The profile
 * is kept under .qa-state between runs, so the wallet is imported once; run the
 * steps in order with MAKER_RGB_STEP: setup, buy-review, buy, sell-review,
 * sell, receive, recover, status. buy and sell fail unless every swap they
 * create settles.
 */

import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import { mkdir, writeFile } from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";

import { backupServerBlockArgs } from "../fixtures/extension";
import { DashboardPage } from "../helpers/page-objects/dashboard";
import { OnboardingPage } from "../helpers/page-objects/onboarding";
import { TEST_PASSWORD } from "./helpers/_helpers";
import { sendExtensionMessage } from "./helpers/live-popup";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const profileDir = path.join(root, ".qa-state/maker-rgb-signet/profile");
const outDir = path.join(root, ".qa-state/maker-rgb-signet/out");
const mnemonic = process.env.MAKER_RGB_SIGNET_MNEMONIC?.trim();
const step = process.env.MAKER_RGB_STEP ?? "status";

test.describe.configure({ retries: 0 });

async function launch(): Promise<{ context: BrowserContext; extensionId: string }> {
  await mkdir(profileDir, { recursive: true, mode: 0o700 });
  await mkdir(outDir, { recursive: true });
  const dist = path.join(root, "dist");
  const context = await chromium.launchPersistentContext(profileDir, {
    headless: false,
    locale: "en-US",
    viewport: { width: 400, height: 640 },
    args: [
      "--headless=new",
      `--disable-extensions-except=${dist}`,
      `--load-extension=${dist}`,
      "--no-sandbox",
      "--lang=en-US",
      ...backupServerBlockArgs(),
    ],
  });
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent("serviceworker", { timeout: 90_000 }));
  return { context, extensionId: new URL(worker.url()).host };
}

async function snap(page: Page, name: string) {
  await mkdir(outDir, { recursive: true });
  await page.screenshot({ path: path.join(outDir, `${name}.png`) });
  await writeFile(path.join(outDir, `${name}.txt`), await page.locator("body").innerText());
}

async function save(name: string, value: unknown) {
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, `${name}.json`), JSON.stringify(value, null, 1));
}

async function openWallet(context: BrowserContext, extensionId: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/index.html?view=popup`);
  const onboarding = new OnboardingPage(page);
  const unlock = page.getByRole("button", { name: "Unlock Wallet" });
  const deposit = page.locator('[data-testid="dashboard-action-deposit"]');
  await expect(page.locator("body")).not.toBeEmpty();
  await page.waitForTimeout(3_000);
  if (await unlock.isVisible().catch(() => false)) {
    await page.getByPlaceholder("Password", { exact: true }).fill(TEST_PASSWORD);
    await unlock.click();
  } else if (!(await deposit.isVisible().catch(() => false))) {
    await onboarding.completeImportOnboarding(mnemonic!, TEST_PASSWORD, { testNetworks: true });
  }
  await new DashboardPage(page).waitForDashboard(120_000);
  return page;
}

/** The maker's signet is Mutinynet: RGB-L1 (already there with test networks) and the swap network. */
async function useMutinynet(page: Page, dashboard: DashboardPage) {
  await dashboard.openAccountSettings("rgb");
  const network = page.getByRole("region", { name: "Network" });
  await network.getByRole("radio", { name: "Mutinynet", exact: true }).click();
  const apply = network.getByRole("button", { name: /^(Switch to|Connect on) Mutinynet$/ });
  if (await apply.isVisible()) await apply.click();
  await apply.waitFor({ state: "hidden", timeout: 5 * 60_000 });
  await snap(page, "setup-rgb-mutinynet");
  await dashboard.returnToDashboard(6, 30_000, TEST_PASSWORD);
  await dashboard.openSettings();
  const row = page.getByTestId("settings-swap-network");
  await row.scrollIntoViewIfNeeded();
  await row.getByRole("button").last().click();
  await page.getByText("Mutinynet", { exact: true }).last().click();
  await page.waitForTimeout(1_000);
  await snap(page, "setup-swap-network");
  await dashboard.returnToDashboard(6, 30_000, TEST_PASSWORD);
}

interface SwapSummary {
  readonly id: string;
  readonly kind: string;
  readonly createdAt: number;
  readonly status?: string;
  readonly claimed: boolean;
  readonly refundedAt?: number;
  readonly lastError?: string;
}

/** Maker statuses after which a swap that has not settled never will. */
const FAILED_STATUSES = new Set([
  "invoice.expired",
  "invoice.failedToPay",
  "swap.expired",
  "transaction.failed",
  "transaction.lockupFailed",
  "transaction.refunded",
]);

async function swapStatuses(page: Page) {
  const swaps = await sendExtensionMessage<unknown>(page, "MAKER_V2_LIST_SWAPS").catch(
    (e: Error) => `error: ${e.message}`,
  );
  return swaps;
}

function swapsSince(list: unknown, since: number): SwapSummary[] {
  const swaps = (list as { swaps?: SwapSummary[] } | null)?.swaps ?? [];
  return swaps.filter((s) => s.createdAt >= since);
}

/** A reverse is done once this wallet broadcast its claim; a submarine once the maker claimed the lockup. */
function settled(s: SwapSummary): boolean {
  return s.kind === "reverse" ? s.claimed : s.status === "transaction.claimed";
}

function failed(s: SwapSummary): boolean {
  return Boolean(s.refundedAt) || FAILED_STATUSES.has(s.status ?? "");
}

/**
 * Keep the browser up while the background settles; snapshot the list each
 * round. With `since`, stop early once every swap created from then on has
 * settled or failed, and return them.
 */
async function follow(
  page: Page,
  label: string,
  minutes: number,
  since?: number,
): Promise<SwapSummary[]> {
  let created: SwapSummary[] = [];
  for (let i = 0; i < minutes * 2; i += 1) {
    await page.waitForTimeout(30_000);
    await sendExtensionMessage(page, "MAKER_V2_REFRESH_STATUSES").catch(() => undefined);
    const swaps = await swapStatuses(page);
    await save(`${label}-swaps`, swaps);
    await snap(page, `${label}-progress`);
    if (since === undefined) continue;
    created = swapsSince(swaps, since);
    if (created.length > 0 && created.every((s) => settled(s) || failed(s))) break;
  }
  return created;
}

function expectAllSettled(created: SwapSummary[]) {
  expect(created.length, "the confirm created no swap").toBeGreaterThan(0);
  for (const s of created) {
    expect(settled(s), `swap ${s.id} did not settle: ${s.status ?? ""} ${s.lastError ?? ""}`).toBe(
      true,
    );
  }
}

async function swapScreen(page: Page, dashboard: DashboardPage) {
  await dashboard.clickSwap();
  const input = page.locator('[data-testid="swap-input-step"]');
  await input.waitFor({ timeout: 60_000 });
  await page.waitForTimeout(3_000);
  return input;
}

test("USDT-RGB maker swaps on signet", async () => {
  test.skip(!mnemonic, "MAKER_RGB_SIGNET_MNEMONIC is not set");
  test.setTimeout(40 * 60_000);
  const { context, extensionId } = await launch();
  const logs: string[] = [];
  context.on("page", (p) => p.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`)));
  try {
    const page = await openWallet(context, extensionId);
    page.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`));
    const dashboard = new DashboardPage(page);
    await dashboard.clickRefresh(8_000);
    await snap(page, `${step}-dashboard`);

    if (step === "setup") await useMutinynet(page, dashboard);

    if (step === "status" || step === "setup") {
      const read = (action: string, data: Record<string, unknown> = {}) =>
        sendExtensionMessage<unknown>(page, action, data).catch(
          (e: Error) => `error: ${e.message}`,
        );
      const status: Record<string, unknown> = {};
      for (let i = 0; i < Number(process.env.MAKER_RGB_ROUNDS ?? 12); i += 1) {
        status.btc = await read("GET_ONCHAIN_BALANCE", { protocol: "RGB_L1" });
        status.assets = await read("LIST_RGB_WALLET_ASSETS", { protocol: "RGB_L1" });
        if (/"id":"rgb:2FB8[^}]*"available":[1-9]/.test(JSON.stringify(status.assets))) break;
        await dashboard.clickRefresh(15_000);
      }
      status.swaps = await swapStatuses(page);
      await save("status", status);
    }

    if (step === "receive") {
      await page.getByRole("button", { name: "Receive USDT" }).click();
      await page.waitForTimeout(5_000);
      await snap(page, "receive-1");
      if (
        await page
          .getByText("Unused requests")
          .isVisible()
          .catch(() => false)
      ) {
        await page.getByText("Any amount").first().click();
        await page.waitForTimeout(3_000);
      }
      const amount = page.locator('input[placeholder="0"], input[inputmode="decimal"]').first();
      if (await amount.isVisible().catch(() => false)) {
        await amount.fill(process.env.MAKER_RGB_USDT ?? "30");
        await page.waitForTimeout(1_000);
      }
      const generate = page.getByRole("button", { name: /Generate invoice/ }).last();
      if (await generate.isVisible().catch(() => false)) await generate.click();
      await page.getByRole("button", { name: "Copy invoice" }).waitFor({ timeout: 3 * 60_000 });
      await snap(page, "receive-2");
      const found = await page.evaluate(() => {
        const hits = new Set<string>();
        for (const el of Array.from(document.querySelectorAll("*"))) {
          for (const attr of Array.from(el.attributes)) {
            const m = attr.value.match(/rgb:[^\s"']+/);
            if (m) hits.add(m[0]);
          }
        }
        for (const m of document.body.innerHTML.matchAll(/rgb:[A-Za-z0-9~_\-/:?=&.%]+/g))
          hits.add(m[0]);
        return [...hits];
      });
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.getByRole("button", { name: "Copy invoice" }).click();
      await page.waitForTimeout(1_000);
      const copied = await page
        .evaluate(() => navigator.clipboard.readText())
        .catch((e) => `error: ${e}`);
      await save("receive", { found, copied });
      await page.waitForTimeout(Number(process.env.MAKER_RGB_FOLLOW_MIN ?? 0) * 60_000);
    }

    if (step === "recover") {
      const report = await sendExtensionMessage<unknown>(page, "MAKER_V2_RECOVER_SWAPS").catch(
        (e: Error) => `error: ${e.message}`,
      );
      await save("recover-report", report);
      await save("recover-swaps", await swapStatuses(page));
      await follow(page, "recover", Number(process.env.MAKER_RGB_FOLLOW_MIN ?? 20));
    }

    if (step === "buy-review" || step === "buy") {
      const input = await swapScreen(page, dashboard);
      const youPay = page.getByText("You Pay", { exact: true }).locator("..").locator("..");
      await youPay.getByRole("button").filter({ hasText: "BTC" }).first().click();
      await page.getByText(/^on-chain$/i).click();
      await page.waitForTimeout(2_000);
      await input
        .locator('input[placeholder="0"]')
        .first()
        .fill(process.env.MAKER_RGB_SATS ?? "80000");
      await page.waitForTimeout(8_000);
      await snap(page, "buy-quote");
      await input.getByRole("button", { name: "Review", exact: true }).last().click();
      await page.waitForTimeout(5_000);
      await snap(page, "buy-review");
      if (step === "buy") {
        await page.waitForTimeout(Number(process.env.MAKER_RGB_WARMUP_S ?? 0) * 1_000);
        const since = Date.now();
        await page
          .getByRole("button", { name: /Confirm/ })
          .last()
          .click();
        await page.waitForTimeout(40_000);
        await snap(page, "buy-confirmed");
        expectAllSettled(await follow(page, "buy", 30, since));
      }
    }

    if (step === "sell-review" || step === "sell") {
      const input = await swapScreen(page, dashboard);
      // Default pair is BTC → USDT: flip it, then take the payout on-chain.
      await page.getByTitle("Flip assets").click();
      await page.waitForTimeout(2_000);
      await snap(page, "sell-flipped");
      const youReceive = page.getByText("You Receive", { exact: true }).locator("..").locator("..");
      await youReceive.getByRole("button").filter({ hasText: "BTC" }).last().click();
      await page.waitForTimeout(1_000);
      await snap(page, "sell-to-picker");
      await page
        .getByText(/^To Asset$/i)
        .locator("../../../..")
        .getByText(/^on-chain$/i)
        .click();
      await page.waitForTimeout(2_000);
      await snap(page, "sell-pair");
      await input
        .locator('input[placeholder="0"]')
        .first()
        .fill(process.env.MAKER_RGB_USDT ?? "25");
      await page.waitForTimeout(8_000);
      await snap(page, "sell-quote");
      await input.getByRole("button", { name: "Review", exact: true }).last().click();
      await page.waitForTimeout(5_000);
      await snap(page, "sell-review");
      if (step === "sell") {
        const since = Date.now();
        await page
          .getByRole("button", { name: /Confirm/ })
          .last()
          .click();
        expectAllSettled(await follow(page, "sell", 30, since));
      }
    }
  } finally {
    await mkdir(outDir, { recursive: true });
    await writeFile(path.join(outDir, `${step}-console.log`), logs.join("\n"));
    await context.close();
  }
});
