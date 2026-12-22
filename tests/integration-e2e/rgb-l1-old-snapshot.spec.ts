/**
 * RGB-L1 (signet) data from other builds, opened by the real extension: a
 * snapshot with an RGB send saved by rgb-lib-wasm 1.0.0-ks.9 or older opens in
 * place, and one no build can read is kept while the account pauses. Needs the
 * signet indexer, no funds and no backup server.
 */
import type { Page } from "@playwright/test";
import { test, expect, openPopup } from "../fixtures/extension";
import { OnboardingPage } from "../helpers/page-objects/onboarding";
import { DashboardPage } from "../helpers/page-objects/dashboard";
import { rgbWalletCall } from "../helpers/live-rgb-vss";
import { generateFreshMnemonic } from "./helpers/faucet";
import { isIntegrationEnabled, TEST_PASSWORD } from "./helpers/_helpers";

const CURRENT = "rgb-l1-b5-signet/";
const UNREADABLE = "rgb-l1-unreadable-signet/";
const NOTICE = "Earlier RGB data found";

async function waitForRgb(page: Page) {
  await expect(async () => {
    const state = await rgbWalletCall<{ protocols: { rgbL1: string } }>(page, "GET_WALLET_STATE");
    expect(state.protocols.rgbL1).toBe("connected");
  }).toPass({ timeout: 120_000, intervals: [1_000, 2_000] });
}

async function snapshots(page: Page): Promise<Record<string, string>> {
  return page.evaluate(async () => {
    const read = <T>(req: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    const db = await read(indexedDB.open("rgb_lib_wallet"));
    const store = db.transaction("snapshots").objectStore("snapshots");
    const [keys, values] = await Promise.all([read(store.getAllKeys()), read(store.getAll())]);
    db.close();
    return Object.fromEntries(keys.map((k, i) => [String(k), String(values[i])]));
  });
}

/** Stops the worker, replaces the snapshot, then starts a new session as an update does. */
async function reopenWith(page: Page, key: string, value: string) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("ServiceWorker.enable");
  await cdp.send("ServiceWorker.stopAllWorkers");
  await cdp.detach();
  await page.evaluate(
    async ({ key, value }) => {
      await chrome.storage.session.clear();
      await new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("rgb_lib_wallet");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("snapshots", "readwrite");
          tx.objectStore("snapshots").put(value, key);
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      });
    },
    { key, value },
  );
  await page.reload();
  await new DashboardPage(page).returnToDashboard(6, 45_000, TEST_PASSWORD);
  await waitForRgb(page);
}

/** The snapshot as 1.0.0-ks.9 shaped a saved send, which the current shape no longer has. */
function withOldSavedSend(snapshot: string): string {
  const json = JSON.parse(snapshot);
  json.transfer_artifacts["aa".repeat(32)] = {
    batch_info: {
      btc_change: null,
      extra_allocations: {},
      donation: false,
      min_confirmations: 1,
      expiration_timestamp: null,
      entropy: 0,
      operation_secret_key: null,
      sender_transport_endpoint: null,
      unsigned_psbt: null,
    },
    asset_infos: {},
    consignment_bytes: {},
    signed_tx: null,
    inputs: [],
    expiration: 0,
    fascia: null,
    send_cancelled: false,
  };
  return JSON.stringify(json);
}

test.describe("RGB-L1 (signet) — snapshots from other builds", () => {
  test.skip(!isIntegrationEnabled("RGB_L1_INTEGRATION"), "RGB_L1_INTEGRATION is not set to true");

  test("an old saved send opens, unreadable data is kept", async ({ context, extensionId }) => {
    test.setTimeout(10 * 60_000);
    const page = await openPopup(context, extensionId);
    await new OnboardingPage(page).completeImportOnboarding(
      generateFreshMnemonic(),
      TEST_PASSWORD,
      { testNetworks: true },
    );
    // The snapshots below are signet data; test networks start RGB-L1 on Mutinynet.
    await new DashboardPage(page).waitForDashboard(60_000);
    await new DashboardPage(page).switchRgbNetwork("Signet", TEST_PASSWORD);
    await waitForRgb(page);
    await expect
      .poll(async () => Object.keys(await snapshots(page)).some((k) => k.startsWith(CURRENT)), {
        timeout: 60_000,
      })
      .toBe(true);
    const before = await snapshots(page);
    const key = Object.keys(before).find((k) => k.startsWith(CURRENT))!;

    await test.step("a saved send from an older build", async () => {
      await reopenWith(page, key, withOldSavedSend(before[key]));
      expect(Object.keys(await snapshots(page)).filter((k) => k.startsWith(UNREADABLE))).toEqual(
        [],
      );
      await expect(page.getByText(NOTICE)).toHaveCount(0);
    });

    await test.step("data no build can read", async () => {
      const unreadable = JSON.stringify({ manifest: { version: 1 }, assets: "kept" });
      await reopenWith(page, key, unreadable);
      const kept = Object.entries(await snapshots(page)).filter(([k]) => k.startsWith(UNREADABLE));
      expect(kept.map(([, value]) => value)).toEqual([unreadable]);
      await expect(page.getByText(NOTICE)).toBeVisible({ timeout: 30_000 });
      await expect(
        rgbWalletCall(page, "CREATE_RGB_INVOICE_INTERNAL", {
          witness: false,
          durationSeconds: 3600,
          minConfirmations: 1,
        }),
      ).rejects.toThrow(/earlier version of this wallet/);
    });
  });
});
