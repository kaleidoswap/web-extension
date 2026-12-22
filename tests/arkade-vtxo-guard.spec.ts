import type { BrowserContext, Page } from "@playwright/test";
import { expect, openPopup, test } from "./fixtures/extension";

/**
 * Arkade VTXO management shows what the background recorded about renewal and
 * delegation: failures, how many VTXOs the delegator holds, and that nothing
 * renews a locked wallet without delegation.
 *
 * Background replies are faked at `chrome.runtime.sendMessage`; the guard state
 * is seeded in storage, where the background writes it.
 */

const HOUR = 3_600_000;

async function openVtxoSettings(
  context: BrowserContext,
  extensionId: string,
  seed: { delegationEnabled: boolean; guard: Record<string, unknown> },
): Promise<Page> {
  const [background] = context.serviceWorkers();
  await background.evaluate(async (seed) => {
    await chrome.storage.local.set({
      firstTimeSetup: true,
      password_hash: "playwright-placeholder",
      master_mnemonic_encrypted: "playwright-placeholder",
      arkadeDelegationEnabled: seed.delegationEnabled,
      arkadeDelegatorUrl: "https://delegator.example.com",
      arkadeVtxoGuard: seed.guard,
      popupUiState: JSON.stringify({
        onboardingStep: "welcome",
        lastUnlockedView: "settings-arkade",
        dashboardTab: "assets",
        depositPreSelectedAssetId: null,
        withdrawPreSelectedAssetId: null,
        selectedAssetId: null,
        selectedAsset: null,
      }),
    });
  }, seed);

  const page = await openPopup(context, extensionId, {
    beforeGoto: async (popup) => {
      await popup.addInitScript(() => {
        const original = chrome.runtime.sendMessage.bind(chrome.runtime);
        chrome.runtime.sendMessage = ((message: unknown, ...args: unknown[]) => {
          const request = message as { action?: string };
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
                spark: "unconfigured",
                arkade: "connected",
                rgb: "unconfigured",
                rgbL1: "unconfigured",
                liquid: "unconfigured",
              },
              rgbConfigured: false,
              rgbL1Configured: false,
              liquidConfigured: false,
              activeProtocol: "ARKADE",
            });
          }
          if (request.action === "ARK_GET_DELEGATE_INFO") return reply({ configured: false });
          if (request.action === "ARK_GET_VTXOS") return reply([]);
          if (request.action === "ARK_GET_INFO")
            return reply({ sessionDuration: "604800000", scheduledSession: null });
          if (request.action === "GET_BTC_PRICE_MULTI") return reply({ USD: 65000 });
          if (request.action === "LIST_ALL_ASSETS" || request.action === "LIST_ASSETS")
            return reply([]);
          return Reflect.apply(original, chrome.runtime, [message, ...args]);
        }) as typeof chrome.runtime.sendMessage;
      });
    },
  });
  await page.setViewportSize({ width: 400, height: 800 });
  await expect(page.getByText("VTXO management")).toBeVisible({ timeout: 15000 });
  return page;
}

function guard(overrides: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    network: "mainnet",
    updatedAt: now,
    vtxos: [
      { outpoint: "aa:0", value: 10000, expiresAt: now + 100 * HOUR },
      { outpoint: "bb:1", value: 5000, expiresAt: now + 200 * HOUR },
    ],
    delegated: [],
    skipped: {},
    warned: [],
    ...overrides,
  };
}

test.describe("Arkade VTXO protection", () => {
  test("without delegation it says a locked wallet is not renewed, and shows a renewal failure", async ({
    context,
    extensionId,
  }) => {
    const page = await openVtxoSettings(context, extensionId, {
      delegationEnabled: false,
      guard: guard({ renewalFailure: { at: Date.now(), message: "server busy" } }),
    });

    await expect(
      page.getByText("Without delegation nothing renews your VTXOs while the wallet is locked", {
        exact: false,
      }),
    ).toBeVisible();
    await expect(page.getByText("Last renewal failed", { exact: false })).toContainText(
      "server busy",
    );
    await expect(page.getByText("VTXOs delegated", { exact: false })).toHaveCount(0);
  });

  test("with delegation it counts the delegated VTXOs and shows a delegation failure", async ({
    context,
    extensionId,
  }) => {
    const page = await openVtxoSettings(context, extensionId, {
      delegationEnabled: true,
      guard: guard({
        delegated: ["aa:0"],
        delegationFailure: { at: Date.now(), message: "delegator unreachable" },
      }),
    });

    await expect(page.getByText("1 of 2 VTXOs delegated")).toBeVisible();
    await expect(page.getByText("Last delegation failed", { exact: false })).toContainText(
      "delegator unreachable",
    );
    await expect(page.getByText("Without delegation nothing renews", { exact: false })).toHaveCount(
      0,
    );
  });
});
