import type { BrowserContext } from "@playwright/test";
import { expect, openPopup } from "../fixtures/extension";

export const settingsRgbFixture = {
  proxy: "rpcs://rgb-proxy.example.invalid/1.0/json-rpc",
  contract: {
    assetId: "rgb:local-settings-fixture-000000000001",
    name: "Test credits",
    ticker: "TCR",
    precision: 2,
    schema: "Nia",
    initialSupply: "10000000000000000001",
    timestamp: "1704067200",
  },
  balance: { total: 1250, available: 1205, pending: 45 },
  backupConflict: false,
};

async function seedSettings(context: BrowserContext, rgb?: typeof settingsRgbFixture) {
  const [background] = context.serviceWorkers();
  await background.evaluate(async (wallet) => {
    await chrome.storage.local.set({
      ...(wallet && {
        rgbL1BackupHistory: [
          {
            id: "copy-7",
            at: Date.now() - 2 * 60_000,
            kind: "cloud",
            network: "regtest",
            version: 7,
            hasCopy: true,
            assets: 1,
            transfers: 4,
          },
          {
            id: "file-1",
            at: Date.now() - 12 * 86_400_000,
            kind: "file",
            network: "regtest",
            assets: 1,
            transfers: 2,
          },
        ],
        protocols: {
          rgbL1: {
            network: "regtest",
            indexerUrl: "https://rgb-indexer.example.invalid/api",
            transportEndpoints: [wallet.proxy],
            vssEnabled: true,
          },
        },
      }),
      firstTimeSetup: true,
      password_hash: "playwright-placeholder",
      master_mnemonic_encrypted: "playwright-placeholder",
      popupUiState: JSON.stringify({
        onboardingStep: "welcome",
        lastUnlockedView: "settings",
        dashboardTab: "assets",
        depositPreSelectedAssetId: null,
        withdrawPreSelectedAssetId: null,
        selectedAssetId: null,
        selectedAsset: null,
      }),
    });
  }, rgb);
}

export async function openSettings(
  context: BrowserContext,
  extensionId: string,
  rgb?: typeof settingsRgbFixture,
) {
  await seedSettings(context, rgb);
  const page = await openPopup(context, extensionId, {
    beforeGoto: async (popup) => {
      await popup.addInitScript((wallet) => {
        const original = chrome.runtime.sendMessage.bind(chrome.runtime);
        chrome.runtime.sendMessage = ((message: unknown, ...args: unknown[]) => {
          const request = message as {
            action?: string;
            data?: { protocol?: string; assetId?: string; enabled?: boolean };
          };
          const callback = args.find(
            (arg): arg is (value: unknown) => void => typeof arg === "function",
          );
          const reply = (value: unknown) => {
            queueMicrotask(() => callback?.(value));
            return undefined;
          };
          if (request.action === "GET_WALLET_STATE") {
            return reply({
              walletStatus: "connected",
              protocols: {
                spark: "connected",
                arkade: "unconfigured",
                rgb: "unconfigured",
                rgbL1: wallet ? "connected" : "unconfigured",
                liquid: "unconfigured",
              },
              rgbConfigured: false,
              rgbL1Configured: Boolean(wallet),
              liquidConfigured: false,
              activeProtocol: wallet ? "RGB_L1" : "SPARK",
            });
          }
          if (wallet && request.action === "LIST_RGB_WALLET_ASSETS") {
            return reply(
              request.data?.protocol === "RGB_L1"
                ? [
                    {
                      id: wallet.contract.assetId,
                      name: wallet.contract.name,
                      ticker: wallet.contract.ticker,
                      precision: wallet.contract.precision,
                      balance: wallet.balance,
                      protocol: "RGB_L1",
                    },
                  ]
                : [],
            );
          }
          if (wallet && request.action === "GET_RGB_CONTRACT_METADATA") {
            return reply(
              request.data?.protocol === "RGB_L1" &&
                request.data.assetId === wallet.contract.assetId
                ? wallet.contract
                : null,
            );
          }
          if (wallet && request.action === "LIST_RGB_UNSPENTS") return reply({ unspents: [] });
          if (wallet && request.action === "RGB_L1_SET_VSS_ENABLED") {
            const enabled = request.data?.enabled === true;
            void chrome.storage.local.get("protocols").then(async ({ protocols }) => {
              await chrome.storage.local.set({
                protocols: { ...protocols, rgbL1: { ...protocols.rgbL1, vssEnabled: enabled } },
              });
              reply({ enabled });
            });
            return undefined;
          }
          if (wallet && request.action === "VSS_BACKUP_INFO")
            return reply({
              backupExists: true,
              serverVersion: 7,
              backupRequired: false,
              conflict: wallet.backupConflict === true,
              local: { assets: 1, transfers: 4 },
            });
          if (request.action === "GET_ONCHAIN_BALANCE")
            return reply({ confirmed: 250000, unconfirmed: 0, total: 250000 });
          if (request.action === "LIST_ALL_ASSETS" || request.action === "LIST_ASSETS")
            return reply([]);
          if (request.action === "GET_NODE_INFO") return reply({});
          if (request.action === "GET_BTC_PRICE_MULTI") return reply({ USD: 65000 });
          return Reflect.apply(original, chrome.runtime, [message, ...args]);
        }) as typeof chrome.runtime.sendMessage;
      }, rgb);
    },
  });
  await page.setViewportSize({ width: 400, height: 800 });
  await expect(page.getByRole("banner").getByText("Settings", { exact: true })).toBeVisible({
    timeout: 15000,
  });
  return page;
}
