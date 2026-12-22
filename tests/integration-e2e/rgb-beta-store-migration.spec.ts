import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import { cp, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { openPopup } from "../fixtures/extension";
import { rgbWalletCall as call } from "../helpers/live-rgb-vss";
import { DashboardPage } from "../helpers/page-objects/dashboard";
import type { NodeTransfer } from "../../src/lib/runtime/background-api-protocol";
import { OnboardingPage } from "../helpers/page-objects/onboarding";
import type { RgbRequestsView } from "../../src/lib/transfers/rgb-requests";

const protocol = "RGB_L1";
const indexerUrl = "https://esplora.mutinynet.kaleidoswap.com";
const config = {
  protocol,
  network: "mutinynet",
  indexerUrl,
  transportEndpoints: ["rpcs://proxy.kaleidoswap.com/0.4/json-rpc"],
  vssEnabled: false,
};
const betaId = "mmldlmkphefjjbpbajnhnkbiahiabiog";

test.use({ actionTimeout: 45_000, trace: "off", screenshot: "off", video: "off" });
test.describe.configure({ retries: 0, timeout: 12 * 60_000 });

async function launch(profile: string, builds: string[]) {
  const list = builds.join(",");
  return chromium.launchPersistentContext(profile, {
    headless: false,
    viewport: { width: 440, height: 900 },
    locale: "en-US",
    args: [
      "--headless=new",
      "--no-proxy-server",
      "--disable-background-networking",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE esplora.mutinynet.kaleidoswap.com, EXCLUDE proxy.kaleidoswap.com",
      `--disable-extensions-except=${list}`,
      `--load-extension=${list}`,
    ],
  });
}

async function ids(context: BrowserContext, count: number) {
  const get = () => [
    ...new Set(
      context
        .serviceWorkers()
        .map((w) => new URL(w.url()))
        .filter((u) => u.protocol === "chrome-extension:")
        .map((u) => u.host),
    ),
  ];
  await expect.poll(get, { timeout: 30_000 }).toHaveLength(count);
  return get();
}

async function waitForRgbConnection(page: Page) {
  await expect(async () => {
    const state = await call<{ protocols: { rgbL1: string } }>(page, "GET_WALLET_STATE");
    expect(state.protocols.rgbL1).toBe("connected");
  }).toPass({ timeout: 90_000, intervals: [1_000, 2_000] });
}

async function expectMutinynet(page: Page) {
  const selected = await page.evaluate(async () => {
    const l1 = (await chrome.storage.local.get("protocols")).protocols?.rgbL1;
    return { network: l1?.network, indexer: l1?.indexerUrl, cloud: l1?.vssEnabled };
  });
  expect(selected).toEqual({ network: "mutinynet", indexer: indexerUrl, cloud: false });
}

async function setNetwork(page: Page, existingBeta = false) {
  // The UI reaches the dashboard before the background has completed its unlock.
  await expect(async () => {
    const state = await call<{ walletStatus: string }>(page, "GET_WALLET_STATE");
    expect(state.walletStatus).toMatch(/^(connected|error)$/);
  }).toPass({ timeout: 150_000, intervals: [500, 1_000, 2_000] });
  if (existingBeta) {
    // The closed 0.4.0 startup supports its persisted Mutinynet setting, while
    // its older CONNECT_PROTOCOL validator only accepts standard signet.
    await waitForRgbConnection(page);
    await call(page, "SET_ACTIVE_PROTOCOL", { protocol });
    await call(page, "RGB_L1_SET_VSS_ENABLED", { enabled: false });
  } else {
    await call(page, "CONNECT_PROTOCOL", { protocol, config });
  }
  await call(page, "SET_ACTIVE_PROTOCOL", { protocol });
  await expectMutinynet(page);
}

async function openBackupFileForm(page: Page, password: string, mode: "export" | "import") {
  await page.reload();
  const dashboard = new DashboardPage(page);
  await dashboard.returnToDashboard(6, 45_000, password);
  await new OnboardingPage(page).dismissBetaNotice();
  await dashboard.openSettings();
  const accountsToggle = page.getByTestId("settings-accounts-toggle");
  const rgbRow = page.getByTestId("settings-protocol-rgb");
  await expect(accountsToggle.or(rgbRow).first()).toBeVisible();
  if (await accountsToggle.isVisible()) await accountsToggle.click();
  // The 0.4 beta renders the RGB button inside the row; newer builds make the row a button.
  const betaButton = rgbRow.getByRole("button");
  if (await betaButton.isVisible()) await betaButton.click();
  else await rgbRow.click();
  const action = mode === "export" ? "Export backup file" : "Restore from file";
  const actionButton = page.getByRole("button", { name: action, exact: true });
  // The beta uses a dedicated backup page. Current builds use the disclosure in RGB.
  const entry = page.getByRole("button", { name: /Cloud \+ local backup|^Backup$|^Backup and recovery$/ });
  await expect(entry.or(actionButton).first()).toBeVisible();
  if (!(await actionButton.isVisible())) await entry.click();
  await expect(actionButton).toBeVisible();
  const input = page.locator(`#rgb-${mode}-pw`);
  if (!(await input.isVisible())) await actionButton.click();
  await expect(input).toBeVisible();
  const dialog = page.getByRole("dialog");
  return (await dialog.isVisible()) ? dialog.getByRole("button", { name: action, exact: true }) : actionButton;
}

async function restoreFile(page: Page, file: string, password: string, walletPassword: string) {
  const restore = await openBackupFileForm(page, walletPassword, "import");
  await page.locator("#rgb-import-pw").fill(password);
  const selected = page.waitForEvent("filechooser");
  await restore.click();
  await (await selected).setFiles(file);
  const success = page
    .getByText("Wallet state restored from the backup file.", { exact: true })
    .first();
  const failure = page.getByText("Import failed", { exact: true });
  await success.or(failure).first().waitFor({ state: "visible", timeout: 90_000 });
  expect(await success.isVisible()).toBe(true);
}

async function unlocked(page: Page, password: string) {
  const field = page.locator('input[type="password"]');
  await field.or(page.getByTestId("dashboard-action-deposit")).first().waitFor({ timeout: 50_000 });
  if (await field.isVisible()) {
    await field.fill(password);
    await page.getByRole("button", { name: "Unlock Wallet", exact: true }).click();
    await expect(page.getByTestId("dashboard-action-deposit")).toBeVisible({ timeout: 90_000 });
  }
}

async function assets(page: Page) {
  return call<{ id: string }[]>(page, "LIST_ASSETS", { protocol });
}

async function ledger(page: Page, assetId: string | null) {
  const catalog = await assets(page);
  if (assetId) expect(catalog.some((a) => a.id === assetId)).toBe(true);
  else expect(catalog.filter((asset) => asset.id !== "BTC")).toHaveLength(0);
  const balance = assetId
    ? await call<{ spendable: number }>(page, "GET_ASSET_BALANCE", {
        protocol,
        assetId,
      })
    : null;
  const { transfers: rows } = await call<{ transfers: NodeTransfer[] }>(
    page,
    "LIST_NODE_TRANSFERS",
    assetId ? { protocol, asset_id: assetId } : { protocol },
  );
  // 0.5 adds presentation fields. Compare every native field already exposed by 0.4.
  const transfers = rows
    .map(
      ({
        idx,
        status,
        kind,
        txid,
        recipient_id,
        requested_assignment,
        assignments,
        created_at,
        updated_at,
      }) => ({
        idx,
        status,
        kind,
        txid,
        recipient_id,
        requested_assignment,
        assignments,
        created_at,
        updated_at,
      }),
    )
    .sort((a, b) => (a.idx ?? 0) - (b.idx ?? 0));
  return { balance, transfers };
}

interface Fixture {
  assetId: string | null;
  recipientId: string;
  invoice: string;
}
async function makeLegacyAsset(betaPage: Page): Promise<string> {
  // Offline genesis uses an existing colorable output in the throwaway QA wallet.
  // No UTXO creation, send or broadcast forms part of this test.
  const existingAssets = new Set((await assets(betaPage)).map((a) => a.id));
  try {
    await call(betaPage, "RGB_ISSUE_ASSET_INTERNAL", {
      ticker: "MIGQA",
      name: "Migration QA",
      precision: 0,
      amounts: [41],
    });
  } catch (error) {
    // The 0.4.0 background finishes issuance but Chrome cannot serialize its BigInt response.
    // Reconcile against the beta's asset list without issuing twice.
    if (!String(error).includes("Could not serialize message")) throw error;
  }
  const created = (await assets(betaPage)).filter((a) => !existingAssets.has(a.id));
  expect(created).toHaveLength(1);
  return created[0].id;
}

async function makeLegacyRequest(betaPage: Page, assetId: string | null): Promise<Fixture> {
  const invoice = await call<{ invoice: string; recipient_id?: string; recipientId?: string }>(
    betaPage,
    "CREATE_RGB_INVOICE_INTERNAL",
    {
      ...(assetId ? { assetId, assignment: { type: "Fungible", value: 1 } } : {}),
      witness: assetId === null,
      durationSeconds: 86400,
      minConfirmations: 1,
    },
  );
  const recipientId = invoice.recipientId || invoice.recipient_id;
  if (!recipientId) throw new Error("Beta returned no recipient for its invoice");
  return { assetId, recipientId, invoice: invoice.invoice };
}
const ignoredProfileFiles = new Set([
  "SingletonLock",
  "SingletonCookie",
  "SingletonSocket",
  "Service Worker",
  "Code Cache",
  "Cache",
]);
async function copyProfile(from: string, to: string) {
  await cp(from, to, {
    recursive: true,
    filter: (p) => !ignoredProfileFiles.has(path.basename(p)),
  });
}
const requestOnly = process.env.RGB_MIGRATION_REQUEST_ONLY === "1";
const caseName = requestOnly
  ? "pending Witness requests without an RGB asset"
  : "a funded RGB asset";
test(`a closed beta can export ${caseName} into a separate Store wallet`, async () => {
  test.skip(
    process.env.RGB_MIGRATION_LIVE !== "1",
    "requires the dedicated Mutinynet QA checkpoint and both unpacked releases",
  );
  process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";
  const getPath = async (name: string) => {
    const value = process.env[name];
    if (!value) throw new Error(`Missing ${name}`);
    return realpath(value);
  };
  const funded = await getPath("RGB_MIGRATION_BETA_PROFILE");
  const beta = await getPath("RGB_MIGRATION_BETA_DIST");
  const store = await getPath("RGB_MIGRATION_STORE_DIST");
  const draftId = process.env.RGB_MIGRATION_DRAFT_ID;
  const legacyPassword = process.env.RGB_MIGRATION_FIXTURE_PASSWORD;
  if (!legacyPassword) {
    throw new Error("Set RGB_MIGRATION_FIXTURE_PASSWORD for the funded QA profile");
  }
  const walletPassword = randomBytes(18).toString("base64") + "!a9";
  const stable = process.env.RGB_MIGRATION_CHECKPOINT;
  let checkpoint: { fixture: Fixture; password: string } | undefined;
  if (stable) {
    try {
      checkpoint = JSON.parse(await readFile(path.join(stable, "metadata.json"), "utf8"));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }
  const backupPassword = checkpoint?.password ?? randomBytes(18).toString("base64");
  const root = await mkdtemp(path.join(os.tmpdir(), "ks-rgb-beta-migration-"));
  const profile = path.join(root, "migration-profile");
  const file = path.join(root, "beta-export.rgb");
  let context: BrowserContext | undefined;
  try {
    // Keep the existing beta installed. Both extension IDs coexist in this copy.
    await copyProfile(stable && checkpoint ? path.join(stable, "profile") : funded, profile);
    context = await launch(profile, [beta, store]);
    const identities = await ids(context, 2);
    expect(identities).toContain(betaId);
    const storeId = identities.find((id) => id !== betaId)!;
    if (draftId) expect(storeId).toBe(draftId);
    const betaPage = await openPopup(context, betaId);
    let target = await openPopup(context, storeId);
    expect(await betaPage.evaluate(() => chrome.runtime.getManifest().version)).toBe("0.4.0");
    expect(await target.evaluate(() => chrome.runtime.getManifest().version)).toBe("0.5.0");
    await unlocked(betaPage, legacyPassword);
    await setNetwork(betaPage, true);
    const fixture =
      checkpoint?.fixture ??
      (await makeLegacyRequest(betaPage, requestOnly ? null : await makeLegacyAsset(betaPage)));
    const { assetId, recipientId, invoice } = fixture;
    expect(recipientId.startsWith("sbc:")).toBe(true);
    expect(invoice.includes("/sbc:")).toBe(true);
    const before = await ledger(betaPage, assetId);
    expect(assetId === null).toBe(requestOnly);
    if (assetId) {
      expect(Number(before.balance?.spendable)).toBe(41);
      expect(before.transfers.some((t) => t.kind === "Issuance" && t.status === "Settled")).toBe(
        true,
      );
    }
    expect(
      before.transfers.some(
        (t) => t.recipient_id === recipientId && t.status === "WaitingCounterparty",
      ),
    ).toBe(true);
    const dashboard = new DashboardPage(betaPage);
    await dashboard.returnToDashboard(6, 45_000, legacyPassword);
    await new OnboardingPage(betaPage).dismissBetaNotice();
    await dashboard.openSettings();
    await betaPage.getByRole("button", { name: /Password, passkey, backup/ }).click();
    await betaPage.getByRole("button", { name: /Backup Wallet/ }).click();
    if (await betaPage.locator("#recovery-password").isVisible()) {
      await betaPage.locator("#recovery-password").fill(legacyPassword);
      await betaPage.getByRole("button", { name: "Decrypt Recovery Phrase" }).click();
    }
    await betaPage.getByRole("button", { name: "Tap to reveal" }).last().click();
    // Keep the QA phrase in memory; never place it on the system clipboard.
    const mnemonic = (await betaPage.locator("p.break-all").innerText()).trim();
    if (![12, 24].includes(mnemonic.split(/\s+/).length))
      throw new Error("Beta did not reveal the fixture recovery phrase");
    await betaPage.getByRole("button", { name: "Hide" }).click();
    if (stable && checkpoint) {
      await cp(path.join(stable, "beta-export.rgb"), file);
    } else {
      const exportFile = await openBackupFileForm(betaPage, legacyPassword, "export");
      await betaPage.locator("#rgb-export-pw").fill(backupPassword);
      const downloaded = betaPage.waitForEvent("download");
      await exportFile.click();
      await (await downloaded).saveAs(file);
      if (stable) {
        await context.close();
        const stage = await mkdtemp(path.join(path.dirname(stable), "private-legacy-"));
        try {
          await copyProfile(profile, path.join(stage, "profile"));
          await cp(file, path.join(stage, "beta-export.rgb"));
          await writeFile(
            path.join(stage, "metadata.json"),
            JSON.stringify({ fixture, password: backupPassword }),
            { mode: 0o600 },
          );
          await rename(stage, stable);
        } finally {
          await rm(stage, { recursive: true, force: true });
        }
        context = await launch(profile, [beta, store]);
        await ids(context, 2);
        target = await openPopup(context, storeId);
      }
    }
    const backupSha256 = createHash("sha256")
      .update(await readFile(file))
      .digest("hex");
    expect(
      await target.evaluate(async () =>
        Boolean((await chrome.storage.local.get("password_hash")).password_hash),
      ),
    ).toBe(false);
    await new OnboardingPage(target).completeImportOnboarding(mnemonic, walletPassword);
    await setNetwork(target);
    if (assetId) expect((await assets(target)).some((a) => a.id === assetId)).toBe(false);
    const empty = await call<RgbRequestsView>(target, "RGB_LIST_RECEIVE_REQUESTS", { sync: false });
    expect(empty.requests.some((r) => r.recipientId === recipientId)).toBe(false);
    await restoreFile(target, file, backupPassword, walletPassword);
    async function verify(page: Page) {
      const current = await ledger(page, assetId);
      expect(current.balance).toEqual(before.balance);
      expect(current.transfers).toEqual(before.transfers);
      const requests = await call<RgbRequestsView>(page, "RGB_LIST_RECEIVE_REQUESTS", {
        // Migration verifies the data recovered from the file. A connection to
        // the relay embedded by the old wallet is unnecessary to read that state.
        sync: false,
      });
      const request = requests.requests.find((r) => r.recipientId === recipientId);
      expect(request?.status).toBe("waiting");
      expect(request?.assetId).toBe(assetId);
      expect(request?.invoice === invoice, "the original beta invoice is available").toBe(true);
      return {
        count: requests.requests.length,
        originalInvoice: request?.invoice === invoice,
      };
    }
    const requests = await verify(target);
    await context.close();
    context = await launch(profile, [beta, store]);
    const reopened = await openPopup(context, storeId);
    await unlocked(reopened, walletPassword);
    await waitForRgbConnection(reopened);
    await expectMutinynet(reopened);
    expect(await verify(reopened)).toEqual(requests);
    if (assetId) {
      const card = await new DashboardPage(reopened).waitForAssetVisible("MIGQA", {
        timeoutMs: 45_000,
        password: walletPassword,
        settled: true,
      });
      expect(card).toMatch(/(?<![\d.])41\s*MIGQA/);
    }

    const retained = await openPopup(context, betaId);
    await unlocked(retained, legacyPassword);
    await waitForRgbConnection(retained);
    await expectMutinynet(retained);
    expect(await ledger(retained, assetId)).toEqual(before);
    console.log("migration verified", {
      betaId,
      storeId,
      assetId,
      backupSha256,
      expectedDraft: draftId ?? null,
      spendable: before.balance?.spendable ?? 0,
      transfers: before.transfers.length,
      requests,
      states: before.transfers.map((t) => [t.kind, t.status]),
    });
  } finally {
    await context?.close();
    await rm(root, { recursive: true, force: true });
  }
});
