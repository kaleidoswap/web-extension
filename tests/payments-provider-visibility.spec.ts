import type { BrowserContext, Page } from "@playwright/test";

import { expect, openPopup, test } from "./fixtures/extension";

type LightningNwcFixtureStatus = {
  configured: boolean;
  connected: boolean;
  network?: string;
  capabilities?: string[];
  errorCode?: string;
};

function completeStatus(status: LightningNwcFixtureStatus) {
  const configured = status.configured;
  return {
    ...status,
    selectedConnected: status.connected,
    selectedNode: configured ? ("nwc" as const) : null,
    selectionIssue: null,
    rlnConfigured: false,
    nwcConfigured: configured,
  };
}

async function seedUnlockedDashboard(context: BrowserContext) {
  const [background] = context.serviceWorkers();
  await background.evaluate(async () => {
    await chrome.storage.local.set({
      firstTimeSetup: true,
      password_hash: "playwright-placeholder",
      master_mnemonic_encrypted: "playwright-placeholder",
      betaAckAt: Date.now(),
      popupUiState: JSON.stringify({
        onboardingStep: "welcome",
        lastUnlockedView: "dashboard",
        dashboardTab: "assets",
        depositPreSelectedAssetId: null,
        withdrawPreSelectedAssetId: null,
        selectedAssetId: null,
        selectedAsset: null,
      }),
    });
  });
}

async function openDashboardWithLightningNwc(
  context: BrowserContext,
  extensionId: string,
  lightningNwcStatus: LightningNwcFixtureStatus,
): Promise<Page> {
  await seedUnlockedDashboard(context);

  const page = await openPopup(context, extensionId, {
    beforeGoto: async (popup) => {
      await popup.addInitScript((status) => {
        const original = chrome.runtime.sendMessage.bind(chrome.runtime);
        const walletState = {
          walletStatus: "connected",
          protocols: {
            spark: "connected",
            arkade: "connected",
            rgb: "unconfigured",
            rgbL1: "unconfigured",
            liquid: "unconfigured",
          },
          rgbConfigured: false,
          rgbL1Configured: false,
          liquidConfigured: false,
          activeProtocol: "SPARK",
        };

        chrome.runtime.sendMessage = ((message: unknown, ...args: unknown[]) => {
          const request = message as { action?: string };
          const callback = args.find(
            (argument): argument is (response: unknown) => void => typeof argument === "function",
          );
          const reply = (response: unknown) => {
            queueMicrotask(() => callback?.(response));
            return undefined;
          };

          if (request.action === "GET_WALLET_STATE") return reply(walletState);
          if (request.action === "LIGHTNING_NWC_STATUS") return reply(status);
          if (request.action === "LIGHTNING_NWC_DISCONNECT") {
            return reply({ configured: false, connected: false });
          }
          if (request.action === "LIGHTNING_NWC_GET_BALANCE") {
            return reply({ balanceMsat: "42000000", balanceSats: "42000" });
          }
          if (request.action === "GET_ONCHAIN_BALANCE") {
            return reply({ confirmed: 250_000, unconfirmed: 0, total: 250_000 });
          }
          if (request.action === "LIST_ALL_ASSETS" || request.action === "LIST_ASSETS") {
            return reply([]);
          }
          if (request.action === "GET_NODE_INFO") return reply({});
          if (request.action === "GET_BTC_PRICE_MULTI") return reply({ USD: 65_000 });
          return Reflect.apply(original, chrome.runtime, [message, ...args]);
        }) as typeof chrome.runtime.sendMessage;
      }, completeStatus(lightningNwcStatus));
    },
  });

  // Chromebook extension popups can be narrower than the nominal 400px layout.
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(page.getByTestId("bottom-nav-dashboard")).toBeVisible({ timeout: 15_000 });
  return page;
}

test.describe("Payments provider visibility", () => {
  test("keeps the header clear of Lightning until a node is configured", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboardWithLightningNwc(context, extensionId, {
      configured: false,
      connected: false,
    });

    // A wallet that has never touched Lightning used to carry a permanent
    // "Not configured" chip — header space spent on an absence. Discovery is
    // Settings › Accounts › Lightning Node now, which is always present.
    await expect(
      page.getByTestId("dashboard-network-status").getByRole("button", { name: /Open Lightning,/ }),
    ).toHaveCount(0);
    // The chips for accounts that DO exist are untouched by that rule.
    await expect(page.getByTestId("dashboard-network-status")).toBeVisible();
  });

  test("shows connected status and supports keyboard navigation to the account surface", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboardWithLightningNwc(context, extensionId, {
      configured: true,
      connected: true,
      network: "mainnet",
      capabilities: ["getBalance", "createInvoice", "payInvoice"],
    });

    const payments = page.getByTestId("dashboard-network-status");
    const provider = payments.getByRole("button", {
      name: "Open Lightning, Connected details",
    });
    await expect(provider).toBeVisible();

    // The chip must fit the narrow popup without pushing over the logo.
    const bounds = await provider.boundingBox();
    const logoBounds = await page.getByRole("link", { name: "KaleidoSwap" }).boundingBox();
    expect(bounds).not.toBeNull();
    expect(logoBounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(320);
    expect(logoBounds!.x + logoBounds!.width).toBeLessThanOrEqual(bounds!.x);

    await provider.focus();
    await expect(provider).toBeFocused();
    await provider.press("Enter");

    // The chip opens the status dialog; the settings screen is one step further.
    await expect(page.getByTestId("account-status-details-EXTERNAL_LIGHTNING")).toBeVisible();
    await page.getByTestId("account-status-edit-EXTERNAL_LIGHTNING").click();

    await expect(page.getByRole("banner").getByText("Lightning", { exact: true })).toBeVisible();
    await expect(page.getByText("Lightning wallet · connected", { exact: true })).toBeVisible();
    await expect(page.getByText("Selected", { exact: true })).toBeVisible();
    await expect(page.getByLabel("NWC connection URI")).toHaveCount(0);
  });

  test("reports a configured provider as offline while keeping reconnect controls reachable", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboardWithLightningNwc(context, extensionId, {
      configured: true,
      connected: false,
      errorCode: "CONNECT_FAILED",
    });

    const provider = page
      .getByTestId("dashboard-network-status")
      .getByRole("button", { name: "Open Lightning, Offline details" });
    await expect(provider).toBeVisible();
    await provider.click();
    await page.getByTestId("account-status-edit-EXTERNAL_LIGHTNING").click();

    await expect(page.getByText("Lightning wallet · offline", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Reconnect", exact: true })).toBeVisible();
  });

  test("requires confirmation before permanently forgetting a connected wallet", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboardWithLightningNwc(context, extensionId, {
      configured: true,
      connected: true,
      network: "regtest",
      capabilities: ["createInvoice", "payInvoice"],
    });

    await page
      .getByTestId("dashboard-network-status")
      .getByRole("button", { name: "Open Lightning, Connected details" })
      .click();
    await page.getByTestId("account-status-edit-EXTERNAL_LIGHTNING").click();
    await expect(page.getByText("Forgetting removes this encrypted NWC connection.")).toBeVisible();

    await page.getByRole("button", { name: "Forget Lightning wallet" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByText("Lightning wallet · connected", { exact: true })).toBeVisible();
    await expect(page.getByLabel("NWC connection URI")).toHaveCount(0);

    await page.getByRole("button", { name: "Forget Lightning wallet" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Continue", exact: true }).click();
    // Forgetting collapses the NWC section back behind the "Connect new
    // Lightning node" chooser — it's no longer left sitting open.
    await expect(page.getByLabel("NWC connection URI")).toHaveCount(0);
    await page.getByRole("button", { name: "Connect new Lightning node" }).click();
    await page.getByRole("button", { name: "Nostr Wallet Connect" }).click();
    await expect(page.getByLabel("NWC connection URI")).toBeVisible();
  });

  test("localizes the new connection surface in a stored non-English locale", async ({
    context,
    extensionId,
  }) => {
    const [background] = context.serviceWorkers();
    await background.evaluate(async () => {
      await chrome.storage.local.set({ language: "it" });
    });
    const page = await openDashboardWithLightningNwc(context, extensionId, {
      configured: false,
      connected: false,
    });

    // Reached through Settings › Accounts, which is the entry point for a wallet
    // with no node yet — the header carries no chip in that state. Clicking the
    // row by its Italian title also proves the "Lightning Node" key is wired.
    // The account rows sit in a collapsed section until it is opened.
    await page.getByTestId("bottom-nav-settings").click();
    await page.getByTestId("settings-accounts-toggle").click();
    await page.getByText("Nodo Lightning", { exact: true }).click();
    await expect(page.getByText("Saldo Lightning esterno", { exact: true })).toBeVisible();
    // The NWC form sits behind the (English, not yet localized) "Connect new
    // Lightning node" chooser rather than showing unprompted.
    await page.getByRole("button", { name: "Connect new Lightning node" }).click();
    await page.getByRole("button", { name: "Nostr Wallet Connect" }).click();
    await expect(page.getByText("URI di connessione NWC", { exact: true })).toBeVisible();
  });
});
