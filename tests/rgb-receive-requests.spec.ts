import { expect, test } from "./fixtures/extension";
import { openDashboard } from "./helpers/dashboard-fixture";
import { DepositPage } from "./helpers/page-objects/deposit";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";

test.setTimeout(90_000);

async function installRequests(page: Page, precision = 2) {
  await page.evaluate((precision) => {
    const original = chrome.runtime.sendMessage.bind(chrome.runtime);
    const key = "rgb-requests-ui-test";
    const initial = {
      scope: "qa-wallet:mutinynet",
      network: "mutinynet",
      lastSyncedAt: Date.now(),
      requests: [
        {
          recipientId: "qa-recipient",
          invoice: "rgb:qa-original-invoice",
          assetId: "rgb:playwright-asset",
          amount: 2500,
          ticker: "TST",
          precision,
          witness: false,
          createdAt: Math.floor(Date.now() / 1000),
          expiresAt: Math.floor(Date.now() / 1000) + 3600,
          minConfirmations: 2,
          status: "waiting",
          archived: false,
          batchTransferIdx: 42,
        },
      ],
    };
    localStorage.setItem(key, JSON.stringify(initial));
    localStorage.setItem("rgb-created-count", "0");
    chrome.runtime.sendMessage = ((
      message: { action?: string; data?: Record<string, unknown> },
      ...args: unknown[]
    ) => {
      const callback = args.find((a): a is (r: unknown) => void => typeof a === "function");
      const reply = (r: unknown) => {
        queueMicrotask(() => callback?.(r));
        return undefined;
      };
      const view = JSON.parse(localStorage.getItem(key)!);
      if (message.action === "RGB_LIST_RECEIVE_REQUESTS") {
        if (message.data?.sync && localStorage.getItem("rgb-sync-error") === "true")
          return reply({ error: "Bitcoin indexer unavailable" });
        if (message.data?.sync && localStorage.getItem("rgb-hold-sync") === "true") {
          localStorage.setItem("rgb-sync-pending", "true");
          window.addEventListener(
            "rgb-release-sync",
            () => {
              localStorage.removeItem("rgb-sync-pending");
              reply(view);
            },
            { once: true },
          );
          return undefined;
        }
        return reply(view);
      }
      if (message.action === "RGB_UPDATE_RECEIVE_REQUEST") {
        const request = view.requests.find(
          (r: { recipientId: string }) => r.recipientId === message.data?.recipientId,
        );
        if (message.data?.operation === "cancel") request.status = "cancelled";
        if (message.data?.operation === "archive") request.archived = true;
        if (message.data?.operation === "restore") request.archived = false;
        if (message.data?.operation === "delete") view.requests = [];
        localStorage.setItem(key, JSON.stringify(view));
        return reply(view);
      }
      if (message.action === "LIST_ALL_ASSETS")
        return reply([
          {
            id: "rgb:playwright-asset",
            ticker: "TST",
            name: "Test Asset",
            precision,
            protocol: "RGB_L1",
            layer: "RGB_L1",
            balance: {
              total: 10000,
              available: 5000,
              spendable: 5000,
              pending: 3000,
              locked: 2000,
            },
            capabilities: { canSend: true, canReceive: true },
          },
        ]);
      if (message.action === "VSS_BACKUP_INFO")
        return reply({ backupExists: true, backupRequired: false, serverVersion: 2 });
      if (message.action === "RGB_BACKUP_INFO") return reply({ required: false });
      if (
        message.action === "LIST_RGB_UNSPENTS" &&
        localStorage.getItem("rgb-fail-preparation-refresh") === "true" &&
        localStorage.getItem("rgb-utxos-created") === "1"
      )
        return reply({ error: "Wallet sync unavailable" });
      if (message.action === "LIST_RGB_UNSPENTS")
        return reply({
          unspents: [
            { utxo: { colorable: false, outpoint: "vanilla:0" }, rgb_allocations: [] },
            ...(localStorage.getItem("rgb-free-slot") === "true"
              ? [
                  {
                    utxo: { colorable: true, outpoint: "prepared:0" },
                    rgb_allocations: [],
                    pending_blinded: 0,
                  },
                ]
              : []),
          ],
        });
      if (message.action === "ESTIMATE_RGB_FEE") return reply({ fee_rate: 1 });
      if (message.action === "GET_RGB_DETAILED_BALANCE")
        return reply({
          vanilla: { settled: 100000, future: 100000, spendable: 100000 },
          colored: { settled: 0, future: 0, spendable: 0 },
        });
      if (message.action === "CREATE_RGB_UTXOS") {
        localStorage.setItem(
          "rgb-utxos-created",
          String(Number(localStorage.getItem("rgb-utxos-created")) + 1),
        );
        if (localStorage.getItem("rgb-hold-utxos") === "true") {
          window.addEventListener(
            "rgb-release-utxos",
            () => {
              localStorage.setItem("rgb-free-slot", "true");
              reply({ success: true });
            },
            { once: true },
          );
          return undefined;
        }
        localStorage.setItem("rgb-free-slot", "true");
        return reply({ success: true });
      }
      if (message.action === "CREATE_RGB_INVOICE_INTERNAL") {
        localStorage.setItem("rgb-last-create", JSON.stringify(message.data));
        localStorage.setItem(
          "rgb-created-count",
          String(Number(localStorage.getItem("rgb-created-count")) + 1),
        );
        if (localStorage.getItem("rgb-allow-create") === "true") {
          view.requests.push({
            ...view.requests[0],
            recipientId: "created",
            invoice: "rgb:qa-created-invoice",
            witness: false,
          });
          localStorage.setItem(key, JSON.stringify(view));
          return reply({ invoice: "rgb:qa-created-invoice", recipient_id: "created" });
        }
        return reply({ error: "Test must not create a replacement invoice" });
      }
      return Reflect.apply(original, chrome.runtime, [message, ...args]);
    }) as typeof chrome.runtime.sendMessage;
  }, precision);
}
async function receive(page: Page) {
  await page.getByTestId("dashboard-action-deposit").first().click();
  const deposit = new DepositPage(page);
  await deposit.waitForDeposit();
  await deposit.selectNewRgbAsset();
  await expect(page.getByTestId("rgb-receive-requests")).toBeVisible();
}

test("RGB receive reuses an unused invoice and removes cancelled requests from the list", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId);
  await page.setViewportSize({ width: 400, height: 800 });
  await installRequests(page);
  await receive(page);
  if (process.env.RGB_UI_SHOTS)
    await page.screenshot({ path: `${process.env.RGB_UI_SHOTS}/rgb-list.png` });
  await page.getByRole("button", { name: /TST · 25 TST/ }).click();
  await expect(page.getByRole("button", { name: "Copy invoice" })).toBeVisible();
  await expect(page.getByTestId("rgb-request-qr").locator("svg image")).toHaveAttribute(
    "href",
    "/icons/rgb/rgb-protocol.webp",
  );
  await expect(page.getByTestId("rgb-saved-request")).toContainText("Mutinynet");
  expect(await page.evaluate(() => localStorage.getItem("rgb-created-count"))).toBe("0");
  const a11y = await new AxeBuilder({ page })
    .include('[data-testid="rgb-receive-requests"]')
    .analyze();
  expect(a11y.violations.filter((v) => v.impact === "critical" || v.impact === "serious")).toEqual(
    [],
  );
  if (process.env.RGB_UI_SHOTS)
    await page.screenshot({ path: `${process.env.RGB_UI_SHOTS}/rgb-request.png`, fullPage: true });
  await page.getByRole("button", { name: "Cancel request", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Cancel request", exact: true })
    .click();
  await expect(page.getByTestId("rgb-saved-request")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /TST · 25 TST/ })).toHaveCount(0);
  // With nothing left to reuse, the new-request form opens instead of an empty list.
  await expect(page.getByText("No unused requests.")).toHaveCount(0);
  await expect(page.getByTestId("rgb-receive-asset-picker")).toBeVisible();
  if (process.env.RGB_UI_SHOTS)
    await page.screenshot({ path: `${process.env.RGB_UI_SHOTS}/rgb-create.png`, fullPage: true });
  expect(await page.evaluate(() => localStorage.getItem("rgb-created-count"))).toBe("0");
});

test("RGB received state is distinct from incoming and stays readable at 200% text", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId);
  await page.setViewportSize({ width: 400, height: 900 });
  await installRequests(page);
  await receive(page);
  await page.getByRole("button", { name: /TST · 25 TST/ }).click();
  await page.evaluate(() => {
    const view = JSON.parse(localStorage.getItem("rgb-requests-ui-test")!);
    view.requests[0].status = "incoming";
    localStorage.setItem("rgb-requests-ui-test", JSON.stringify(view));
  });
  await page.getByRole("button", { name: "Refresh status" }).click();
  await expect(page.getByTestId("rgb-saved-request")).toContainText("You can close this screen");
  await expect(page.getByRole("button", { name: "Cancel request", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy invoice" })).toHaveCount(0);
  await page.evaluate(() => {
    const view = JSON.parse(localStorage.getItem("rgb-requests-ui-test")!);
    view.requests[0].status = "received";
    localStorage.setItem("rgb-requests-ui-test", JSON.stringify(view));
    document.documentElement.style.fontSize = "32px";
  });
  await page.getByRole("button", { name: "Refresh status" }).click();
  await expect(page.getByTestId("rgb-saved-request")).toContainText("Received · available");
  const overflows = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(overflows).toBe(false);
  expect(
    await page
      .locator("header .truncate")
      .evaluateAll((nodes) => nodes.every((node) => node.scrollWidth <= node.clientWidth + 1)),
  ).toBe(true);
  await page.getByText("Request details", { exact: true }).click();
  await page.getByRole("button", { name: "Copy RGB contract ID" }).focus();
  await expect(page.getByRole("button", { name: "Copy RGB contract ID" })).toBeFocused();
  if (process.env.RGB_UI_SHOTS)
    await page.screenshot({
      path: `${process.env.RGB_UI_SHOTS}/rgb-received-200.png`,
      fullPage: true,
    });
});

test("RGB send review uses the RGB mark and shows contract identity without sending", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId);
  await page.setViewportSize({ width: 400, height: 900 });
  await installRequests(page);
  await page.evaluate(() => {
    const original = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = ((message: { action?: string }, ...args: unknown[]) => {
      const callback = args.find((a): a is (r: unknown) => void => typeof a === "function");
      const reply = (r: unknown) => {
        queueMicrotask(() => callback?.(r));
        return undefined;
      };
      const asset = {
        id: "rgb:playwright-asset",
        ticker: "TST",
        name: "Test asset",
        precision: 0,
        protocol: "RGB_L1",
        layer: "RGB_L1",
        balance: { available: 5, total: 10, pending: 3, locked: 2 },
        capabilities: { canSend: true, canReceive: true },
      };
      if (message.action === "LIST_ALL_ASSETS") return reply([asset]);
      if (message.action === "GET_ASSET") return reply(asset);
      if (
        message.action === "DECODE_RGB_INVOICE_INTERNAL" ||
        message.action === "DECODE_RGB_INVOICE"
      )
        return reply({
          asset_id: asset.id,
          recipient_id: "utxob:qa-recipient",
          recipient_type: "Blinded",
          assignment: { type: "Fungible", value: 2 },
          expiration_timestamp: Math.floor(Date.now() / 1000) + 3600,
          transport_endpoints: [],
        });
      if (message.action === "ESTIMATE_RGB_FEE") return reply({ fee_rate: 1 });
      if (message.action === "GET_RGB_DETAILED_BALANCE")
        return reply({
          vanilla: { settled: 10000, spendable: 10000, future: 10000 },
          colored: { settled: 1000, spendable: 1000, future: 1000 },
        });
      if (message.action === "SEND_ASSET") {
        localStorage.setItem("rgb-test-sent", "true");
        return reply({ error: "This test must not send funds" });
      }
      return Reflect.apply(original, chrome.runtime, [message, ...args]);
    }) as typeof chrome.runtime.sendMessage;
  });
  await page.getByTestId("dashboard-action-withdraw").click();
  await page.getByTestId("withdraw-destination-input").fill("rgb:qa-original-invoice");
  await expect(page.getByTestId("rgb-send-balances")).toBeVisible({ timeout: 20000 });
  await page.getByRole("button", { name: /Review Payment/i }).click();
  await expect(page.getByTestId("rgb-send-review")).toBeVisible();
  await expect(page.getByTestId("rgb-asset-identity")).toContainText("rgb:playwright-asset");
  await expect(page.getByTestId("rgb-send-review").locator("header img").first()).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("rgb-test-sent"))).toBeNull();
  if (process.env.RGB_UI_SHOTS)
    await page.screenshot({
      path: `${process.env.RGB_UI_SHOTS}/rgb-send-review.png`,
      fullPage: true,
    });
});

test("RGB QR and copy remain blocked while the selection sync is in flight", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId);
  await installRequests(page);
  await receive(page);
  await page.evaluate(() => localStorage.setItem("rgb-hold-sync", "true"));
  await page.getByRole("button", { name: /TST · 25 TST/ }).click();
  await expect(page.getByTestId("rgb-saved-request")).toContainText("Synchronization in progress");
  await expect(page.getByTestId("rgb-request-qr")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy invoice" })).toBeDisabled();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("rgb-sync-pending")))
    .toBe("true");
  await page.evaluate(() => {
    localStorage.removeItem("rgb-hold-sync");
    window.dispatchEvent(new Event("rgb-release-sync"));
  });
  await expect(page.getByTestId("rgb-request-qr")).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy invoice" })).toBeVisible();
});

test("a sync started before selection cannot authorize sharing", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId);
  await installRequests(page);
  await receive(page);
  await page.evaluate(() => localStorage.setItem("rgb-hold-sync", "true"));
  await page.getByRole("button", { name: "Refresh status" }).click();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("rgb-sync-pending")))
    .toBe("true");
  await page.getByRole("button", { name: /TST · 25 TST/ }).click();
  await page.evaluate(() => window.dispatchEvent(new Event("rgb-release-sync")));
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("rgb-sync-pending")))
    .toBe("true");
  await expect(page.getByTestId("rgb-request-qr")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy invoice" })).toBeDisabled();
  await page.evaluate(() => {
    localStorage.removeItem("rgb-hold-sync");
    window.dispatchEvent(new Event("rgb-release-sync"));
  });
  await expect(page.getByTestId("rgb-request-qr")).toBeVisible();
});

test("customizing a one-unit RGB invoice keeps its fixed assignment", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId, { rgbAssetPrecision: 8 });
  await installRequests(page, 8);
  await page.evaluate(() => {
    const view = JSON.parse(localStorage.getItem("rgb-requests-ui-test")!);
    view.requests[0].amount = 1;
    localStorage.setItem("rgb-requests-ui-test", JSON.stringify(view));
    localStorage.setItem("rgb-free-slot", "true");
    localStorage.setItem("rgb-allow-create", "true");
  });
  await receive(page);
  await page.getByRole("button", { name: /TST · 0\.00000001 TST/ }).click();
  await page.getByTestId("rgb-customize-invoice").click();
  const amount = page.getByTestId("rgb-receive-amount");
  await expect(amount).toHaveValue("0.00000001");
  const generate = page.getByTestId("rgb-receive-generate");
  await expect(generate).toBeEnabled();
  await amount.fill("1e-8");
  await expect(generate).toBeDisabled();
  await amount.fill("0.00000001");
  await generate.click();
  await expect
    .poll(() =>
      page.evaluate(() => JSON.parse(localStorage.getItem("rgb-last-create") ?? "null")?.assignment),
    )
    .toEqual({ type: "Fungible", value: 1 });
});

test("RGB receive offers any or fixed amount for blinded and requires an amount for witness", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId);
  await installRequests(page);
  await receive(page);
  await page.getByRole("button", { name: "New request", exact: true }).click();
  await page.getByTestId("rgb-receive-asset-toggle").click();
  await page.getByTestId("rgb-receive-asset-rgb:playwright-asset").click();
  await expect(page.getByTestId("rgb-receive-advanced")).toHaveCount(0);
  await page.getByTestId("rgb-receive-mode-blinded").click();
  // Blinded leaves the amount to the sender until a fixed one is chosen.
  await expect(page.getByTestId("rgb-receive-amount")).toHaveCount(0);
  await page.getByTestId("rgb-receive-fixed-amount").click();
  await expect(page.getByTestId("rgb-receive-amount")).toBeVisible();
  await expect(page.getByTestId("rgb-receive-amount")).toHaveValue("");
  await expect(page.getByTestId("rgb-receive-amount")).toHaveAttribute("aria-invalid", "false");
  if (process.env.RGB_UI_SHOTS)
    await page.screenshot({ path: `${process.env.RGB_UI_SHOTS}/rgb-optional-amount.png` });
  await page.getByTestId("rgb-receive-amount").fill("0");
  await expect(
    page.getByRole("alert").filter({ hasText: "Enter an amount greater than zero." }),
  ).toBeVisible();
  await page.getByTestId("rgb-receive-mode-witness").click();
  await expect(page.getByTestId("rgb-receive-any-amount")).toHaveCount(0);
  await page.getByTestId("rgb-receive-amount").fill("");
  await expect(page.getByTestId("rgb-receive-generate")).toBeDisabled();
  await page.getByTestId("rgb-receive-amount").fill("1.25");
  await expect(page.getByTestId("rgb-receive-generate")).toBeEnabled();
  expect(await page.evaluate(() => localStorage.getItem("rgb-created-count"))).toBe("0");
});

test("the quick RGB tile reuses an open request for any asset", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId);
  await installRequests(page);
  await page.evaluate(() => {
    const view = JSON.parse(localStorage.getItem("rgb-requests-ui-test")!);
    view.requests.push({
      ...view.requests[0],
      recipientId: "qa-any",
      invoice: "rgb:qa-any-invoice",
      assetId: null,
      amount: null,
      ticker: undefined,
    });
    localStorage.setItem("rgb-requests-ui-test", JSON.stringify(view));
  });
  await page.getByTestId("dashboard-action-deposit").first().click();
  await page.getByTestId("deposit-quick-rgb").click();
  await expect(page.getByTestId("rgb-saved-request")).toBeVisible();
  await expect(page.getByTestId("rgb-request-qr")).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("rgb-created-count"))).toBe("0");
});

test("with no open request and no free slot, the quick RGB tile makes a witness one", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId);
  await installRequests(page);
  await page.evaluate(() => localStorage.setItem("rgb-allow-create", "true"));
  await page.getByTestId("dashboard-action-deposit").first().click();
  await page.getByTestId("deposit-quick-rgb").click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("rgb-created-count"))).toBe("1");
  const created = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("rgb-last-create") ?? "null"),
  );
  expect(created).toMatchObject({ witness: true });
  expect(created.assetId ?? null).toBeNull();
  await expect(page.getByTestId("rgb-saved-request")).toBeVisible();
});

test("with a free slot, the quick RGB tile makes a blinded one", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId);
  await installRequests(page);
  await page.evaluate(() => {
    localStorage.setItem("rgb-allow-create", "true");
    localStorage.setItem("rgb-free-slot", "true");
  });
  await page.getByTestId("dashboard-action-deposit").first().click();
  await page.getByTestId("deposit-quick-rgb").click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("rgb-created-count"))).toBe("1");
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem("rgb-last-create")!).witness),
  ).toBe(false);
});

test("RGB request navigation keeps history separate and preserves the original invoice", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId);
  await page.setViewportSize({ width: 400, height: 600 });
  await installRequests(page);
  await receive(page);
  await page.getByRole("button", { name: /TST · 25 TST/ }).click();
  await expect(page.getByRole("heading", { name: "25 TST", exact: true })).toBeFocused();
  await expect(page.getByTestId("rgb-request-qr")).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy invoice", exact: true })).toBeInViewport();
  await expect(page.getByRole("button", { name: "Copy RGB contract ID" })).not.toBeVisible();
  await page.getByRole("button", { name: "Go back", exact: true }).click();
  await expect(page.getByTestId("rgb-saved-request")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "RGB requests", exact: true })).toBeFocused();
  await page.getByRole("button", { name: "New request", exact: true }).click();
  await expect(page.getByTestId("rgb-receive-asset-picker")).toBeVisible();
  await page.getByRole("button", { name: "Go back", exact: true }).click();
  await expect(page.getByTestId("rgb-receive-asset-picker")).toHaveCount(0);
  await page.getByRole("button", { name: /TST · 25 TST/ }).click();
  await expect(page.getByTestId("rgb-request-qr")).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("rgb-created-count"))).toBe("0");
});

test("RGB sync failure offers retry without exposing a QR or pretending to still synchronize", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId);
  await installRequests(page);
  await receive(page);
  await page.evaluate(() => localStorage.setItem("rgb-sync-error", "true"));
  await page.getByRole("button", { name: /TST · 25 TST/ }).click();
  await expect(page.getByRole("alert")).toContainText("Bitcoin indexer unavailable");
  await expect(page.getByTestId("rgb-request-qr")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy invoice", exact: true })).toBeDisabled();
  await expect(page.getByText("Synchronization in progress", { exact: true })).toHaveCount(0);
  await page.evaluate(() => localStorage.removeItem("rgb-sync-error"));
  await page.getByRole("button", { name: "Refresh status", exact: true }).click();
  await expect(page.getByTestId("rgb-request-qr")).toBeVisible();
});

test("RGB QR stays mounted across background polls while waiting", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId);
  await installRequests(page);
  await receive(page);
  await page.getByRole("button", { name: /TST · 25 TST/ }).click();
  const qr = page.getByTestId("rgb-request-qr");
  await expect(qr).toBeVisible();
  await qr.evaluate((el) => {
    (el as HTMLElement & { __stable?: boolean }).__stable = true;
    (window as unknown as { __qrGone: boolean }).__qrGone = false;
    new MutationObserver(() => {
      if (!el.isConnected) (window as unknown as { __qrGone: boolean }).__qrGone = true;
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.waitForTimeout(25_000);
  await expect(qr).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __qrGone: boolean }).__qrGone)).toBe(
    false,
  );
});

test("automatic receive status advances from QR to incoming to available without manual refresh", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId);
  await page.setViewportSize({ width: 400, height: 700 });
  await installRequests(page);
  await receive(page);
  await page.getByRole("button", { name: /TST · 25 TST/ }).click();
  await expect(page.getByTestId("rgb-request-qr")).toBeVisible();
  await page.evaluate(() => {
    const view = JSON.parse(localStorage.getItem("rgb-requests-ui-test")!);
    view.requests[0].status = "incoming";
    localStorage.setItem("rgb-requests-ui-test", JSON.stringify(view));
  });
  await expect(page.getByTestId("rgb-saved-request")).toContainText("Receiving asset", {
    timeout: 20000,
  });
  await expect(page.getByTestId("rgb-request-qr")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy invoice", exact: true })).toHaveCount(0);
  if (process.env.RGB_UI_SHOTS)
    await page.screenshot({
      path: `${process.env.RGB_UI_SHOTS}/rgb-auto-incoming.png`,
      fullPage: true,
    });
  await page.evaluate(() => {
    const view = JSON.parse(localStorage.getItem("rgb-requests-ui-test")!);
    view.requests[0].status = "received";
    localStorage.setItem("rgb-requests-ui-test", JSON.stringify(view));
  });
  await expect(page.getByTestId("rgb-saved-request")).toContainText("Received · available", {
    timeout: 20000,
  });
  if (process.env.RGB_UI_SHOTS)
    await page.screenshot({
      path: `${process.env.RGB_UI_SHOTS}/rgb-auto-received.png`,
      fullPage: true,
    });
  expect(await page.evaluate(() => localStorage.getItem("rgb-created-count"))).toBe("0");
});

test("receive lists only unused invoices and has no archive or backup panel", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId);
  await installRequests(page);
  await page.evaluate(() => {
    const view = JSON.parse(localStorage.getItem("rgb-requests-ui-test")!);
    const request = view.requests[0];
    view.requests.push(
      ...["received", "incoming", "expired", "cancelled", "failed", "unknown"].map((status) => ({
        ...request,
        recipientId: status,
        status,
      })),
    );
    view.requests.push({ ...request, recipientId: "archived", archived: true });
    view.requests.push({ ...request, recipientId: "elapsed", expiresAt: 1 });
    localStorage.setItem("rgb-requests-ui-test", JSON.stringify(view));
  });
  await receive(page);
  await expect(page.getByRole("button", { name: /TST · 25 TST/ })).toHaveCount(1);
  await expect(page.getByText("Unused requests", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Show archived|Archive|Backup/i })).toHaveCount(0);
  await expect(page.getByTestId("rgb-wallet-health")).toHaveCount(0);
  if (process.env.RGB_UI_SHOTS)
    await page.screenshot({ path: `${process.env.RGB_UI_SHOTS}/rgb-unused.png` });
});

test("receive mode stays visible and advanced confirmations default to 3 with a minimum of 1", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId);
  await page.setViewportSize({ width: 400, height: 850 });
  await installRequests(page);
  await receive(page);
  await page.getByRole("button", { name: "New request", exact: true }).click();
  await expect(page.getByTestId("rgb-receive-mode-blinded")).toBeVisible();
  await expect(page.getByTestId("rgb-receive-mode-witness")).toBeVisible();
  await expect(page.getByText("More privacy", { exact: true })).toBeVisible();
  await expect(page.getByText("No preparation", { exact: true })).toBeVisible();
  await expect(page.getByText("Blinded (recommended)", { exact: true })).toHaveCount(0);
  const accessibility = await new AxeBuilder({ page })
    .include('[data-testid="rgb-receive-requests"]')
    .analyze();
  expect(
    accessibility.violations.filter((v) => v.impact === "critical" || v.impact === "serious"),
  ).toEqual([]);
  await expect(page.getByTestId("rgb-receive-advanced")).toHaveCount(0);
  if (process.env.RGB_UI_SHOTS)
    await page.screenshot({ path: `${process.env.RGB_UI_SHOTS}/rgb-new-simple.png` });
  await page.getByTestId("rgb-receive-mode-witness").click();
  await page.getByTestId("rgb-receive-advanced-toggle").click();
  const confirmations = page.getByTestId("rgb-receive-confirmations");
  const generate = page.getByTestId("rgb-receive-generate");
  await expect(confirmations).toHaveValue("3");
  if (process.env.RGB_UI_SHOTS)
    await page.screenshot({ path: `${process.env.RGB_UI_SHOTS}/rgb-new-advanced-default.png` });
  for (const invalid of ["0", "-1", "1.5", ""]) {
    await confirmations.fill(invalid);
    await expect(confirmations).toHaveAttribute("aria-invalid", "true");
    await expect(generate).toBeDisabled();
  }
  expect(await page.evaluate(() => localStorage.getItem("rgb-created-count"))).toBe("0");
  await page.getByTestId("rgb-receive-advanced-toggle").click();
  await expect(page.getByTestId("rgb-receive-advanced")).toHaveCount(0);
  await expect(
    page.getByText("Enter a whole number of confirmations, at least 1.", { exact: true }),
  ).toBeVisible();
  await expect(generate).toBeDisabled();
  await page.getByTestId("rgb-receive-advanced-toggle").click();
  await confirmations.fill("1");
  await expect(generate).toBeEnabled();
  if (process.env.RGB_UI_SHOTS)
    await page.screenshot({ path: `${process.env.RGB_UI_SHOTS}/rgb-new-advanced.png` });
  await generate.click();
  await expect
    .poll(() =>
      page.evaluate(
        () => JSON.parse(localStorage.getItem("rgb-last-create") ?? "null")?.minConfirmations,
      ),
    )
    .toBe(1);
  await confirmations.fill("3");
  await generate.click();
  await expect
    .poll(() =>
      page.evaluate(
        () => JSON.parse(localStorage.getItem("rgb-last-create") ?? "null")?.minConfirmations,
      ),
    )
    .toBe(3);
});

test("RGB asset picker searches a large inventory, shows artwork and bounds the list", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId, { rgbAssetCount: 120 });
  await page.setViewportSize({ width: 400, height: 850 });
  await page.route("https://assets.example.test/**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="16" fill="#2DD4BF"/></svg>',
    }),
  );
  await installRequests(page);
  await receive(page);
  await page.getByRole("button", { name: "New request", exact: true }).click();
  const trigger = page.getByTestId("rgb-receive-asset-toggle");
  await expect(trigger).toContainText("New RGB asset");
  await trigger.click();
  const search = page.getByTestId("rgb-receive-asset-search");
  const list = page.getByTestId("rgb-receive-owned-assets");
  await expect(search).toBeFocused();
  await expect(list.locator("button[data-testid]")).toHaveCount(50);
  await expect(list.locator("[data-asset-network-badge]")).toHaveCount(50);
  await expect(list.locator("[data-asset-network-badge] img").first()).toHaveAttribute(
    "src",
    "/icons/rgb/rgb-protocol.webp",
  );
  expect(
    await list.evaluate(
      (node) => node.clientHeight <= 224 && node.scrollHeight > node.clientHeight,
    ),
  ).toBe(true);
  // Unknown contracts get the generic RGB artwork, never an issuer-supplied logo.
  await expect(list.locator('img[src="https://assets.example.test/token.svg"]')).toHaveCount(0);
  await expect(
    list.locator('img[src="/icons/rgb/rgb-protocol.webp"]:not([data-asset-network-badge] img)'),
  ).toHaveCount(50);
  await page.getByRole("button", { name: "Show more assets" }).click();
  await expect(list.locator("button[data-testid]")).toHaveCount(100);
  await search.fill("Token 119");
  await expect(list.locator("button[data-testid]")).toHaveCount(1);
  await search.fill("rgb:owned-contract-119");
  await expect(page.getByTestId("rgb-receive-asset-rgb:owned-contract-119")).toBeVisible();
  if (process.env.RGB_UI_SHOTS)
    await page.screenshot({ path: `${process.env.RGB_UI_SHOTS}/rgb-picker-search.png` });
  await page.getByTestId("rgb-receive-asset-rgb:owned-contract-119").click();
  await expect(trigger).toContainText("T119");
  await expect(trigger).toBeFocused();
  await expect(list).toHaveCount(0);
  await trigger.click();
  await search.fill("does-not-exist");
  await expect(page.getByText("No matching assets.", { exact: true })).toBeVisible();
  await page.getByTestId("rgb-receive-asset-new").click();
  await expect(trigger).toContainText("New RGB asset");
  await trigger.click();
  if (process.env.RGB_UI_SHOTS)
    await page.screenshot({ path: `${process.env.RGB_UI_SHOTS}/rgb-picker-many.png` });
  await search.press("Escape");
  await expect(trigger).toBeFocused();
  expect(await page.evaluate(() => localStorage.getItem("rgb-created-count"))).toBe("0");
});

test("blinded is the default with a free slot and creates no UTXO transaction", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId);
  await installRequests(page);
  await page.evaluate(() => localStorage.setItem("rgb-allow-create", "true"));
  await page.evaluate(() => localStorage.setItem("rgb-free-slot", "true"));
  await receive(page);
  await page.getByRole("button", { name: "New request", exact: true }).click();
  await expect(page.getByTestId("rgb-receive-mode-blinded")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByTestId("rgb-receive-prepare")).toHaveCount(0);
  await page.getByTestId("rgb-receive-generate").click();
  await expect
    .poll(() =>
      page.evaluate(() => JSON.parse(localStorage.getItem("rgb-last-create") ?? "null")?.witness),
    )
    .toBe(false);
  expect(await page.evaluate(() => localStorage.getItem("rgb-utxos-created"))).toBeNull();
});

test("witness is the default without receiving slots; one click prepares them and creates a blinded invoice", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId);
  await page.setViewportSize({ width: 400, height: 850 });
  await installRequests(page);
  await page.evaluate(() => localStorage.setItem("rgb-allow-create", "true"));
  await receive(page);
  await page.getByRole("button", { name: "New request", exact: true }).click();
  await expect(page.getByTestId("rgb-receive-mode-witness")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByTestId("rgb-receive-prepare-one-click")).toBeVisible();
  await expect(page.getByTestId("rgb-receive-prepare")).toHaveCount(0);
  if (process.env.RGB_UI_SHOTS)
    await page.screenshot({ path: `${process.env.RGB_UI_SHOTS}/witness-default.png` });
  await page.getByTestId("rgb-receive-prepare-one-click").click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("rgb-utxos-created"))).toBe("1");
  // The blinded invoice follows without a second tap.
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("rgb-created-count")), { timeout: 40_000 })
    .toBe("1");
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem("rgb-last-create")!).witness),
  ).toBe(false);
});

test("blinded preparation reviews fees and awaits UTXOs before automatically generating", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId);
  await page.setViewportSize({ width: 400, height: 850 });
  await installRequests(page);
  await page.evaluate(() => localStorage.setItem("rgb-allow-create", "true"));
  await page.evaluate(() => localStorage.setItem("rgb-hold-utxos", "true"));
  await receive(page);
  await page.getByRole("button", { name: "New request", exact: true }).click();
  await page.getByTestId("rgb-receive-mode-blinded").click();
  await expect(page.getByText(/Needs one Bitcoin transaction/)).toBeVisible();
  if (process.env.RGB_UI_SHOTS)
    await page.screenshot({ path: `${process.env.RGB_UI_SHOTS}/blinded-prepare.png` });
  await page.getByTestId("rgb-receive-prepare").click();
  await expect(page.getByText("Estimated fee", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("rgb-utxos-created"))).toBeNull();
  const confirm = page.getByRole("button", { name: "Confirm and generate invoice", exact: true });
  await confirm.click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("rgb-utxos-created"))).toBe("1");
  expect(await page.evaluate(() => localStorage.getItem("rgb-created-count"))).toBe("0");
  await page.evaluate(() => window.dispatchEvent(new Event("rgb-release-utxos")));
  await expect.poll(() => page.evaluate(() => localStorage.getItem("rgb-created-count"))).toBe("1");
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem("rgb-last-create")!).witness),
  ).toBe(false);
  expect(await page.evaluate(() => localStorage.getItem("rgb-utxos-created"))).toBe("1");
});

test("retry after UTXO creation does not broadcast another preparation transaction", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId);
  await installRequests(page);
  await page.evaluate(() => {
    localStorage.setItem("rgb-fail-preparation-refresh", "true");
    localStorage.setItem("rgb-allow-create", "true");
  });
  await receive(page);
  await page.getByRole("button", { name: "New request", exact: true }).click();
  await page.getByTestId("rgb-receive-mode-blinded").click();
  await page.getByTestId("rgb-receive-prepare").click();
  await page.getByRole("button", { name: "Confirm and generate invoice", exact: true }).click();
  await expect(page.getByText("Wallet sync unavailable", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("rgb-created-count"))).toBe("0");
  await page.evaluate(() => localStorage.removeItem("rgb-fail-preparation-refresh"));
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("rgb-created-count"))).toBe("1");
  expect(await page.evaluate(() => localStorage.getItem("rgb-utxos-created"))).toBe("1");
});

test("guided RGB receipt uses actual amount, network and confirmations without inferring spendability", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId);
  await page.setViewportSize({ width: 400, height: 850 });
  await installRequests(page);
  await receive(page);
  await page.getByRole("button", { name: /TST · 25 TST/ }).click();
  await page.evaluate(() => {
    const view = JSON.parse(localStorage.getItem("rgb-requests-ui-test")!);
    Object.assign(view.requests[0], {
      amount: 99999,
      receivedAmount: "2500",
      confirmations: 1,
      minConfirmations: 3,
      status: "incoming",
    });
    localStorage.setItem("rgb-requests-ui-test", JSON.stringify(view));
  });
  await page.getByRole("button", { name: "Refresh status" }).click();
  const progress = page.getByTestId("rgb-receive-progress");
  await expect(page.getByTestId("rgb-received-amount")).toHaveText("25 TST");
  await expect(page.getByTestId("rgb-receive-network")).toHaveText("Mutinynet");
  await expect(page.getByTestId("rgb-receive-confirmations")).toContainText("1 / 3");
  await expect(progress).not.toContainText("999.99");
  await expect(page.getByRole("button", { name: "Copy invoice" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Go back", exact: true })).toHaveCount(1);
  if (process.env.RGB_UI_SHOTS)
    await page.screenshot({ path: `${process.env.RGB_UI_SHOTS}/rgb-guided-incoming.png` });
  await page.evaluate(() => {
    const view = JSON.parse(localStorage.getItem("rgb-requests-ui-test")!);
    view.requests[0].confirmations = 3;
    localStorage.setItem("rgb-requests-ui-test", JSON.stringify(view));
  });
  await page.getByRole("button", { name: "Refresh status" }).click();
  await expect(progress).toContainText("Waiting for RGB validation");
  await expect(progress.locator('[data-state="pending"]')).toHaveCount(1);
  await page.evaluate(() => {
    const view = JSON.parse(localStorage.getItem("rgb-requests-ui-test")!);
    Object.assign(view.requests[0], { receivedAmount: null, confirmations: null });
    localStorage.setItem("rgb-requests-ui-test", JSON.stringify(view));
  });
  await page.getByRole("button", { name: "Refresh status" }).click();
  await expect(progress).toContainText("Amount being verified");
  await expect(page.getByTestId("rgb-receive-confirmations")).toContainText("Not available yet");
  await expect(progress).not.toContainText("Any amount");
  await page.evaluate(() => {
    const view = JSON.parse(localStorage.getItem("rgb-requests-ui-test")!);
    Object.assign(view.requests[0], {
      receivedAmount: "2500",
      confirmations: 4,
      status: "received",
    });
    localStorage.setItem("rgb-requests-ui-test", JSON.stringify(view));
  });
  await page.getByRole("button", { name: "Refresh status" }).click();
  await expect(progress.locator('[data-state="done"]')).toHaveCount(3);
  await expect(progress).toContainText("You can use it now");
  await expect(page.getByTestId("rgb-receive-confirmations")).toContainText("4 / 3");
  await expect(page.getByRole("button", { name: "Back to wallet", exact: true })).toBeVisible();
  expect(
    (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze()).violations,
  ).toEqual([]);
  if (process.env.RGB_UI_SHOTS)
    await page.screenshot({ path: `${process.env.RGB_UI_SHOTS}/rgb-guided-complete.png` });
});
