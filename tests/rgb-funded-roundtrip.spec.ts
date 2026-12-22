import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import { cp, mkdir, access, readFile, writeFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { LockScreenPage } from "./helpers/page-objects/lock-screen";
import { OnboardingPage } from "./helpers/page-objects/onboarding";
import { DashboardPage } from "./helpers/page-objects/dashboard";
import { WithdrawPage } from "./helpers/page-objects/withdraw";
import { DepositPage } from "./helpers/page-objects/deposit";
import {
  rgbWalletCall as call,
  uploadMutinynetRgbBackup,
  restoreMutinynetRgbBackup,
} from "./helpers/live-rgb-vss";

import type { WalletStatePayload } from "../src/lib/wallet/state";
import type { RgbRequestsView } from "../src/lib/transfers/rgb-requests";
import type {
  RgbDetailedBalance,
  RgbInvoiceData,
  RgbUnspent,
} from "../src/lib/runtime/background-api-protocol";

type Invoice = RgbInvoiceData & { invoice: string };
type Asset = { id?: string; assetId?: string; asset_id?: string; ticker?: string };
type BtcBalance = { confirmed: number; total: number };
interface Checkpoint {
  issuerMnemonic?: string;
  receiverMnemonic: string;
  issuerAddress?: string;
  fundingAttempted?: boolean;
  funding?: { txid: string };
  receiverFunded?: boolean;
  assetId?: string;
  serializationChecked?: boolean;
  receiveInvoice?: Invoice;
  returnInvoice?: Invoice;
  outboundAttempted?: boolean;
  sentToReceiver?: boolean;
  returnAttempted?: boolean;
  sentBack?: boolean;
  restored?: boolean;
}

const source = process.env.RGB_QA_SOURCE_PROFILE;
const state = path.resolve(process.env.RGB_QA_STATE || ".qa-state/rgb-funded-roundtrip");
const dist = path.resolve(process.env.RGB_TEST_DIST || "dist");
const password = "RGBRoundTrip!2026";
const backupPassword = "RGBRoundTripState!2026";
const issuerPassword = source ? process.env.EXT_PASSWORD || "MakerV2SwapTest!2026" : password;
const liveVss = process.env.E2E_ALLOW_BACKUP_SERVER === "1";
const receiverFundingSats = source ? 20_000 : 16_000;
const contexts: BrowserContext[] = [];
const protocol = "RGB_L1";
const config = {
  protocol,
  network: "mutinynet",
  indexerUrl: "https://esplora.mutinynet.kaleidoswap.com",
  transportEndpoints: ["rpcs://proxy.kaleidoswap.com/0.4/json-rpc"],
  vssEnabled: false,
};
test.use({ trace: "off", screenshot: "off", video: "off" });
test.setTimeout(45 * 60_000);
test.describe.configure({ retries: 0 });
async function launch(role: string, mnemonic?: string) {
  const profile = path.join(state, role);
  await mkdir(profile, { recursive: true, mode: 0o700 });
  for (const cache of ["Service Worker", "Code Cache", "Cache"])
    await rm(path.join(profile, "Default", cache), { recursive: true, force: true });
  const context = await chromium.launchPersistentContext(profile, {
    headless: false,
    viewport: { width: 400, height: 900 },
    args: [
      "--headless=new",
      `--disable-extensions-except=${dist}`,
      `--load-extension=${dist}`,
      "--no-sandbox",
      ...(!liveVss || role === "issuer"
        ? ["--host-resolver-rules=MAP vss.kaleidoswap.com ~NOTFOUND"]
        : []),
    ],
  });
  contexts.push(context);
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const page = await context.newPage();
  await page.goto(`chrome-extension://${worker.url().split("/")[2]}/index.html`);
  const walletPassword = role === "issuer" ? issuerPassword : password;
  const initialized = await page.evaluate(async () =>
    Boolean((await chrome.storage.local.get("password_hash")).password_hash),
  );
  if (!initialized) {
    if (!mnemonic) throw new Error(`Missing test mnemonic for new ${role} profile`);
    await new OnboardingPage(page).completeImportOnboarding(mnemonic, walletPassword);
  } else {
    const unlock = page.locator('input[type="password"]');
    const dashboard = page.getByTestId("dashboard-action-deposit");
    await unlock.or(dashboard).first().waitFor({ state: "visible", timeout: 60_000 });
    if (await unlock.isVisible()) await new LockScreenPage(page).unlock(walletPassword);
  }
  await waitUntil(
    `${role} wallet unlocked`,
    async () => {
      const snapshot = await call<WalletStatePayload>(page, "GET_WALLET_STATE");
      return ["connected", "error"].includes(snapshot.walletStatus);
    },
    180000,
  );
  const started = Date.now();
  await call(page, "CONNECT_PROTOCOL", { protocol, config });
  expect(
    await page.evaluate(
      async () => (await chrome.storage.local.get("protocols")).protocols?.rgbL1?.network,
    ),
  ).toBe("mutinynet");
  console.log(
    JSON.stringify({
      phase: "connected",
      role,
      network: "mutinynet",
      elapsedMs: Date.now() - started,
    }),
  );
  return { page, context };
}
async function sync(page: Page) {
  return call<RgbRequestsView>(page, "RGB_LIST_RECEIVE_REQUESTS", { sync: true });
}
async function waitUntil(label: string, check: () => Promise<boolean>, timeout = 480_000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await check()) {
      console.log(JSON.stringify({ phase: label, elapsedMs: Date.now() - start }));
      return;
    }
    await new Promise((r) => setTimeout(r, 8000));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
async function backup(page: Page, role: string) {
  const bytes = await call<string>(page, "RGB_BACKUP", { password: backupPassword });
  await writeFile(path.join(state, `${role}.backup`), bytes, { mode: 0o600 });
  return bytes;
}
async function sendUi(
  page: Page,
  invoice: string,
  amount: number,
  walletPassword: string,
  expectedAssetId: string,
  beforeBroadcast: () => Promise<void>,
  fixedAmount = false,
) {
  const dashboard = new DashboardPage(page);
  await dashboard.returnToDashboard(5, 30000, walletPassword);
  await new OnboardingPage(page).dismissBetaNotice();
  await dashboard.clickRefresh();
  await dashboard.clickWithdraw();
  const withdraw = new WithdrawPage(page);
  await withdraw.enterDestination(invoice);
  if (!fixedAmount) await withdraw.fillAmount(amount);
  await withdraw.clickReviewPayment(60000);
  await expect(page.getByTestId("rgb-send-review")).toBeVisible();
  await expect(
    page.getByTestId("rgb-asset-identity").getByRole("button", { name: "Copy RGB contract ID" }),
  ).toHaveText(expectedAssetId);
  await expect(page.getByTestId("rgb-sign-and-send")).toBeEnabled();
  await beforeBroadcast();
  await page.getByTestId("rgb-sign-and-send").click();
}

test("funded Mutinynet RGB receive, send, settlement and clean-profile restore", async () => {
  test.skip(process.env.RGB_FUNDED_LIVE !== "1", "explicit QA testnet opt-in");
  await mkdir(state, { recursive: true, mode: 0o700 });
  const issuerDir = path.join(state, "issuer");
  try {
    await access(issuerDir);
  } catch {
    if (source)
      await cp(source, issuerDir, {
        recursive: true,
        filter: (p) =>
          ![
            "SingletonLock",
            "SingletonCookie",
            "SingletonSocket",
            "Service Worker",
            "Code Cache",
            "Cache",
          ].includes(path.basename(p)),
      });
  }
  let saved: Checkpoint;
  try {
    saved = JSON.parse(await readFile(path.join(state, "private.json"), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    saved = {
      receiverMnemonic: generateMnemonic(wordlist),
      ...(!source && { issuerMnemonic: generateMnemonic(wordlist) }),
    };
  }
  const save = async () => {
    const checkpoint = path.join(state, "private.json");
    await writeFile(checkpoint + ".tmp", JSON.stringify(saved), { mode: 0o600 });
    await rename(checkpoint + ".tmp", checkpoint);
  };
  await save();
  try {
    const issuer = await launch("issuer", saved.issuerMnemonic);
    if (!source && !saved.funding) {
      if (!saved.issuerAddress) {
        saved.issuerAddress = (
          await call<{ address: string }>(issuer.page, "GET_RECEIVE_ADDRESS", { protocol })
        ).address;
        await save();
      }
      expect(saved.issuerAddress).toMatch(/^tb1/);
      console.log(
        JSON.stringify({
          phase: "issuer-deposit",
          network: "mutinynet",
          address: saved.issuerAddress,
          requestedSats: 42000,
        }),
      );
    }
    const receiver = await launch("receiver", saved.receiverMnemonic);
    const initial = await call<BtcBalance>(issuer.page, "GET_ONCHAIN_BALANCE", { protocol });
    console.log(JSON.stringify({ phase: "issuer-balance", confirmedSats: initial.confirmed }));
    const recvAddress = await call<{ address: string }>(receiver.page, "GET_RECEIVE_ADDRESS", {
      protocol,
    });
    expect(recvAddress.address).toMatch(/^tb1/);
    if (!saved.funding) {
      const bal = await call<BtcBalance>(receiver.page, "GET_ONCHAIN_BALANCE", { protocol });
      if (Number(bal.total) === 0) {
        await waitUntil(
          "issuer BTC confirmed",
          async () => {
            const balance = await call<BtcBalance>(issuer.page, "GET_ONCHAIN_BALANCE", {
              protocol,
            });
            return Number(balance.confirmed) >= 2 * receiverFundingSats;
          },
          15 * 60_000,
        );
        if (saved.fundingAttempted)
          throw new Error("Previous BTC funding needs reconciliation before retry");
        saved.fundingAttempted = true;
        await save();
        saved.funding = await call<{ txid: string }>(issuer.page, "SEND_BTC", {
          protocol,
          address: recvAddress.address,
          amountSat: receiverFundingSats,
          feeRate: 1,
        });
        await save();
        console.log(JSON.stringify({ phase: "receiver-funded", amountSat: receiverFundingSats }));
      }
    }
    if (!saved.receiverFunded && !saved.assetId) {
      await waitUntil("receiver BTC confirmed", async () => {
        await sync(receiver.page);
        const b = await call<RgbDetailedBalance>(receiver.page, "GET_RGB_DETAILED_BALANCE");
        return Number(b.vanilla.settled) + Number(b.colored.settled) >= receiverFundingSats;
      });
      saved.receiverFunded = true;
      await save();
    }
    for (const [role, page] of [
      ["issuer", issuer.page],
      ["receiver", receiver.page],
    ] as const) {
      const rows = await call<{ unspents: RgbUnspent[] }>(page, "LIST_RGB_UNSPENTS");
      if (!rows.unspents.some((u) => u.utxo.colorable)) {
        await call(page, "CREATE_RGB_UTXOS", { num: 3, size: 3000, feeRate: 1, upTo: true });
        console.log(JSON.stringify({ phase: "colorable-utxos-created", role }));
      }
      await backup(page, role);
    }
    await sync(issuer.page);
    if (!saved.assetId) {
      const assets = await call<Asset[]>(issuer.page, "LIST_ALL_ASSETS");
      const existing = assets.find((a) => a.ticker === "QA478");
      if (existing)
        console.log(
          JSON.stringify({ phase: "existing-issued-asset-recovered", assetId: existing.id }),
        );
      const issued =
        existing ??
        (await call<Asset>(issuer.page, "RGB_ISSUE_ASSET_INTERNAL", {
          ticker: "QA478",
          name: "RGB QA roundtrip",
          precision: 0,
          amounts: [1000],
        }));
      saved.assetId = issued.assetId ?? issued.asset_id ?? issued.id;
      expect(saved.assetId).toBeTruthy();
      await save();
      await backup(issuer.page, "issuer");
      console.log(JSON.stringify({ phase: "asset-issued", assetId: saved.assetId, supply: 1000 }));
    }
    const assetId = saved.assetId;
    if (!assetId) throw new Error("Missing issued asset ID");
    if (source && !saved.serializationChecked) {
      const issuedAssets = await call<Asset[]>(issuer.page, "LIST_ALL_ASSETS");
      if (issuedAssets.some((a) => a.ticker === "QAWIRE"))
        throw new Error(
          "QAWIRE already exists: reconcile the previous issuance response before retry",
        );
      const extra = await call<Asset>(issuer.page, "RGB_ISSUE_ASSET_INTERNAL", {
        ticker: "QAWIRE",
        name: "RGB wire QA",
        precision: 0,
        amounts: [1],
      });
      expect(typeof extra.assetId).toBe("string");
      saved.serializationChecked = true;
      await save();
      await backup(issuer.page, "issuer");
      console.log(JSON.stringify({ phase: "issuance-message-serialization-verified" }));
    }
    if (!saved.receiveInvoice) {
      saved.receiveInvoice = await call<Invoice>(receiver.page, "CREATE_RGB_INVOICE_INTERNAL", {
        witness: false,
        durationSeconds: 86400,
        minConfirmations: 1,
      });
      await save();
      await backup(receiver.page, "receiver");
    }
    const invoice = saved.receiveInvoice;
    if (!saved.sentToReceiver) {
      if (saved.outboundAttempted)
        throw new Error(
          "Previous outbound send needs reconciliation; never retry a funded send blindly",
        );
      await sendUi(issuer.page, invoice.invoice, 100, issuerPassword, assetId, async () => {
        saved.outboundAttempted = true;
        await save();
      });
      await waitUntil("outbound recorded", async () => {
        const view = await sync(receiver.page);
        await sync(issuer.page);
        return view.requests.some(
          (r) =>
            r.recipientId === (invoice.recipientId ?? invoice.recipient_id) &&
            ["incoming", "received"].includes(r.status),
        );
      });
      saved.sentToReceiver = true;
      await save();
      await backup(issuer.page, "issuer");
    }
    const balance = async (page: Page) =>
      call<{ spendable: number; available?: number }>(page, "GET_ASSET_BALANCE", {
        protocol,
        assetId,
      });
    await waitUntil("receiver asset settled", async () => {
      await sync(receiver.page);
      await sync(issuer.page);
      const b = await balance(receiver.page);
      return Number(b.spendable ?? b.available) >= (saved.sentBack ? 60 : 100);
    });
    const receiverDashboard = new DashboardPage(receiver.page);
    await receiver.page.reload();
    await receiverDashboard.returnToDashboard(8, 30000, password);
    await new OnboardingPage(receiver.page).dismissBetaNotice();
    await receiverDashboard.clickRefresh();
    await receiverDashboard.clickDeposit();
    const deposit = new DepositPage(receiver.page);
    await deposit.waitForDeposit();
    await deposit.selectNewRgbAsset();
    // Settlement remains in wallet history, but used invoices no longer appear
    // as reusable requests on the receive screen.
    const receivedView = await sync(receiver.page);
    expect(receivedView.requests).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          recipientId: invoice.recipientId ?? invoice.recipient_id,
          status: "received",
          invoice: invoice.invoice,
        }),
      ]),
    );
    await expect(receiver.page.getByRole("button", { name: /QA478.*Received/ })).toHaveCount(0);
    await expect(receiver.page.getByTestId("rgb-saved-request")).toHaveCount(0);
    await backup(receiver.page, "receiver-after-receive");
    if (!saved.returnInvoice) {
      saved.returnInvoice = await call<Invoice>(issuer.page, "CREATE_RGB_INVOICE_INTERNAL", {
        assetId: assetId,
        witness: false,
        assignment: { type: "Fungible", value: 40 },
        durationSeconds: 86400,
        minConfirmations: 1,
      });
      await save();
      await backup(issuer.page, "issuer");
    }
    const returnInvoice = saved.returnInvoice;
    if (!saved.sentBack) {
      if (saved.returnAttempted)
        throw new Error(
          "Previous return send needs reconciliation; never retry a funded send blindly",
        );
      await sendUi(
        receiver.page,
        returnInvoice.invoice,
        40,
        password,
        assetId,
        async () => {
          saved.returnAttempted = true;
          await save();
        },
        true,
      );
      await waitUntil("return transfer settled", async () => {
        await sync(issuer.page);
        await sync(receiver.page);
        return (
          Number((await balance(receiver.page)).spendable ?? 0) === 60 &&
          Number((await balance(issuer.page)).spendable ?? 0) === 940
        );
      });
      saved.sentBack = true;
      await save();
    }
    const encrypted = await backup(receiver.page, "receiver-after-send");
    await backup(issuer.page, "issuer");
    const snapshot = liveVss ? await uploadMutinynetRgbBackup(receiver.page, assetId) : undefined;
    await receiver.context.close();
    contexts.splice(contexts.indexOf(receiver.context), 1);
    const restored = await launch(`restored-${Date.now()}`, saved.receiverMnemonic);
    let cloudRestore;
    if (snapshot) {
      cloudRestore = await restoreMutinynetRgbBackup(restored.page, snapshot);
    } else {
      const before = await call<Asset[]>(restored.page, "LIST_ALL_ASSETS");
      expect(before.some((a) => a.id === assetId)).toBe(false);
      await call(restored.page, "RGB_RESTORE_BACKUP", {
        backupBase64: encrypted,
        password: backupPassword,
      });
    }
    await waitUntil("restored funded asset available", async () => {
      await sync(restored.page);
      return Number((await balance(restored.page)).spendable ?? 0) === 60;
    });
    const restoredView = await sync(restored.page);
    expect(
      restoredView.requests.some((r) => r.invoice === invoice.invoice && r.status === "received"),
    ).toBe(true);
    saved.restored = true;
    await save();
    await backup(restored.page, "restored");
    const sent = restoredView.requests.find((r) => r.invoice === invoice.invoice);
    const returned = (await sync(issuer.page)).requests.find(
      (r) => r.invoice === returnInvoice.invoice,
    );
    expect(returned?.status).toBe("received");
    expect(sent?.txid).toMatch(/^[0-9a-f]{64}$/i);
    expect(returned?.txid).toMatch(/^[0-9a-f]{64}$/i);
    const receiverSpendable = Number((await balance(restored.page)).spendable);
    const issuerSpendable = Number((await balance(issuer.page)).spendable);
    expect(receiverSpendable).toBe(60);
    expect(issuerSpendable).toBe(940);
    const report = {
      sentTxid: sent?.txid,
      returnTxid: returned?.txid,
      network: "mutinynet",
      assetId: assetId,
      issued: 1000,
      received: 100,
      returned: 40,
      receiverSpendable,
      issuerSpendable,
      restored: true,
      restoreSource: liveVss ? "VSS" : "local",
      cloudRestore,
      originalInvoiceRecovered: true,
      receiveUiVerified: true,
      sendUiVerified: true,
    };
    await writeFile(path.join(state, "report.json"), JSON.stringify(report, null, 2), {
      mode: 0o600,
    });
    console.log(JSON.stringify(report));
  } finally {
    for (const context of contexts) await context.close().catch(() => undefined);
    contexts.length = 0;
  }
});
