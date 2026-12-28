import { expect, test } from "./fixtures/extension";
import { openDashboard } from "./helpers/dashboard-fixture";
import type { Page } from "@playwright/test";

const USDT = "rgb:k5Xrr3uw-jJ38RVZ-dDWbmiW-4qBqh9i-uUR4V7X-R_yHB58";
// As long as a real one, so the QR has a real density.
const INVOICE =
  "rgb:k5Xrr3uw-jJ38RVZ-dDWbmiW-4qBqh9i-uUR4V7X-R_yHB58/~/BF+Bg/bc:wvout:ALcMUGvj-ZyMsvsN-uJABCDE-FGHJKLM-NPQRSTU-VWXYZab-cdefghi?expiry=1798156800&endpoints=rpcs://proxy.example.test/json-rpc";
const shot = async (page: Page, name: string) => {
  if (process.env.RGB_UI_SHOTS)
    await page.screenshot({ path: `${process.env.RGB_UI_SHOTS}/${name}.png` });
};

/** A wallet on RGB mainnet with no BTC; the send preview fails for want of a slot. */
async function installWallet(page: Page) {
  await page.evaluate(
    ({ usdt, qaInvoice }) => {
      const original = chrome.runtime.sendMessage.bind(chrome.runtime);
      const requests: unknown[] = [];
      chrome.runtime.sendMessage = ((
        message: { action?: string; data?: Record<string, unknown> },
        ...args: unknown[]
      ) => {
        const callback = args.find((a): a is (r: unknown) => void => typeof a === "function");
        const reply = (r: unknown) => void queueMicrotask(() => callback?.(r));
        const sats = Number(localStorage.getItem("qa-sats") ?? 0);
        switch (message.action) {
          case "RGB_LIST_RECEIVE_REQUESTS":
            return reply({ scope: "qa", network: "mainnet", lastSyncedAt: Date.now(), requests });
          case "CREATE_RGB_INVOICE_INTERNAL":
            localStorage.setItem("qa-create", JSON.stringify(message.data));
            requests.push({
              recipientId: "qa",
              invoice: qaInvoice,
              assetId: usdt,
              amount: 25_000_000,
              ticker: "USDT",
              precision: 6,
              witness: true,
              createdAt: Math.floor(Date.now() / 1000),
              expiresAt: Math.floor(Date.now() / 1000) + 86_400,
              minConfirmations: 3,
              status: "waiting",
              archived: false,
              batchTransferIdx: 1,
            });
            return reply({ invoice: qaInvoice, recipient_id: "qa" });
          case "GET_RECEIVE_ADDRESS":
            return reply({ address: "bc1qqafixtureaddress" });
          case "LIST_RGB_UNSPENTS":
            return reply({ unspents: [] });
          case "ESTIMATE_RGB_FEE":
            return reply({ fee_rate: 2 });
          case "GET_RGB_DETAILED_BALANCE":
            return reply({
              vanilla: { settled: sats, future: sats, spendable: sats },
              colored: { settled: 0, future: 0, spendable: 0 },
            });
          case "DECODE_RGB_INVOICE":
          case "DECODE_RGB_INVOICE_INTERNAL":
            return reply({
              recipient_id: "bcrt:utxob:qa",
              asset_id: "rgb:playwright-asset",
              network: "Mainnet",
              assignment: { type: "Any" },
              transport_endpoints: [],
              expiration_timestamp: Math.floor(Date.now() / 1000) + 3600,
            });
          case "RGB_PREVIEW":
            return message.data?.kind === "create_utxos"
              ? reply({ feeSat: 310 })
              : reply({ error: "InsufficientAllocationSlots" });
        }
        return Reflect.apply(original, chrome.runtime, [message, ...args]);
      }) as typeof chrome.runtime.sendMessage;
    },
    { usdt: USDT, qaInvoice: INVOICE },
  );
}

test("a first mainnet USDT receive names the contract without another notice", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId);
  await page.setViewportSize({ width: 400, height: 800 });
  await installWallet(page);
  await page.getByTestId("dashboard-action-deposit").first().click();
  await page.getByTestId("deposit-receive-usdt").click();
  await expect(page.getByTestId("usdt-contract-note")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByTestId("rgb-receive-usdt-btc-later")).toBeVisible();
  await expect(page.getByTestId("rgb-receive-mode-blinded")).toHaveCount(0);
  await expect(page.getByText(/at most 100 USDT/)).toHaveCount(0);
  await shot(page, "2-receive");
  await page.getByTestId("rgb-receive-fixed-amount").click();
  await page.getByTestId("rgb-receive-amount").fill("25");
  await shot(page, "3-receive-amount");
  await page.getByTestId("rgb-receive-generate").click();

  const card = page.getByTestId("rgb-saved-request");
  await expect(card.getByTestId("usdt-contract-note")).toBeVisible();
  await expect(card.getByTestId("rgb-request-witness-note")).toHaveCount(0);
  await expect(page.getByTestId("rgb-request-qr").locator("svg image")).toHaveAttribute(
    "href",
    "/icons/crypto/usdt.png",
  );
  await expect(page.getByTestId("rgb-qr-network-badge")).toBeVisible();
  await shot(page, "4-invoice");
  const created = await page.evaluate(() => JSON.parse(localStorage.getItem("qa-create")!));
  expect(JSON.stringify(created)).toContain(USDT);
  expect(created.assignment).toEqual({ type: "Fungible", value: 25_000_000 });

  const back = page.locator("header button").first();
  await back.click();
  await expect(page.getByRole("button", { name: "New request", exact: true })).toBeVisible();
  await back.click();
  await page.getByTestId("dashboard-action-deposit").first().click();
  await page.getByTestId("deposit-receive-usdt").click();
  await expect(page.getByRole("button", { name: /USDT · 25 USDT/ })).toBeVisible();
  // The unused invoice is offered again; a new one goes through the form.
  await page.getByRole("button", { name: "New request", exact: true }).click();
  await page.getByTestId("rgb-receive-add-btc").click();
  await expect(page.getByTestId("usdt-contract-note")).toHaveCount(0);
  await expect(page.getByText("bc1qqafixtureaddress").first()).toBeVisible();
  await shot(page, "5-add-btc");
});

test("a send that needs a slot explains the preparation in plain words", async ({
  context,
  extensionId,
}) => {
  const page = await openDashboard(context, extensionId);
  await page.setViewportSize({ width: 400, height: 800 });
  await page.evaluate(() => localStorage.setItem("qa-sats", "50000"));
  await installWallet(page);
  await page
    .locator("div.cursor-pointer")
    .filter({ has: page.getByText("TST", { exact: true }) })
    .last()
    .click();
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Address, Invoice, or RGB Invoice" })
    .fill("rgb:~/~/~/bcrt:utxob:qa-recipient-0000000000000000000000000000000000");
  await page.locator('input[placeholder="0"]').fill("1");
  await page.getByRole("button", { name: "Review Payment" }).click();
  await expect(page.getByTestId("rgb-send-shortfall")).toContainText("One quick step first");
  await shot(page, "6-send-review");
  await page.getByTestId("rgb-shortfall-prepare").click();
  await expect(page.getByText("Set aside in your wallet")).toBeVisible();
  await expect(page.getByTestId("rgb-utxo-presets")).toHaveCount(0);
  await shot(page, "7-send-prepare");
});
