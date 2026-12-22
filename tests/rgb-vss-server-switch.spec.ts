import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import path from "node:path";
import { createPrivateProfileDir, openPopup, removePrivateProfileDir } from "./fixtures/extension";
import { startLocalVss } from "./helpers/local-vss";
import { rgbWalletCall as call } from "./helpers/live-rgb-vss";
import { OnboardingPage } from "./helpers/page-objects/onboarding";
import { DashboardPage } from "./helpers/page-objects/dashboard";
import { LockScreenPage } from "./helpers/page-objects/lock-screen";
import type { VssBackupInfo } from "../src/lib/runtime/background-api-protocol";
import type { RgbRequestsView } from "../src/lib/transfers/rgb-requests";

const password = "MutinynetVssSwitchQA!2026";
const protocol = "RGB_L1";
const settleMs = 6_000; // Longer than the four-second backup debounce.
const config = {
  protocol,
  network: "mutinynet",
  indexerUrl: "https://esplora.mutinynet.kaleidoswap.com",
  transportEndpoints: ["rpcs://proxy.kaleidoswap.com/0.4/json-rpc"],
};

// RGB settings sections are always open; bring the one under test into view.
async function openSection(page: Page, name: "Backup and recovery") {
  await page.getByRole("heading", { name, exact: true }).scrollIntoViewIfNeeded();
}

async function backupSettings(page: Page) {
  await page.reload();
  const dashboard = new DashboardPage(page);
  await dashboard.returnToDashboard(5, 30_000, password);
  await new OnboardingPage(page).dismissBetaNotice();
  await dashboard.openAccountSettings("rgb");
  await openSection(page, "Backup and recovery");
  await expect(page.getByRole("switch", { name: "Automatic cloud backup" })).toBeVisible();
}

function readConfig(page: Page) {
  return page.evaluate(async () => {
    const { protocols } = await chrome.storage.local.get("protocols");
    const rgb = protocols?.rgbL1;
    return { enabled: rgb?.vssEnabled, server: rgb?.vssServerUrl || null, network: rgb?.network };
  });
}

async function toggle(page: Page, enabled: boolean) {
  await openSection(page, "Backup and recovery");
  const control = page.getByRole("switch", { name: "Automatic cloud backup" });
  await expect(control).toHaveAttribute("aria-checked", String(!enabled));
  await control.click();
  await expect.poll(async () => (await readConfig(page)).enabled).toBe(enabled);
  await expect(control).toBeEnabled();
}

function receive(page: Page) {
  return call<{ invoice: string }>(page, "CREATE_RGB_INVOICE_INTERNAL", {
    witness: true,
    durationSeconds: 3600,
    minConfirmations: 1,
  });
}

async function openWallet(
  fixture: Awaited<ReturnType<typeof startLocalVss>>,
  profile: string,
  mnemonic: string | undefined,
  headed = false,
) {
  const dist = path.resolve(process.env.RGB_TEST_DIST || "dist");
  const context = await chromium.launchPersistentContext(profile, {
    headless: false,
    locale: "en-US",
    viewport: { width: 420, height: 900 },
    args: [
      ...(headed ? [] : ["--headless=new"]),
      `--disable-extensions-except=${dist}`,
      `--load-extension=${dist}`,
      ...fixture.args,
    ],
  });
  try {
    await fixture.verifyRouting(context);
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    const page = await openPopup(context, new URL(worker.url()).host);
    if (mnemonic) {
      await new OnboardingPage(page).completeImportOnboarding(mnemonic, password);
      await call(page, "CONNECT_PROTOCOL", { protocol, config });
    } else {
      await new LockScreenPage(page).unlock(password);
    }
    return { context, page, profile };
  } catch (error) {
    await context.close();
    throw error;
  }
}

test.use({ trace: "off", screenshot: "off", video: "off" });
test("automatic RGB backup respects disabling, restart and a new VSS server", async () => {
  test.skip(process.env.RGB_VSS_SWITCH_QA !== "1", "requires two isolated loopback VSS servers");
  test.setTimeout(360_000);
  const fixture = await startLocalVss();
  const profiles: string[] = [];
  const contexts: BrowserContext[] = [];
  const mnemonic = generateMnemonic(wordlist);
  const open = async (profile?: string, phrase = mnemonic) => {
    const fresh = profile === undefined;
    if (!profile) {
      profile = await createPrivateProfileDir();
      profiles.push(profile);
    }
    const wallet = await openWallet(fixture, profile, fresh ? phrase : undefined);
    contexts.push(wallet.context);
    return wallet;
  };
  const puts = (target: "default" | "custom") =>
    fixture.events.filter(
      (row) => row.target === target && row.operation === "putObjects" && row.status === 200,
    ).length;
  const info = (page: Page) => call<VssBackupInfo>(page, "VSS_BACKUP_INFO");
  const selectCustomServer = async (page: Page) => {
    await openSection(page, "Backup and recovery");
    await page.getByRole("button", { name: /VSS backup server/ }).click();
    await page
      .getByRole("textbox", { name: "VSS backup server", exact: true })
      .fill(fixture.customUrl);
    await page.getByRole("button", { name: "Save server" }).click();
    await expect.poll(async () => (await readConfig(page)).server).toBe(fixture.customUrl);
    const granted = await page.evaluate(
      (url) => chrome.permissions.contains({ origins: [new URL(url).origin + "/*"] }),
      fixture.customUrl,
    );
    expect(granted).toBe(true);
  };
  const restoredRequests = async (page: Page) => {
    await call(page, "VSS_RESTORE_BACKUP");
    return (await call<RgbRequestsView>(page, "RGB_LIST_RECEIVE_REQUESTS")).requests.map(
      (r) => r.invoice,
    );
  };

  try {
    let wallet = await open();
    await backupSettings(wallet.page);
    const visit = (label: string) => {
      console.log(
        JSON.stringify({ phase: label, defaultPuts: puts("default"), customPuts: puts("custom") }),
      );
    };
    // Seed a recognizable original snapshot, then measure all later writes independently.
    const original = await receive(wallet.page);
    await wallet.page.getByRole("button", { name: "Run now" }).click();
    await expect.poll(() => puts("default"), { timeout: 30_000 }).toBeGreaterThan(0);
    await wallet.page.waitForTimeout(settleMs);
    const oldVersion = (await info(wallet.page)).serverVersion;
    expect(oldVersion).toBeGreaterThan(0);
    const oldPuts = puts("default");
    visit("original-snapshot");

    const queued = await receive(wallet.page);
    const disconnectedMark = fixture.events.length;
    await toggle(wallet.page, false);
    await expect(wallet.page.getByRole("button", { name: "Run now" })).toBeDisabled();
    await expect(wallet.page.getByRole("button", { name: "Restore from cloud" })).toBeDisabled();
    await expect(wallet.page.getByTestId("rgb-backup-status")).toContainText("Off");
    const offline = await receive(wallet.page);
    await wallet.page.waitForTimeout(settleMs);
    expect(fixture.events.slice(disconnectedMark)).toHaveLength(0);
    expect(puts("default")).toBe(oldPuts);
    await wallet.context.close();
    wallet = await open(wallet.profile);
    await backupSettings(wallet.page);
    expect((await readConfig(wallet.page)).enabled).toBe(false);
    expect(fixture.events.slice(disconnectedMark)).toHaveLength(0);
    await receive(wallet.page);
    await wallet.page.waitForTimeout(settleMs);
    expect(fixture.events.slice(disconnectedMark)).toHaveLength(0);
    visit("disabled-after-restart");

    await selectCustomServer(wallet.page);
    await wallet.page.waitForTimeout(settleMs);
    expect(fixture.events.slice(disconnectedMark)).toHaveLength(0);
    await toggle(wallet.page, true);
    await expect.poll(() => puts("custom"), { timeout: 20_000 }).toBeGreaterThan(0);
    expect((await info(wallet.page)).serverVersion).toBe(1);
    expect(puts("default")).toBe(oldPuts);
    visit("custom-seeded-automatically");

    await openSection(wallet.page, "Backup and recovery");
    await wallet.page.getByRole("button", { name: "Reset to default" }).click();
    await expect.poll(async () => (await readConfig(wallet.page)).server).toBeNull();
    await wallet.page.waitForTimeout(settleMs);
    expect((await info(wallet.page)).serverVersion).toBe(oldVersion);
    expect(puts("default")).toBe(oldPuts);
    await wallet.context.close();

    const cleanDefault = await open();
    const oldInvoices = await restoredRequests(cleanDefault.page);
    expect(oldInvoices.includes(original.invoice)).toBe(true);
    expect(oldInvoices.includes(queued.invoice)).toBe(false);
    expect(oldInvoices.includes(offline.invoice)).toBe(false);
    await cleanDefault.context.close();
    const cleanCustom = await open();
    await backupSettings(cleanCustom.page);
    await selectCustomServer(cleanCustom.page);
    const newInvoices = await restoredRequests(cleanCustom.page);
    expect([original, queued, offline].every((r) => newInvoices.includes(r.invoice))).toBe(true);
    await cleanCustom.context.close();
    visit("restored-independent-copies");

    // A second wallet has no backup on the custom server. Changing the endpoint
    // while enabled should seed that store even without another RGB mutation.
    const fresh = await open(undefined, generateMnemonic(wordlist));
    await backupSettings(fresh.page);
    await receive(fresh.page);
    await fresh.page.waitForTimeout(settleMs);
    const previousDefaultWrites = puts("default");
    const previousCustomWrites = puts("custom");
    await selectCustomServer(fresh.page);
    await expect
      .poll(() => puts("custom"), { timeout: 20_000 })
      .toBeGreaterThan(previousCustomWrites);
    expect((await info(fresh.page)).serverVersion).toBe(1);
    expect(puts("default")).toBe(previousDefaultWrites);
    visit("enabled-switch-seeded-an-empty-server");
    console.log(
      JSON.stringify({
        originalRevision: oldVersion,
        customRevision: 1,
        queuedWriteCancelled: true,
      }),
    );
  } finally {
    for (const context of contexts) await context.close();
    for (const profile of profiles) await removePrivateProfileDir(profile);
    await fixture.close();
  }
});

// Chrome owns this prompt outside the page. Run headed, one worker, and choose
// the decision printed by the test in Chrome's own permission dialog.
for (const decision of ["deny", "allow"] as const) {
  test(`first native Chrome permission for a custom VSS host: ${decision}`, async () => {
    test.skip(
      process.env.RGB_VSS_NATIVE_PERMISSION_QA !== "1",
      "requires a visible native Chrome dialog and two isolated VSS servers",
    );
    test.setTimeout(9 * 60_000);
    const fixture = await startLocalVss({ separateHost: true });
    const profile = await createPrivateProfileDir();
    let wallet: Awaited<ReturnType<typeof openWallet>> | undefined;
    const customOrigin = new URL(fixture.customUrl).origin;
    const originPattern = `${customOrigin}/*`;
    const permission = (page: Page) =>
      page.evaluate(
        (pattern) => chrome.permissions.contains({ origins: [pattern] }),
        originPattern,
      );
    const writes = (target: "default" | "custom") =>
      fixture.events.filter(
        (e) => e.target === target && e.operation === "putObjects" && e.status === 200,
      ).length;
    const allOrigins = (page: Page) =>
      page.evaluate(async () => (await chrome.permissions.getAll()).origins ?? []);
    try {
      wallet = await openWallet(fixture, profile, generateMnemonic(wordlist), true);
      const { page, context } = wallet;
      await backupSettings(page);
      expect(await permission(page)).toBe(false);
      expect((await readConfig(page)).server).toBeNull();
      const initialOrigins = await allOrigins(page);
      await openSection(page, "Backup and recovery");
      await page.getByRole("button", { name: /VSS backup server/ }).click();
      await page
        .getByRole("textbox", { name: "VSS backup server", exact: true })
        .fill(fixture.customUrl);
      const defaultServer = await page.getByTestId("rgb-backup-server").innerText();
      await page.bringToFront();
      const title = `VSS QA ${decision.toUpperCase()} ${path.basename(profile)}`;
      await page.evaluate((text) => {
        document.title = text;
      }, title);
      expect(fixture.events.filter((e) => e.target === "custom")).toHaveLength(0);
      console.log(
        `In the "${title}" tab click Save server, then ${decision} access to ${customOrigin} in Chrome.`,
      );
      const allowed = decision === "allow";
      const expectedServer = allowed ? fixture.customUrl : null;
      const feedback = page.getByText(/^(VSS server updated|Couldn't update server)$/);
      await expect(feedback).toBeVisible({ timeout: 420_000 });
      await expect(feedback).toHaveText(allowed ? "VSS server updated" : "Couldn't update server");
      expect(await permission(page)).toBe(allowed);
      expect(
        await page.evaluate(() => chrome.permissions.contains({ origins: ["https://*/*"] })),
      ).toBe(false);
      expect((await readConfig(page)).server).toBe(expectedServer);
      expect((await allOrigins(page)).filter((origin) => !initialOrigins.includes(origin))).toEqual(
        allowed ? [originPattern] : [],
      );
      await expect(page.getByTestId("rgb-backup-server")).toHaveText(
        expectedServer ?? defaultServer,
      );
      if (allowed) {
        await expect.poll(() => writes("custom"), { timeout: 30_000 }).toBe(1);
      } else {
        const before = writes("default");
        await openSection(page, "Backup and recovery");
        await page.getByRole("button", { name: "Run now" }).click();
        await expect.poll(() => writes("default"), { timeout: 30_000 }).toBeGreaterThan(before);
      }
      await context.close();
      wallet = await openWallet(fixture, profile, undefined, true);
      await backupSettings(wallet.page);
      expect(await permission(wallet.page)).toBe(allowed);
      expect((await readConfig(wallet.page)).server).toBe(expectedServer);
      await openSection(wallet.page, "Backup and recovery");
      await expect(wallet.page.getByTestId("rgb-backup-server")).toHaveText(
        expectedServer ?? defaultServer,
      );
      const info = await call<VssBackupInfo>(wallet.page, "VSS_BACKUP_INFO");
      expect(info.serverVersion).toBeGreaterThan(0);
      if (!allowed) expect(fixture.events.filter((e) => e.target === "custom")).toHaveLength(0);
      console.log(
        JSON.stringify({
          phase: "native-permission-verified",
          decision,
          host: customOrigin,
          grantedAfterRestart: allowed,
          customOperations: fixture.events.filter((e) => e.target === "custom").length,
          customWrites: writes("custom"),
          defaultWrites: writes("default"),
          remoteRevision: info.serverVersion,
        }),
      );
    } finally {
      await wallet?.context.close();
      await removePrivateProfileDir(profile);
      await fixture.close();
    }
  });
}
