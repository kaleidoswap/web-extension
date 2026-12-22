/**
 * Live RGB-L1 (mutinynet) restore: a wallet that holds an RGB asset is wiped
 * and imported again from its recovery phrase, and gets the asset back from
 * the encrypted cloud backup. See tests/integration-e2e/README.md.
 *
 * Flow: Alice imports a fresh phrase → receives NIA units from the faucet on a
 * blinded invoice → the background uploads the RGB backup → extension storage
 * and every IndexedDB database are deleted and the extension reloads (a
 * reinstall, minus the extension id) → Alice imports the same phrase, accepts
 * the restore offer → the asset shows the same units, and every optional
 * account is on.
 */

import type { Page } from "@playwright/test";
import { test, expect, openPopup } from "../fixtures/extension";
import { OnboardingPage } from "../helpers/page-objects/onboarding";
import { DashboardPage } from "../helpers/page-objects/dashboard";
import { DepositPage } from "../helpers/page-objects/deposit";
import {
  connectRgbL1,
  generateFreshMnemonic,
  fundAddress,
  waitForBalance,
  safeDisconnect,
  returnLeftoverBtc,
  ensureRgbAsset,
  sendRgbAssetToInvoice,
  waitForRgbWalletSettled,
} from "./helpers/faucet";
import { isIntegrationEnabled, resolveFaucetMnemonic, TEST_PASSWORD } from "./helpers/_helpers";

const integrationEnabled = isIntegrationEnabled("RGB_L1_INTEGRATION");

const VSS_LAST_BACKUP = "rgbL1VssLastBackup";

async function waitForCloudBackup(page: Page, after: number, timeoutMs = 300_000) {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    const status = await page.evaluate(
      async (key) =>
        (await chrome.storage.local.get(key))[key] as
          { at: number; ok: boolean; pending: boolean } | undefined,
      VSS_LAST_BACKUP,
    );
    last = status;
    if (status?.ok && !status.pending && status.at >= after) return;
    await page.waitForTimeout(5_000);
  }
  const logs = await page.evaluate(async () => {
    const stored = (await chrome.storage.session.get("kaleidoswap:recentLogs"))[
      "kaleidoswap:recentLogs"
    ] as Array<{ ts: number; level: string; message?: string; args?: unknown[] }> | undefined;
    return (stored ?? [])
      .map((e) => `${new Date(e.ts).toISOString()} ${e.level} ${JSON.stringify(e).slice(0, 300)}`)
      .filter((line) => /VSS|RGB-L1|backup/i.test(line))
      .slice(-40);
  });
  console.log(logs.join("\n"));
  throw new Error(`the RGB cloud backup never finished uploading: ${JSON.stringify(last)}`);
}

/**
 * Everything a reinstall loses. The worker drops its wallet connections,
 * storage is cleared, every IndexedDB database is queued for deletion, and
 * the worker is stopped: that closes rgb-lib's open handle, the deletions
 * complete, and the next page starts a fresh worker with nothing in memory.
 */
async function wipeExtension(page: Page) {
  await page.evaluate(async () => {
    await chrome.runtime.sendMessage({ action: "WALLET_RESET", data: {} });
    await chrome.storage.local.clear();
    await chrome.storage.session.clear();
    for (const { name } of await indexedDB.databases()) {
      if (name) indexedDB.deleteDatabase(name);
    }
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("ServiceWorker.enable");
  await cdp.send("ServiceWorker.stopAllWorkers");
  await cdp.detach();
}

async function deleteAllDatabases(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const dbs = await indexedDB.databases();
    await Promise.all(
      dbs.map(
        ({ name }) =>
          new Promise<void>((resolve, reject) => {
            if (!name) return resolve();
            const req = indexedDB.deleteDatabase(name);
            req.onsuccess = () => resolve();
            req.onerror = () => reject(req.error);
            req.onblocked = () => reject(new Error(`${name} is still open`));
          }),
      ),
    );
    return (await indexedDB.databases()).map((d) => d.name ?? "");
  });
}

test.describe("RGB-L1 (mutinynet) — restore from recovery phrase", () => {
  test.skip(
    !integrationEnabled,
    "RGB_L1_INTEGRATION is not set to true — see tests/integration-e2e/README.md",
  );
  // The fixture makes the backup server unresolvable unless this is set; the
  // restore has to go through it.
  test.skip(
    process.env.E2E_ALLOW_BACKUP_SERVER !== "1",
    "E2E_ALLOW_BACKUP_SERVER=1 is required: the restore uses the real VSS server",
  );

  const FUND_AMOUNT_SATS = 20_000;
  const UNITS = 100;

  test("a wiped wallet gets its RGB asset back from the cloud backup", async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(30 * 60_000);

    // The upload runs in the worker; its log is the only trace when it stalls.
    const logVss = (msg: { text(): string }) => {
      if (msg.text().includes("[VSS]")) console.log(`[sw] ${msg.text().slice(0, 300)}`);
    };
    for (const sw of context.serviceWorkers()) sw.on("console", logVss);
    context.on("serviceworker", (sw) => sw.on("console", logVss));

    const faucet = await connectRgbL1(resolveFaucetMnemonic("rgb-l1"), "faucet");
    let aliceReader: Awaited<ReturnType<typeof connectRgbL1>> | undefined;
    const aliceMnemonic = generateFreshMnemonic();

    try {
      await waitForRgbWalletSettled(faucet);
      expect(
        (await faucet.getBtcBalance()).total,
        `RGB_L1 faucet wallet needs a confirmed mutinynet balance: top up ${(await faucet.getReceiveAddress()).address}`,
      ).toBeGreaterThan(FUND_AMOUNT_SATS * 2);
      const { assetId, ticker } = await ensureRgbAsset(faucet, { minUnits: UNITS });

      // --- Alice: import, fund, receive the asset on a blinded invoice ---
      let page = await openPopup(context, extensionId);
      await new OnboardingPage(page).completeImportOnboarding(aliceMnemonic, TEST_PASSWORD);
      let dashboard = new DashboardPage(page);
      await dashboard.waitForDashboard(60_000);

      // Funded at an address the popup's own wallet revealed (it only syncs
      // those), asked of the worker directly: the route under test is the
      // restore, not the deposit screen.
      const btcAddress = await page.evaluate(async () => {
        const res = (await chrome.runtime.sendMessage({
          action: "GET_RECEIVE_ADDRESS",
          data: { protocol: "RGB_L1" },
        })) as { address?: string; error?: string } | undefined;
        if (!res?.address) throw new Error(res?.error ?? "no RGB-L1 address");
        return res.address;
      });
      expect(btcAddress).toMatch(/^tb1/);
      await fundAddress(faucet, btcAddress, FUND_AMOUNT_SATS);
      aliceReader = await connectRgbL1(aliceMnemonic, "alice-reader");

      await waitForBalance(
        async () => {
          await aliceReader!.refreshBalances();
          return (await aliceReader!.getBtcBalance()).confirmed;
        },
        FUND_AMOUNT_SATS,
        { timeoutMs: 480_000 },
      );
      await safeDisconnect(aliceReader);
      aliceReader = undefined;

      // The popup's own wallet must see the confirmed funds before it can
      // create colorable outputs.
      await expect
        .poll(
          () =>
            page.evaluate(async () => {
              const res = (await chrome.runtime.sendMessage({
                action: "GET_ONCHAIN_BALANCE",
                data: { protocol: "RGB_L1" },
              })) as { confirmed?: number } | undefined;
              return res?.confirmed ?? 0;
            }),
          { timeout: 300_000, intervals: [10_000] },
        )
        .toBeGreaterThanOrEqual(FUND_AMOUNT_SATS);
      await dashboard.returnToDashboard(4, 30_000, TEST_PASSWORD);
      await dashboard.clickDeposit();
      const deposit = new DepositPage(page);
      await deposit.waitForDeposit();
      await deposit.selectNewRgbAsset();
      expect(await deposit.enableBlindedReceive()).toBe(true);
      await deposit.createColorableUtxosIfPrompted();
      await deposit.clickGenerateIfVisible();
      const invoice = await deposit.waitForRgbInvoice(240_000);
      expect(invoice, "Alice should have an RGB invoice").toBeTruthy();
      await sendRgbAssetToInvoice(faucet, { assetId, invoice: invoice!, amount: UNITS });

      const before = await dashboard.waitForAssetVisible(ticker, {
        timeoutMs: 600_000,
        password: TEST_PASSWORD,
        settled: true,
      });
      expect(before).toContain(String(UNITS));
      await waitForCloudBackup(page, Date.now() - 60_000);

      // --- Reinstall: nothing local survives ---
      await wipeExtension(page);
      await expect
        .poll(() => deleteAllDatabases(page).catch((e) => [String(e)]), {
          message: "no local wallet data may survive",
          timeout: 60_000,
        })
        .toEqual([]);
      await page.reload();

      // --- Import the same phrase and accept the restore offer ---
      await new OnboardingPage(page).completeImportOnboarding(aliceMnemonic, TEST_PASSWORD, {
        restoreRgbBackup: true,
      });
      dashboard = new DashboardPage(page);
      await dashboard.waitForDashboard(60_000);

      const after = await dashboard.waitForAssetVisible(ticker, {
        timeoutMs: 300_000,
        password: TEST_PASSWORD,
        settled: true,
      });
      expect(after, "the restored wallet shows the same units").toContain(String(UNITS));

      const protocols = await page.evaluate(
        async () =>
          (await chrome.storage.local.get("protocols")).protocols as Record<
            string,
            { enabled?: boolean; connected?: boolean } | undefined
          >,
      );
      expect(protocols.spark?.enabled, "Spark is on after the restore").not.toBe(false);
      expect(protocols.arkade?.enabled, "Arkade is on after the restore").not.toBe(false);
      expect(protocols.liquid?.connected, "Liquid is on after the restore").toBe(true);
    } finally {
      await safeDisconnect(aliceReader);
      await returnLeftoverBtc(aliceMnemonic, "alice", faucet);
      await safeDisconnect(faucet);
    }
  });
});
