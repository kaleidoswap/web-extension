import { createRequire } from "node:module";
import { STORAGE_KEYS } from "../src/lib/runtime/storage-keys";
import { expect, test } from "./fixtures/extension";
import { checkLegalDocuments } from "./helpers/legal-documents";
import { openSettings, settingsRgbFixture } from "./helpers/settings-fixture";

test.describe("Settings polish", () => {
  test("uses the reviewed settings hierarchy and keeps backup guidance reachable", async ({
    context,
    extensionId,
  }) => {
    const page = await openSettings(context, extensionId);
    await expect(page.getByText("Accounts", { exact: true })).toBeVisible();
    await expect(page.getByText("App", { exact: true })).toBeVisible();
    await expect(page.getByText("Preferences", { exact: true })).toHaveCount(0);
    const securityTile = page.getByRole("button", { name: /^Security/ });
    await securityTile.scrollIntoViewIfNeeded();
    await securityTile.click();
    await expect(page.getByRole("banner").getByText("Security", { exact: true })).toBeVisible();
    const backup = page.getByText("Backup Wallet", { exact: true });
    await backup.scrollIntoViewIfNeeded();
    await backup.click();
    await expect(
      page.getByRole("banner").getByText("Backup Wallet", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(/recovery phrase restores everything derived from it/i),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
  });

  test("opens accounts directly by keyboard or click and keeps RGB controls reachable on a narrow popup", async ({
    context,
    extensionId,
  }) => {
    const { name: rgbPackage, version: rgbVersion } = createRequire(import.meta.url)(
      "@utexo/rgb-lib-wasm/package.json",
    );
    const page = await openSettings(context, extensionId);
    await page.setViewportSize({ width: 320, height: 640 });
    const accounts = page.getByRole("region", { name: "Accounts" });
    const accountsToggle = accounts.getByRole("button", { name: "Accounts", exact: true });
    await expect(accountsToggle).toHaveAttribute("aria-expanded", "false");
    await expect(accounts.getByRole("button")).toHaveCount(1);
    await accountsToggle.focus();
    await accountsToggle.press("Enter");
    await expect(accountsToggle).toHaveAttribute("aria-expanded", "true");
    await expect(accounts.getByRole("button")).toHaveCount(8);
    await expect(accounts.getByRole("button").last()).toBeInViewport({ ratio: 1 });
    const heights = await accounts
      .getByRole("button")
      .evaluateAll((cards) => cards.map((card) => card.getBoundingClientRect().height));
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
    expect(Math.max(...heights)).toBeLessThanOrEqual(48);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);

    const spark = accounts.getByRole("button", { name: /Spark/ });
    await spark.focus();
    await spark.press("Enter");
    await expect(page.getByRole("heading", { level: 1, name: "Spark Settings" })).toBeVisible();
    await page.getByRole("button", { name: "Go back" }).click();
    await accountsToggle.click();
    await accounts.getByRole("button", { name: /^RGB/ }).click();
    const backup = page.getByRole("region", { name: "Backup and recovery" });
    await expect(backup).toContainText("Connect RGB in node-less mode to manage its backup.");
    await expect(backup.getByRole("switch", { name: "Automatic cloud backup" })).toHaveCount(0);
    await page.getByRole("region", { name: "Network" }).getByRole("button").first().click();
    await expect(page.getByRole("radiogroup", { name: "Network" })).toBeVisible();
    await page.getByRole("button", { name: "Validation and transport" }).click();
    await expect(page.getByText(`${rgbPackage} ${rgbVersion}`, { exact: true })).toBeVisible();
    const indexer = page.locator("dt", { hasText: "Bitcoin indexer (Esplora)" }).locator("+ dd");
    const proxies = page.locator("dt").filter({ hasText: "Consignment proxies" }).locator("+ dd");
    await expect(indexer).toContainText(/^https?:\/\//);
    await expect(proxies).toContainText(/^rpcs?:\/\//);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
  });

  test("inspects a connected RGB asset, its contract payload and configured proxy", async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(60_000);
    const page = await openSettings(context, extensionId, settingsRgbFixture);
    await page.setViewportSize({ width: 320, height: 640 });
    await page.getByTestId("settings-accounts-toggle").click();
    const rgb = page.getByTestId("settings-protocol-rgb");
    await expect(rgb).toContainText("Connected");
    await expect(rgb).toContainText("Regtest");
    await rgb.click();

    const backup = page.getByRole("region", { name: "Backup and recovery" });
    await expect(backup.getByTestId("rgb-backup-status")).toContainText("Up to date");
    await expect(backup.getByTestId("rgb-backup-status")).toContainText("v7");
    const assets = page.getByRole("region", { name: "Assets and UTXOs" });
    const network = page.getByRole("region", { name: "Network" });
    const lightning = page.getByRole("region", { name: "Lightning" });
    await network.getByRole("button").first().click();
    await expect(network.getByRole("radio", { checked: true })).toHaveText(/regtest/i);
    await expect(network.getByRole("button", { name: /RGB proxy/ })).toBeVisible();
    await expect(assets.getByRole("button", { name: "UTXOs", exact: true })).toBeVisible();
    await expect(lightning.getByRole("button", { name: /RLN node/ })).toBeVisible();
    const sectionTops = await Promise.all(
      [network, assets, backup, lightning].map((region) =>
        region.evaluate((element) => element.getBoundingClientRect().top),
      ),
    );
    expect(sectionTops).toEqual([...sectionTops].sort((first, second) => first - second));
    await backup.getByRole("button").first().click();
    const automaticBackup = backup.getByRole("switch", { name: "Automatic cloud backup" });
    await expect(automaticBackup).toBeChecked();
    await automaticBackup.click();
    await expect(backup.getByTestId("rgb-backup-status")).toContainText("Off");
    await expect(backup.getByRole("button", { name: "Run now" })).toBeDisabled();
    await automaticBackup.click();
    await expect(backup.getByTestId("rgb-backup-status")).toContainText("Up to date");
    await expect(backup.getByRole("button", { name: "Run now" })).toBeEnabled();
    await expect(backup.getByRole("button", { name: "Restore from cloud" })).toBeEnabled();
    for (const [action, label] of [
      ["Export backup file", "Export password"],
      ["Restore from file", "Import password"],
    ] as const) {
      await backup.getByRole("button", { name: action }).click();
      const dialog = page.getByRole("dialog", { name: action });
      await expect(dialog.getByLabel(label)).toHaveValue("");
      await expect(dialog.getByRole("button", { name: action })).toBeDisabled();
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await expect(dialog).toBeHidden();
    }

    const asset = assets.getByRole("button", { name: /Test credits/ });
    await expect(asset).toContainText("12.5 TCR");
    await asset.click();
    await expect(page.getByRole("button", { name: "Copy RGB contract ID" })).toContainText(
      settingsRgbFixture.contract.assetId,
    );
    await expect(page.locator("dt", { hasText: "Spendable" }).locator("+ dd")).toHaveText("12.05");
    await expect(page.locator("dt", { hasText: "Contract schema" }).locator("+ dd")).toHaveText(
      "NIA",
    );

    await page.getByText("Contract metadata (JSON)", { exact: true }).click();
    const payload = page.locator("details[open] pre");
    await expect(payload).toBeVisible();
    expect(JSON.parse(await payload.innerText())).toEqual(settingsRgbFixture.contract);
    await expect(network.getByRole("radiogroup", { name: "Network" })).toBeVisible();
    await expect(lightning.getByRole("button", { name: /RLN node/ })).toBeVisible();
    const cloud = backup.getByRole("group", { name: "Cloud backup (VSS)" });
    await expect(cloud).toContainText("Up to date");
    await expect(cloud.getByTestId("rgb-backup-version")).toHaveText("v7");
    await expect(cloud.getByTestId("rgb-backup-server")).toContainText("https://");
    await expect(cloud.getByTestId("rgb-backup-comparison")).toContainText(
      "On the serverAssets 1 · Transfers 4",
    );
    await backup.getByRole("button", { name: /^History/ }).click();
    const copies = backup.locator("#rgb-backup-history li");
    await expect(copies).toHaveCount(2);
    await expect(copies.first()).toContainText("Cloud · v7");
    await expect(copies.getByRole("button", { name: "Restore" })).toHaveCount(1);
    await expect(backup.getByRole("link", { name: /PIVSS/ })).toHaveAttribute(
      "href",
      "https://github.com/kaleidoswap/pivss",
    );
    const serverSettings = cloud.getByRole("button", { name: "VSS backup server", exact: true });
    await serverSettings.click();
    await expect(cloud.getByRole("textbox", { name: "VSS backup server" })).toBeVisible();
    await serverSettings.click();
    await network.getByRole("button", { name: /RGB proxy/ }).click();
    await expect(network.getByLabel("RGB proxy")).toHaveValue(settingsRgbFixture.proxy);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);

    for (const [link, heading] of [
      ["UTXOs", "RGB UTXOs"],
      ["Issue asset", "Issue asset"],
    ] as const) {
      await assets.getByRole("button", { name: link, exact: true }).click();
      await expect(
        page.getByRole("heading", { level: 1, name: heading, exact: true }),
      ).toBeVisible();
      await page.getByRole("button", { name: "Go back" }).click();
      await expect(page.getByRole("heading", { level: 1, name: "RGB", exact: true })).toBeVisible();
      await expect(backup.getByTestId("rgb-backup-status")).toContainText("Up to date");
    }
  });

  test("asks which copy to keep when the server holds another one", async ({
    context,
    extensionId,
  }) => {
    const page = await openSettings(context, extensionId, {
      ...settingsRgbFixture,
      backupConflict: true,
    });
    await page.getByTestId("settings-accounts-toggle").click();
    await page.getByTestId("settings-protocol-rgb").click();
    const backup = page.getByRole("region", { name: "Backup and recovery" });
    await backup.getByRole("button").first().click();
    const cloud = page.getByRole("group", { name: "Cloud backup (VSS)" });
    await expect(cloud).toContainText("Choose a copy");
    await expect(cloud.getByRole("alert")).toBeVisible();
    await expect(cloud.getByRole("button", { name: "Use server copy" })).toBeEnabled();
    await expect(cloud.getByRole("button", { name: "Run now" })).toHaveCount(0);
    await cloud.getByRole("button", { name: "Keep this wallet" }).click();
    await expect(page.getByRole("dialog")).toContainText("cannot be recovered");
  });

  test("lays out the always-open Italian RGB settings within a narrow popup", async ({
    context,
    extensionId,
  }) => {
    const page = await openSettings(context, extensionId, settingsRgbFixture);
    await page.evaluate((key) => chrome.storage.local.set({ [key]: "it" }), STORAGE_KEYS.LANGUAGE);
    await page.setViewportSize({ width: 320, height: 640 });
    await page.reload();
    await page.getByTestId("settings-accounts-toggle").click();
    await page.getByTestId("settings-protocol-rgb").click();
    const backup = page.getByRole("region", { name: "Backup e ripristino" });
    await expect(backup.getByTestId("rgb-backup-status")).toContainText("Aggiornato");
    await backup.getByRole("button").first().click();
    for (const name of ["Asset e UTXO", "Backup e ripristino"]) {
      const heading = page.getByRole("heading", { name, exact: true });
      await heading.scrollIntoViewIfNeeded();
      const { width } = (await heading.boundingBox())!;
      expect(width).toBeLessThanOrEqual(320);
    }
    for (const name of [
      "Esegui ora",
      "Ripristina dal cloud",
      "Esporta file di backup",
      "Ripristina da file",
    ]) {
      const button = backup.getByRole("button", { name, exact: true });
      await button.scrollIntoViewIfNeeded();
      await expect(button).toBeInViewport();
    }
    await expect(backup.getByTestId("rgb-backup-status")).toContainText("Aggiornato");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
  });

  test("opens the website legal documents from About", async ({ context, extensionId }) => {
    const page = await openSettings(context, extensionId);
    await page.getByRole("button", { name: /^About/ }).click();
    await checkLegalDocuments(page);
  });
  test("shows the stored Lightning Address on its row, live and truncated at popup width", async ({
    context,
    extensionId,
  }) => {
    const page = await openSettings(context, extensionId);
    await page.setViewportSize({ width: 320, height: 640 });
    const row = page.getByRole("button", { name: /^Lightning Address/ });
    await expect(row).toContainText("Claim name@kaleidoswap.me");

    const address = `${"a".repeat(48)}@kaleidoswap.me`;
    const [background] = context.serviceWorkers();
    await background.evaluate(
      ([key, lightningAddress]) =>
        chrome.storage.local.set({
          [key]: {
            name: lightningAddress.split("@")[0],
            lightningAddress,
            sparkAddress: "sp1-playwright",
            claimedAt: 1,
            access: "owner",
          },
        }),
      [STORAGE_KEYS.KALEIDOSWAP_ME_HANDLE, address] as const,
    );

    const description = row.getByText(address, { exact: true });
    await expect(description).toBeVisible();
    await expect(row).not.toContainText("Claim name@kaleidoswap.me");
    expect(
      await description.evaluate((el) => {
        const style = getComputedStyle(el);
        return { textOverflow: style.textOverflow, overflowX: style.overflowX };
      }),
    ).toEqual({ textOverflow: "ellipsis", overflowX: "hidden" });
    expect(await description.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);

    await background.evaluate(
      (key) => chrome.storage.local.remove(key),
      STORAGE_KEYS.KALEIDOSWAP_ME_HANDLE,
    );
    await expect(row).toContainText("Claim name@kaleidoswap.me");
  });
});
