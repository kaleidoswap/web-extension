import { expect, type Page } from "@playwright/test";
import type { VssBackupInfo } from "../../src/lib/runtime/background-api-protocol";
import type { WalletStatePayload } from "../../src/lib/wallet/state";

const protocol = "RGB_L1";
const liveServer = "https://vss.kaleidoswap.com/vss";

export async function rgbWalletCall<T>(
  page: Page,
  action: string,
  data: Record<string, unknown> = {},
): Promise<T> {
  return page.evaluate(
    ({ action, data }) =>
      new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${action} timed out`)), 120_000);
        chrome.runtime.sendMessage({ action, data }, (reply) => {
          clearTimeout(timer);
          const error = chrome.runtime.lastError?.message ?? reply?.error;
          if (error) reject(new Error(`${action}: ${String(error)}`));
          else resolve(reply);
        });
      }),
    { action, data },
  );
}

async function enableMutinynetVss(page: Page) {
  expect(process.env.E2E_ALLOW_BACKUP_SERVER).toBe("1");
  const state = await rgbWalletCall<WalletStatePayload>(page, "GET_WALLET_STATE");
  expect(state.protocols.rgbL1).toBe("connected");
  const config = await page.evaluate(async () => {
    const { protocols } = await chrome.storage.local.get("protocols");
    return { network: protocols?.rgbL1?.network, server: protocols?.rgbL1?.vssServerUrl };
  });
  expect(config.network).toBe("mutinynet");
  expect(config.server || liveServer).toBe(liveServer);
  await rgbWalletCall(page, "RGB_L1_SET_VSS_ENABLED", { enabled: true });
  const storeId = await page.evaluate(async () => {
    const { protocols } = await chrome.storage.local.get("protocols");
    return protocols?.rgbL1?.vssStoreId as string | undefined;
  });
  if (!storeId) throw new Error("Mutinynet VSS store was not configured");
  return { extensionId: new URL(page.url()).host, storeId };
}

export async function uploadMutinynetVssState(page: Page) {
  const wallet = await enableMutinynetVss(page);
  const uploaded = await rgbWalletCall<{ serverVersion: number | null }>(page, "VSS_BACKUP");
  if (uploaded.serverVersion === null || !Number.isSafeInteger(uploaded.serverVersion))
    throw new Error("VSS upload returned no server version");
  const info = await rgbWalletCall<VssBackupInfo>(page, "VSS_BACKUP_INFO");
  expect(info.backupExists).toBe(true);
  expect(info.serverVersion).toBe(uploaded.serverVersion);
  return { ...wallet, serverVersion: uploaded.serverVersion };
}

export async function restoreMutinynetVssState(
  page: Page,
  snapshot: Awaited<ReturnType<typeof uploadMutinynetVssState>>,
) {
  const wallet = await enableMutinynetVss(page);
  expect(wallet.extensionId).toBe(snapshot.extensionId);
  if (wallet.storeId !== snapshot.storeId) throw new Error("Restore targeted a different wallet");
  const info = await rgbWalletCall<VssBackupInfo>(page, "VSS_BACKUP_INFO");
  expect(info.backupExists).toBe(true);
  expect(info.serverVersion).toBe(snapshot.serverVersion);
  const result = await rgbWalletCall<{ serverVersion: number | null; rgbAssetCount: number }>(
    page,
    "VSS_RESTORE_BACKUP",
  );
  expect(result.serverVersion).toBe(snapshot.serverVersion);
  return result;
}

async function checkAsset(page: Page, assetId: string, present: boolean) {
  const assets = await rgbWalletCall<Array<{ id: string }>>(page, "LIST_ASSETS", { protocol });
  expect(assets.some((asset) => asset.id === assetId)).toBe(present);
}

async function spendableBalance(page: Page, assetId: string) {
  const balance = await rgbWalletCall<{ spendable: number }>(page, "GET_ASSET_BALANCE", {
    protocol,
    assetId,
  });
  return Number(balance.spendable);
}

export async function uploadMutinynetRgbBackup(page: Page, assetId: string) {
  await checkAsset(page, assetId, true);
  const spendable = await spendableBalance(page, assetId);
  expect(spendable).toBeGreaterThan(0);
  const uploaded = await uploadMutinynetVssState(page);
  return { ...uploaded, assetId, spendable };
}

export async function restoreMutinynetRgbBackup(
  page: Page,
  snapshot: Awaited<ReturnType<typeof uploadMutinynetRgbBackup>>,
) {
  await checkAsset(page, snapshot.assetId, false);
  const restored = await restoreMutinynetVssState(page, snapshot);
  expect(restored.rgbAssetCount).toBeGreaterThan(0);
  await checkAsset(page, snapshot.assetId, true);
  const spendable = await spendableBalance(page, snapshot.assetId);
  expect(spendable).toBe(snapshot.spendable);
  return { ...restored, spendable };
}
