/**
 * Live: the Mutinynet RGB faucet sends its on-chain USDT (BFA) to a fresh
 * extension wallet through a witness receive, and the popup shows it as USDT.
 * See tests/integration-e2e/README.md.
 *
 * The faucet's BFA mints are checked against a bridge stub on Ethereum Sepolia,
 * so the build under test knows that chain:
 *
 *   VITE_RGB_L1_EVM_CHAINS='{"mutinynet":{"11155111":{"rpcUrl":"https://ethereum-sepolia-rpc.publicnode.com","minMintLockBlocks":10,"maxMintLockBlocks":100000}}}'
 *
 * FAUCET_BFA_CLAIM is a command that claims for an invoice (`<cmd> <invoice> <asset id>`,
 * printing the faucet's `claim HTTP/1.1 <status>` line); FAUCET_BFA_ASSET is the asset.
 */
import { execFileSync } from "child_process";
import { writeFileSync } from "fs";
import { test, expect, openPopup } from "../fixtures/extension";
import { OnboardingPage } from "../helpers/page-objects/onboarding";
import { DashboardPage } from "../helpers/page-objects/dashboard";
import { DepositPage } from "../helpers/page-objects/deposit";
import { generateFreshMnemonic } from "./helpers/faucet";
import { TEST_PASSWORD } from "./helpers/_helpers";

const claimScript = process.env.FAUCET_BFA_CLAIM;
const assetId = process.env.FAUCET_BFA_ASSET;

test("faucet sends on-chain BFA USDT to the extension", async ({ context, extensionId }) => {
  test.skip(!claimScript || !assetId, "FAUCET_BFA_CLAIM and FAUCET_BFA_ASSET not set");
  test.setTimeout(30 * 60_000);

  const page = await openPopup(context, extensionId);
  await new OnboardingPage(page).completeImportOnboarding(generateFreshMnemonic(), TEST_PASSWORD, {
    testNetworks: true,
  });
  const dashboard = new DashboardPage(page);
  await dashboard.waitForDashboard(60_000);

  // A fresh import connects RGB on-chain on first use: until then the deposit
  // screen offers no RGB asset, so ask for an RGB Bitcoin address first.
  await dashboard.clickDeposit();
  const deposit = new DepositPage(page);
  await deposit.waitForDeposit();
  await deposit.selectBitcoin();
  let rgbConnected = false;
  for (let attempt = 0; attempt < 6 && !rgbConnected; attempt++) {
    await deposit.chooseAccountIfVisible("rgb");
    await deposit.waitForGeneratedAddress(60_000);
    rgbConnected = Boolean((await deposit.getGeneratedAddressLabel())?.includes("Bitcoin"));
    if (!rgbConnected) await page.waitForTimeout(10_000);
  }
  expect(rgbConnected, "RGB on-chain should connect").toBe(true);
  await dashboard.returnToDashboard(4, 30_000, TEST_PASSWORD);
  await dashboard.clickDeposit();
  await deposit.waitForDeposit();
  await deposit.selectNewRgbAsset();
  const newRequest = page.getByRole("button", { name: "New request" });
  if (
    await newRequest
      .first()
      .isVisible()
      .catch(() => false)
  )
    await newRequest.first().click();
  await page
    .locator('[data-testid="rgb-receive-mode-witness"]')
    .first()
    .click({ timeout: 10_000 })
    .catch(() => undefined);
  await deposit.clickGenerateIfVisible();
  const invoice = await deposit.waitForRgbInvoice(240_000);
  console.log(`[spec] invoice ${invoice.slice(0, 60)}…`);
  writeFileSync(`${test.info().outputDir}-invoice.txt`, invoice);

  const out = execFileSync(claimScript!, [invoice, assetId!], {
    encoding: "utf8",
    timeout: 600_000,
  });
  console.log(`[spec] ${out.trim()}`);
  expect(out).toMatch(/claim HTTP\/1\.1 200/);

  // Watch the receive request through the background, reopening the popup each round so a
  // blank or stale view can't hide progress.
  let status = "";
  let view = page;
  const deadline = Date.now() + 20 * 60_000;
  while (Date.now() < deadline) {
    await view.close().catch(() => undefined);
    view = await openPopup(context, extensionId);
    const res = await view
      .evaluate(
        () =>
          new Promise<unknown>((resolve) =>
            chrome.runtime.sendMessage(
              { action: "RGB_LIST_RECEIVE_REQUESTS", data: { sync: true } },
              resolve,
            ),
          ),
      )
      .catch((e) => ({ error: String(e) }));
    const reqs = ((res as { requests?: Array<Record<string, unknown>> })?.requests ?? []).map(
      ({ invoice: _invoice, ...rest }) => rest,
    );
    const line = JSON.stringify(reqs.length ? reqs : res).slice(0, 600);
    if (line !== status) console.log(`[spec] ${new Date().toISOString()} requests: ${line}`);
    status = line;
    if (/"status":"received"/.test(line)) break;
    await view.waitForTimeout(30_000);
  }
  expect(status, "the receive request should complete").toMatch(/"status":"received"/);

  // The popup lists the asset, and the USDT card counts it as USDT.
  // The popup reopens on the last screen (Receive), so go back to the dashboard first.
  const home = new DashboardPage(view);
  await home.returnToDashboard(4, 30_000, TEST_PASSWORD);
  await home.clickRefresh(5_000);
  await expect(view.getByText("Tether USD").first()).toBeVisible({ timeout: 120_000 });
  await expect(view.locator("body")).toContainText(/Tether USD\s*100\s*USDT/, { timeout: 60_000 });
  await expect(view.getByText("Receive USDT to get started")).toHaveCount(0);
});
