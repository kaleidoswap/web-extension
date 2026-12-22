import { expect, test } from "./fixtures/extension";
import {
  assetCardByName,
  expectBoxesNotToOverlap,
  networkUi,
  NETWORK_TITLES,
  openDashboard,
  VIEWPORTS,
} from "./helpers/dashboard-fixture";

test.describe("Dashboard polish", () => {
  test("raster asset icons overscan their circular clip to prevent edge seams", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId, { includeUsdb: true });
    const icon = page.getByRole("img", { name: "USDB icon" });
    await expect(icon).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("USDB on Spark", { exact: true })).toHaveCount(0);
    await expect(page.getByTitle("USDB")).toBeVisible();

    const geometry = await icon.evaluate((image) => {
      const imageBox = image.getBoundingClientRect();
      const clipBox = image.parentElement!.getBoundingClientRect();
      return {
        imageWidth: imageBox.width,
        imageHeight: imageBox.height,
        clipWidth: clipBox.width,
        clipHeight: clipBox.height,
      };
    });

    expect(geometry.imageWidth).toBeGreaterThanOrEqual(geometry.clipWidth * 1.08);
    expect(geometry.imageHeight).toBeGreaterThanOrEqual(geometry.clipHeight * 1.08);
  });

  test("yield-badged tickers keep the shared right edge", async ({ context, extensionId }) => {
    const page = await openDashboard(context, extensionId, { includeUsdb: true });
    // The USDB card repeats its ticker as the asset name, so anchor on the
    // yield badge and read the metadata column it shares with the ticker.
    const yieldBadge = page.locator('[title="Yield Generating Asset"]');
    const metadataColumn = yieldBadge.locator("../..");
    const amount = metadataColumn.locator("p").first();
    const ticker = metadataColumn.locator("p").last();

    await expect(yieldBadge).toBeVisible({ timeout: 15_000 });
    await expect(amount).toHaveText("84.5");
    await expect(ticker).toHaveText("USDB");

    for (const width of [400, 360, 320]) {
      await page.setViewportSize({ width, height: 800 });
      const badgeBox = await yieldBadge.boundingBox();
      const tickerBox = await ticker.boundingBox();
      const amountBox = await amount.boundingBox();
      expect(badgeBox).not.toBeNull();
      expect(tickerBox).not.toBeNull();
      expect(amountBox).not.toBeNull();
      expect(
        Math.abs(tickerBox!.x + tickerBox!.width - (amountBox!.x + amountBox!.width)),
        `Yield ticker must share the amount right edge at ${width}px`,
      ).toBeLessThanOrEqual(1);
      expectBoxesNotToOverlap(
        badgeBox!,
        tickerBox!,
        `Yield badge must not cover ticker at ${width}px`,
      );
    }
  });

  test("restores functional network and asset selectors at compact widths", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId, { rgbMode: "rln-ready" });
    await page.getByTestId("dashboard-filters-toggle").click();
    const networkSelector = page.getByRole("button", { name: "Network", exact: true });
    const assetSelector = page.getByRole("button", { name: "Asset", exact: true });

    for (const width of [400, 360, 320]) {
      await page.setViewportSize({ width, height: 640 });
      await expect(networkSelector).toBeVisible();
      await expect(assetSelector).toBeVisible();
      expect(
        await networkSelector.evaluate((element) => element.scrollWidth <= element.clientWidth),
        `Network selector must not overflow at ${width}px`,
      ).toBe(true);
      expect(
        await assetSelector.evaluate((element) => element.scrollWidth <= element.clientWidth),
        `Asset selector must not overflow at ${width}px`,
      ).toBe(true);
    }

    await networkSelector.click();
    await page.getByRole("button", { name: "On-chain", exact: true }).click();
    await expect(networkSelector).toContainText("On-chain");
    await expect(assetCardByName(page, "Bitcoin")).toContainText("1,000 sats");
    await expect(page.getByText("RLN Asset", { exact: true })).toBeVisible();

    await networkSelector.click();
    await page.getByRole("button", { name: "All", exact: true }).click();
    await assetSelector.click();
    await page.getByRole("button", { name: "BTC", exact: true }).click();
    await expect(assetSelector).toContainText("BTC");
    await expect(assetCardByName(page, "Bitcoin")).toBeVisible();
    await expect(page.getByText("RLN Asset", { exact: true })).toHaveCount(0);
  });

  test("keeps the three dashboard actions equal and slightly shorter", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId);
    const actions = page.locator('[data-testid^="dashboard-action-"]');

    await expect(actions).toHaveCount(3);
    await expect(page.getByTestId("dashboard-action-deposit")).toHaveAccessibleName("Receive");
    await expect(page.getByTestId("dashboard-action-withdraw")).toHaveAccessibleName("Send");
    const heights = await actions.evaluateAll((buttons) =>
      buttons.map((button) => button.getBoundingClientRect().height),
    );

    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(0.5);
    for (const height of heights) {
      expect(height).toBeGreaterThanOrEqual(35);
      expect(height).toBeLessThanOrEqual(37);
    }
  });

  test("total balance chevron matches the refresh control footprint", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId);
    const refresh = page.locator('.dashboard-total-balance button[title="Refresh balances"]');
    const expand = page.getByRole("button", { name: "Expand balance breakdown" });
    const refreshBox = await refresh.boundingBox();
    const expandBox = await expand.boundingBox();
    const chevronBox = await expand.locator("svg").boundingBox();

    expect(refreshBox).not.toBeNull();
    expect(expandBox).not.toBeNull();
    expect(chevronBox).not.toBeNull();
    expect(expandBox!.width).toBe(refreshBox!.width);
    expect(expandBox!.height).toBe(refreshBox!.height);
    expect(chevronBox!.width).toBe(28);
    expect(chevronBox!.height).toBe(28);
  });

  test("pending assets use the full shared status chip before the ticker", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId);

    for (const width of [400, 360, 320]) {
      await page.setViewportSize({ width, height: 800 });
      const readyCard = assetCardByName(page, "Bitcoin");
      const pendingCard = assetCardByName(page, "Test Asset");
      const readyAmount = readyCard.getByText("3,000 sats", { exact: true });
      const readyTicker = readyCard.getByText("BTC", { exact: true });
      const statusChip = pendingCard.locator('[data-slot="status-badge"]');
      const amount = pendingCard.getByText("10", { exact: true });
      const ticker = pendingCard.getByText("TST", { exact: true });
      const metadataLine = statusChip.locator("..");

      await expect(statusChip).toBeVisible();
      await expect(statusChip).toContainText("Pending");
      await expect(statusChip).toHaveCSS("border-radius", "9999px");
      expect(
        await statusChip.evaluate((element) => getComputedStyle(element).backgroundColor),
      ).not.toBe("rgba(0, 0, 0, 0)");
      expect(
        await metadataLine.evaluate((element) =>
          Array.from(element.children).map(
            (child) => child.getAttribute("data-slot") ?? child.textContent?.trim(),
          ),
        ),
      ).toEqual(["status-badge", "·", "TST"]);

      const readyBox = await readyCard.boundingBox();
      const pendingBox = await pendingCard.boundingBox();
      const readyAmountBox = await readyAmount.boundingBox();
      const readyTickerBox = await readyTicker.boundingBox();
      const chipBox = await statusChip.boundingBox();
      const amountBox = await amount.boundingBox();
      const tickerBox = await ticker.boundingBox();
      expect(readyBox).not.toBeNull();
      expect(pendingBox).not.toBeNull();
      expect(chipBox).not.toBeNull();
      expect(chipBox!.width).toBeGreaterThanOrEqual(58);
      expect(chipBox!.height).toBeGreaterThanOrEqual(24);
      expect(Math.abs(readyBox!.height - pendingBox!.height)).toBeLessThanOrEqual(1);
      expect(
        Math.abs(
          readyTickerBox!.x + readyTickerBox!.width - (readyAmountBox!.x + readyAmountBox!.width),
        ),
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(tickerBox!.x + tickerBox!.width - (amountBox!.x + amountBox!.width)),
      ).toBeLessThanOrEqual(1);
      expectBoxesNotToOverlap(
        chipBox!,
        amountBox!,
        `Status chip must not cover amount at ${width}px`,
      );
      expectBoxesNotToOverlap(
        chipBox!,
        tickerBox!,
        `Status chip must not cover ticker at ${width}px`,
      );
    }
  });

  test("available network chips open a network-specific read-only modal", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId);
    const { logo, chip, dialog } = networkUi(page);

    for (const viewport of VIEWPORTS) {
      await test.step(viewport.name, async () => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        for (const id of ["RGB_L1", "SPARK", "ARKADE"] as const)
          await expect(chip(id)).toBeVisible();
        await expect(chip("LIQUID")).toHaveCount(0);
        const logoBox = await logo.boundingBox();
        const firstChipBox = await chip("RGB_L1").boundingBox();
        expect(logoBox).not.toBeNull();
        expect(firstChipBox).not.toBeNull();
        expect(logoBox!.x + logoBox!.width).toBeLessThanOrEqual(firstChipBox!.x);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          ),
        ).toBeLessThanOrEqual(1);

        await chip("RGB_L1").focus();
        await expect(dialog).toBeHidden();
        const summary = page.getByRole("tooltip").filter({ hasText: NETWORK_TITLES.RGB_L1 });
        await expect(summary).toBeVisible();
        await expect(chip("RGB_L1")).toHaveAttribute(
          "aria-describedby",
          (await summary.getAttribute("id")) ?? "",
        );
        const summaryBox = await summary.boundingBox();
        expect(summaryBox!.x).toBeGreaterThanOrEqual(0);
        expect(summaryBox!.x + summaryBox!.width).toBeLessThanOrEqual(viewport.width);
        await chip("RGB_L1").click();
        await expect(dialog).toBeVisible();
        await expect(dialog.getByRole("heading", { name: NETWORK_TITLES.RGB_L1 })).toBeVisible();
        await expect(dialog.getByText("Network", { exact: true })).toBeVisible();
        await expect(dialog.getByText("Status", { exact: true })).toBeVisible();
        await expect(dialog.getByText("Connection", { exact: true })).toBeHidden();
        await dialog.getByText("Advanced details", { exact: true }).click();
        await expect(dialog.getByText("Connection", { exact: true })).toBeVisible();
        await expect(dialog.getByText("In-browser rgb-lib wallet", { exact: true })).toBeVisible();
        await expect(dialog.getByText("Indexer", { exact: true })).toBeVisible();
        await expect(dialog.getByText("Esplora REST", { exact: true })).toBeVisible();
        const edit = dialog.getByTestId("account-status-edit-RGB_L1");
        await expect(edit).toHaveAccessibleName("Edit Settings");
        await expect(edit.locator("svg")).toBeVisible();
        const protocolLogo = dialog.getByTestId("account-status-protocol-logo-RGB_L1");
        const protocolMark = protocolLogo.locator("span").first();
        const protocolLogoBox = await protocolLogo.boundingBox();
        const protocolMarkBox = await protocolMark.boundingBox();
        expect(protocolLogoBox).not.toBeNull();
        expect(protocolMarkBox).not.toBeNull();
        expect(protocolLogoBox!.width).toBeGreaterThanOrEqual(60);
        expect(Math.abs(protocolLogoBox!.width - protocolLogoBox!.height)).toBeLessThanOrEqual(1);
        expect(protocolMarkBox!.width / protocolLogoBox!.width).toBeGreaterThanOrEqual(0.8);
        expect(protocolMarkBox!.height / protocolLogoBox!.height).toBeGreaterThanOrEqual(0.8);
        await expect(protocolLogo).toHaveCSS("background-color", "rgb(68, 40, 43)");
        expect(
          await edit.evaluate((element) => getComputedStyle(element).backgroundColor),
        ).not.toBe("rgba(0, 0, 0, 0)");
        await expect(dialog).not.toContainText("dashboard-secret");
        await expect(dialog).not.toContainText("nostr+walletconnect://");
        await expect(dialog).not.toContainText("example.invalid/dashboard-secret");
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
      });
    }
  });

  test("the modal edit button opens the exact network settings page and back returns home", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId);
    await page.setViewportSize({ width: 400, height: 800 });
    const { chip, dialog } = networkUi(page);
    await chip("RGB_L1").click();
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("account-status-edit-RGB_L1").click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("heading", { level: 1, name: "RGB", exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Network" })).toBeVisible();
    await page.getByRole("button", { name: "Go back" }).click();
    await expect(page.getByTestId("bottom-nav-dashboard")).toBeVisible();
  });

  test("puts network selection before connection details in touched protocol settings", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId);
    await page.setViewportSize({ width: 400, height: 800 });

    // The network picker is the first section. Arkade shows the server of the
    // network under the slider, before anything else on the page.
    for (const id of ["SPARK", "ARKADE"] as const) {
      const { chip, dialog } = networkUi(page);
      await chip(id).click();
      await dialog.getByTestId(`account-status-edit-${id}`).click();

      const main = page.getByRole("main");
      const sections = main.getByRole("heading", { level: 3 });
      await expect(sections.first()).toHaveText("Network");
      await expect(main.getByRole("radiogroup", { name: "Network" })).toBeVisible();

      if (id === "ARKADE") {
        const networkHeading = main.getByRole("heading", {
          level: 3,
          name: "Network",
          exact: true,
        });
        const connectionHeading = main.getByText("Server", { exact: true });
        await expect(connectionHeading).toBeVisible();
        const networkBox = await networkHeading.boundingBox();
        const connectionBox = await connectionHeading.boundingBox();
        expect(networkBox).not.toBeNull();
        expect(connectionBox).not.toBeNull();
        expect(networkBox!.y).toBeLessThan(connectionBox!.y);
      }

      await page.getByRole("button", { name: "Go back" }).click();
      await expect(page.getByTestId("bottom-nav-dashboard")).toBeVisible();
    }
  });

  test("routes a ready RLN summary to RGB settings before node details", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId, { rgbMode: "rln-ready" });
    await page.setViewportSize({ width: 400, height: 800 });
    await page.evaluate(() =>
      chrome.storage.local.set({
        rlnLastBackupPath: "/archives/previous-node.zip",
        rlnLastBackupAt: Date.now(),
      }),
    );
    const { chip, dialog } = networkUi(page);

    await chip("RGB").click();
    await dialog.getByTestId("account-status-edit-RGB").click();
    await expect(dialog).toBeHidden();

    await expect(page.getByRole("heading", { name: "RGB" })).toBeVisible();
    await expect(page.getByRole("button", { name: /RLN node/ })).toBeVisible();
    const backup = page.getByRole("region", { name: "Backup and recovery" });
    await expect(backup.getByTestId("rgb-backup-status")).toBeVisible();
    await expect(backup.getByTestId("rgb-backup-status")).toContainText("Unknown");
    await backup.getByRole("button").first().click();
    await expect(backup).not.toContainText("/archives/previous-node.zip");
    const createArchive = backup.getByRole("button", { name: "Create Backup File" });
    await createArchive.click();
    const archiveForm = page.getByRole("dialog", { name: "Create Backup File" });
    await expect(archiveForm.getByLabel("RGB node password")).toHaveValue("");
    await expect(archiveForm.getByLabel("Backup path")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(archiveForm).toBeHidden();
    await expect(createArchive).toBeFocused();
    await expect(backup.getByRole("switch", { name: "Automatic cloud backup" })).toHaveCount(0);
    // NWC can retain the previous HTTP URL in storage. Its archive belongs on the node.
    await page.evaluate(() => chrome.storage.local.set({ savedRgbTransport: "nwc" }));
    await expect(backup).toContainText("Manage backups on your RGB Lightning Node.");
    await expect(backup.getByRole("button", { name: "Create Backup File" })).toHaveCount(0);

    await page.getByRole("button", { name: "Go back" }).click();
    await expect(page.getByTestId("bottom-nav-dashboard")).toBeVisible();
  });

  test("RGB_L1 ignores stale RLN caches, assets, balance rows and summary entries", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId, {
      rgbMode: "l1",
      seedStaleRlnData: true,
    });
    await page.setViewportSize({ width: 400, height: 800 });

    await expect(assetCardByName(page, "Bitcoin")).toContainText("3,000 sats");
    await expect(page.getByText("Test Asset", { exact: true })).toBeVisible();
    await expect(page.getByText("Stale RLN Asset", { exact: true })).toHaveCount(0);

    const bitcoinBadges = page
      .getByText("Bitcoin", { exact: true })
      .locator("xpath=following-sibling::div[1]/*");
    await expect(bitcoinBadges).toHaveCount(2);
    // Networks show once, in the row: the asset icon carries no corner badge.
    for (const badge of await page
      .locator(".wallet-asset-list-polished [data-asset-network-badge]")
      .all()) {
      await expect(badge).toBeHidden();
    }

    // Expand the shared balance detail and prove its configured-account gate
    // cannot reintroduce an unavailable RLN row.
    await page
      .locator('.dashboard-total-balance button[title="Refresh balances"] + button')
      .click();
    await expect(page.getByText("BTC on RLN", { exact: true })).toHaveCount(0);
    await expect(page.getByText("88,000 sats", { exact: true })).toHaveCount(0);
    await expect(page.getByText("777,777 sats", { exact: true })).toHaveCount(0);

    const { chip, dialog } = networkUi(page);
    await expect(chip("RGB_L1")).toBeVisible();
    await expect(chip("RGB")).toHaveCount(0);
    await chip("RGB_L1").click();
    await expect(dialog.getByRole("heading", { name: NETWORK_TITLES.RGB_L1 })).toBeVisible();
    await expect(dialog).not.toContainText("RGB & Lightning");
    await expect(dialog).not.toContainText("Stale RLN");
  });

  test("configured RGB_LN is unavailable until the adapter's live node probe is ready", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId, {
      rgbMode: "rln-node-not-ready",
    });
    await page.setViewportSize({ width: 400, height: 800 });
    const { chip, dialog } = networkUi(page);

    await chip("RGB").click();
    await expect(dialog.getByText(NETWORK_TITLES.RGB, { exact: true })).toBeVisible();
    await expect(dialog.getByText("Unavailable", { exact: true })).toBeVisible();
    await expect(dialog.getByText("Connected", { exact: true })).toHaveCount(0);
  });

  test("keeps the wallet hierarchy compact and shows the BTC equivalent for fiat totals", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId);
    await page.setViewportSize({ width: 400, height: 800 });

    const banner = page.getByRole("banner");
    const logoLink = banner.getByRole("link", { name: "KaleidoSwap" });
    const logo = logoLink.getByRole("img", { name: "KaleidoSwap" });

    await expect(logoLink).toHaveAttribute("href", "https://kaleidoswap.com/");
    await expect(logoLink).toHaveAttribute("target", "_blank");
    await expect(logo).toBeVisible();
    // kaleido-ui's KaleidoswapLogo: the horizontal lockup, drawn inline.
    await expect(logo).toHaveAttribute("viewBox", "0 0 831 208");

    await expect(page.locator("main .h-32")).toHaveCount(0);

    const networkBadges = page
      .getByText("Bitcoin", { exact: true })
      .locator("xpath=following-sibling::div[1]/*");
    await expect(networkBadges).toHaveCount(2);
    const [firstBadge, secondBadge] = await Promise.all([
      networkBadges.nth(0).boundingBox(),
      networkBadges.nth(1).boundingBox(),
    ]);
    expect(firstBadge).not.toBeNull();
    expect(secondBadge).not.toBeNull();
    expect(secondBadge!.x).toBeLessThan(firstBadge!.x + firstBadge!.width);

    const pendingStatusChip = assetCardByName(page, "Test Asset").locator(
      '[data-slot="status-badge"]',
    );
    await expect(pendingStatusChip).toBeVisible();
    const statusChipSize = await pendingStatusChip.evaluate((element) => ({
      width: Number.parseFloat(getComputedStyle(element).width),
      height: Number.parseFloat(getComputedStyle(element).height),
    }));
    expect(statusChipSize.width).toBeGreaterThanOrEqual(58);
    expect(statusChipSize.height).toBeGreaterThanOrEqual(24);

    const totalBalance = page.locator('button[title^="Tap to switch unit"]');
    await totalBalance.click();
    await totalBalance.click();
    await expect(totalBalance).toHaveAttribute("title", /current: USD/);
    await expect(totalBalance.getByText("USD", { exact: true })).toBeVisible();
    await expect(totalBalance.getByText("0.00003 BTC", { exact: true })).toBeVisible();
    await expect(totalBalance.locator(":scope > div").first()).toHaveCSS("align-items", "center");
    await expect(totalBalance.locator(":scope > div").first()).toHaveCSS("flex-wrap", "nowrap");
  });
});
