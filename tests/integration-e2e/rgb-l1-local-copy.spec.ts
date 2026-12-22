/**
 * RGB-L1 (signet) backups in the real extension: a state change is copied in the
 * browser even though the backup server is unreachable, restoring the copy brings
 * back that state, and a conflict with the server can be settled either way.
 * Needs the signet indexer, no funds and no backup server.
 */
import path from "node:path";
import { chromium, type Page } from "@playwright/test";
import {
  createPrivateProfileDir,
  expect,
  openPopup,
  removePrivateProfileDir,
  test,
} from "../fixtures/extension";
import { startLocalVss } from "../helpers/local-vss";
import { startMemoryVss } from "../helpers/memory-vss";
import { OnboardingPage } from "../helpers/page-objects/onboarding";
import { rgbWalletCall } from "../helpers/live-rgb-vss";
import type { VssBackupInfo } from "../../src/lib/runtime/background-api-protocol";
import type { RgbBackupEntry } from "../../src/lib/wallet/rgb-backup-history";
import { generateFreshMnemonic } from "./helpers/faucet";
import { isIntegrationEnabled, TEST_PASSWORD } from "./helpers/_helpers";

const waitForRgb = (page: Page) =>
  expect(async () => {
    const state = await rgbWalletCall<{ protocols: { rgbL1: string } }>(page, "GET_WALLET_STATE");
    expect(state.protocols.rgbL1).toBe("connected");
  }).toPass({ timeout: 120_000 });

const history = (page: Page) =>
  page.evaluate(
    async () =>
      ((await chrome.storage.local.get("rgbL1BackupHistory")).rgbL1BackupHistory ??
        []) as RgbBackupEntry[],
  );

const receive = (page: Page) =>
  rgbWalletCall(page, "CREATE_RGB_INVOICE_INTERNAL", {
    witness: true,
    durationSeconds: 3600,
    minConfirmations: 1,
  });

/** Transfers in the state rgb-lib saved, which is what it loads next. */
const transfers = (page: Page) =>
  page.evaluate(async () => {
    const read = <T>(req: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    const db = await read(indexedDB.open("rgb_lib_wallet"));
    const [saved] = await read(db.transaction("snapshots").objectStore("snapshots").getAll());
    db.close();
    return (JSON.parse(saved).db.transfers as unknown[]).length;
  });

test.describe("RGB-L1 (signet) — local copies", () => {
  test.skip(!isIntegrationEnabled("RGB_L1_INTEGRATION"), "RGB_L1_INTEGRATION is not set to true");

  test("copies each change and restores an earlier one", async ({ context, extensionId }) => {
    test.setTimeout(8 * 60_000);
    const page = await openPopup(context, extensionId);
    await new OnboardingPage(page).completeImportOnboarding(
      generateFreshMnemonic(),
      TEST_PASSWORD,
      { testNetworks: true },
    );
    await waitForRgb(page);

    await receive(page);
    await expect.poll(() => history(page), { timeout: 60_000 }).toHaveLength(1);
    const [first] = await history(page);
    expect(first).toMatchObject({ kind: "local", hasCopy: true, transfers: 1 });

    await receive(page);
    await expect.poll(() => history(page), { timeout: 60_000 }).toHaveLength(2);
    expect(await transfers(page)).toBe(2);

    await rgbWalletCall(page, "RGB_L1_RESTORE_COPY", { id: first.id });
    expect(await transfers(page)).toBe(1);
    expect((await history(page)).map((entry) => entry.kind)).toContain("beforeRestore");

    // The restored wallet saves on top of the copy, not behind the old state.
    await receive(page);
    await expect
      .poll(async () => (await history(page))[0], { timeout: 60_000 })
      .toMatchObject({ kind: "local", transfers: 2 });
    expect(await transfers(page)).toBe(2);

    const before = (await history(page)).find((entry) => entry.kind === "beforeRestore")!;
    await rgbWalletCall(page, "RGB_L1_RESTORE_COPY", { id: before.id });
    expect(await transfers(page)).toBe(2);
  });

  test("settles a cloud copy saved by another device, either way", async () => {
    test.setTimeout(8 * 60_000);
    const memory = [await startMemoryVss(), await startMemoryVss()];
    [process.env.VSS_QA_PRIMARY_URL, process.env.VSS_QA_SECONDARY_URL] = memory.map((m) => m.url);
    const vss = await startLocalVss();
    const profile = await createPrivateProfileDir();
    const dist = path.resolve("dist");
    const context = await chromium.launchPersistentContext(profile, {
      headless: false,
      args: [
        "--headless=new",
        `--disable-extensions-except=${dist}`,
        `--load-extension=${dist}`,
        ...vss.args,
      ],
    });
    try {
      await vss.verifyRouting(context);
      const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
      const page = await openPopup(context, new URL(worker.url()).host);
      await new OnboardingPage(page).completeImportOnboarding(
        generateFreshMnemonic(),
        TEST_PASSWORD,
        { testNetworks: true },
      );
      await waitForRgb(page);
      const info = () => rgbWalletCall<VssBackupInfo>(page, "VSS_BACKUP_INFO");

      await receive(page);
      await expect
        .poll(async () => (await history(page))[0], { timeout: 60_000 })
        .toMatchObject({ kind: "cloud", hasCopy: true, transfers: 1 });
      const { serverVersion, conflict } = await info();
      expect(conflict).toBe(false);

      memory[0].saveFromAnotherDevice();
      expect(await info()).toMatchObject({ conflict: true, serverVersion: serverVersion! + 1 });
      await expect(rgbWalletCall(page, "VSS_BACKUP")).rejects.toThrow(/not saved by this wallet/);

      // Not over a copy newer than the one the user was shown.
      await expect(
        rgbWalletCall(page, "RGB_L1_REPLACE_CLOUD_BACKUP", { serverVersion }),
      ).rejects.toThrow(/not saved by this wallet/);
      const kept = await rgbWalletCall(page, "RGB_L1_REPLACE_CLOUD_BACKUP", {
        serverVersion: serverVersion! + 1,
      });
      expect(kept).toEqual({ serverVersion: serverVersion! + 2 });
      expect(await info()).toMatchObject({ conflict: false, backupRequired: false });

      // Uploads go on by themselves afterwards.
      await receive(page);
      await expect
        .poll(async () => (await history(page))[0], { timeout: 60_000 })
        .toMatchObject({ kind: "cloud", version: serverVersion! + 3, transfers: 2 });

      memory[0].saveFromAnotherDevice();
      expect((await info()).conflict).toBe(true);
      await rgbWalletCall(page, "VSS_RESTORE_BACKUP");
      expect((await info()).conflict).toBe(false);

      // A restored copy can be older than the cloud: uploads wait for a choice.
      await rgbWalletCall(page, "RGB_BACKUP", { password: "export-password" });
      expect((await history(page))[0].kind).toBe("file");
      await rgbWalletCall(page, "RGB_L1_RESTORE_COPY", {
        id: (await history(page)).find((entry) => entry.hasCopy)!.id,
      });
      expect((await info()).conflict).toBe(true);
    } finally {
      await context.close();
      await vss.close();
      await Promise.all(memory.map((server) => server.close()));
      await removePrivateProfileDir(profile);
    }
  });
});
