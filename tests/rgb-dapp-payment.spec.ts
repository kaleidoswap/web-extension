import { expect, openPopup, test } from "./fixtures/extension";
import { OnboardingPage } from "./helpers/page-objects/onboarding";
import { clickPopupAction } from "./helpers/confirmation-popup";
import { TEST_CREDENTIALS } from "./helpers/test-data";
import { rgbWalletCall } from "./helpers/live-rgb-vss";

const site = "http://localhost:37653";
// A manifest-granted origin on a fixture-only port. The offline browser can
// reach this node only through the route fulfilled by Playwright below.
const node = "https://maker.signet.kaleidoswap.com:49673";
const asset = "rgb:icfqnK9y-wObZKTu-XJcDL98-sKbE5Mh-OuDJhiI-brRJrzE";
const recipient = "bcrt:utxob:cbgHUJ4e-7QyKY4U-Jsj5AZw-oI0gxZh-7fxQY2_-tFFUAZN-4CgpX";
const proxy = "rpc://127.0.0.1:37654/json-rpc";
const amount = 37;
const invoice = `${asset}/${amount}/${recipient}`;
const txid = "ab".repeat(32);

test.use({ extensionOffline: true, trace: "off", screenshot: "off", video: "off" });

test("an RGB dApp payment reaches the node only after the user approves its invoice", async ({
  context,
  extensionId,
}) => {
  test.setTimeout(120_000);
  const sent: unknown[] = [];
  const decoded: unknown[] = [];
  await context.route(`${node}/**`, async (route) => {
    const request = route.request();
    switch (new URL(request.url()).pathname) {
      case "/nodeinfo":
        return route.fulfill({ json: { pubkey: "02" + "ab".repeat(32) } });
      case "/networkinfo":
        return route.fulfill({ json: { network: "regtest", height: 400 } });
      case "/decodergbinvoice":
        decoded.push(request.postDataJSON());
        return route.fulfill({
          json: {
            asset_id: asset,
            recipient_id: recipient,
            assignment: { type: "Fungible", value: amount },
            transport_endpoints: [proxy],
          },
        });
      case "/sendrgb":
        expect(request.method()).toBe("POST");
        sent.push(request.postDataJSON());
        return route.fulfill({ json: { txid } });
      default:
        return route.fulfill({ status: 404, json: { error: "Unconfigured QA endpoint" } });
    }
  });
  const wallet = await openPopup(context, extensionId);
  await new OnboardingPage(wallet).completeCreateOnboarding(TEST_CREDENTIALS.password);
  await rgbWalletCall(wallet, "CONNECT_PROTOCOL", {
    protocol: "RGB_LN",
    config: { protocol: "RGB_LN", nodeUrl: node, network: "regtest", transport: "http" },
  });
  // Connection consent is covered separately. The spending decision is always
  // made by clicking the real confirmation window, never seeded in storage.
  await wallet.evaluate(
    (origin) =>
      chrome.storage.local.set({
        webappPermissions: {
          [origin]: { origin, approvedAt: Date.now(), methods: ["sendPayment"] },
        },
      }),
    site,
  );
  await context.route(`${site}/`, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><title>RGB checkout</title><button>Pay</button><output></output>
    <script>
      document.querySelector("button").onclick = async () => {
        const output = document.querySelector("output");
        output.textContent = "pending";
        try {
          const result = await window.rgb.sendAsset({ invoice: ${JSON.stringify(invoice)}, feeRate: 4 });
          output.textContent = JSON.stringify(result);
        } catch (e) { output.textContent = e.message; }
      };
    </script>`,
    }),
  );
  const dapp = await context.newPage();
  await dapp.goto(site);
  await dapp.waitForFunction(() => Boolean(window.rgb));
  await dapp.evaluate(() => window.rgb!.enable());

  const invalid = await dapp.evaluate(async () => {
    try {
      await window.rgb!.sendAsset({ assetId: "rgb:qa", amount: -1, recipientId: "bcrt:utxob:qa" });
      return "accepted";
    } catch (error) {
      return String(error);
    }
  });
  expect(invalid).toMatch(/amount/i);
  expect(context.pages().some((p) => p.url().includes("confirmation-popup.html"))).toBe(false);
  expect(sent).toHaveLength(0);

  for (const decision of ["Deny", "Send"]) {
    const nextPage = context.waitForEvent("page");
    await dapp.getByRole("button", { name: "Pay" }).click();
    const popup = await nextPage;
    await expect(popup).toHaveURL(/confirmation-popup\.html/);
    await expect(popup.getByText("wants to send RGB assets from your wallet")).toBeVisible();
    await expect(popup.getByText("37", { exact: true })).toBeVisible();
    await expect(popup.getByText(/bcrt:utxob:.*4CgpX/)).toBeVisible();
    await expect(popup.getByText(/rgb:icfqnK9y.*brRJrzE/)).toBeVisible();
    await expect(popup.getByText(new URL(site).host, { exact: true })).toBeVisible();
    await expect(popup.getByText("4 sat/vB", { exact: true })).toBeVisible();
    await expect(dapp.locator("output")).toHaveText("pending");
    expect(sent).toHaveLength(0);
    const button = popup.getByRole("button", { name: decision, exact: true });
    await expect(button).toBeEnabled();
    await clickPopupAction(button);
    if (decision === "Deny") {
      await expect(dapp.locator("output")).toHaveText(/cancelled by user/i);
      expect(sent).toHaveLength(0);
    }
  }
  await expect(dapp.locator("output")).toHaveText(JSON.stringify({ txid }));
  expect(decoded).toEqual([{ invoice }, { invoice }]);
  expect(sent).toEqual([
    expect.objectContaining({
      fee_rate: 4,
      recipient_map: {
        [asset]: [
          {
            recipient_id: recipient,
            assignment: { type: "Fungible", value: amount },
            transport_endpoints: [proxy],
          },
        ],
      },
    }),
  ]);
});
