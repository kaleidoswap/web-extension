import type { Page } from "@playwright/test";

import { BasePage } from "./base";

export class DepositPage extends BasePage {
  constructor(page: Page) {
    super(page);
  }

  async waitForDeposit() {
    // DepositAssetSelection (kaleido-ui) renders no page-level "Deposit"
    // header text — wait for its real, stable asset-selection marker instead.
    await this.waitFor('[data-testid="deposit-asset-btc"]', 15000);
  }

  async hasBitcoinAsset() {
    return this.isVisible('[data-testid="deposit-asset-btc"]');
  }

  async hasNewAssetOption(account: "rgb" | "spark" | "arkade") {
    return this.isVisible(`[data-testid="deposit-new-asset-${account}"]`);
  }

  async selectBitcoin() {
    await this.click('[data-testid="deposit-asset-btc"]');
  }

  async chooseSparkRouteIfVisible() {
    const sparkAccountChip = this.page.locator('[data-testid="deposit-account-spark"]');
    if (await sparkAccountChip.count()) {
      await sparkAccountChip.first().click();
      await this.waitShort();
    } else if (await this.selectReceiveRoute("SPARK")) {
      await this.waitShort();
    } else {
      // Older network modal. Checked last: the route summary's label can name
      // Spark too ("Into Spark"), and clicking it only opens the sheet.
      const networkModalSpark = this.page
        .getByRole("button", { name: /Spark/i })
        .and(this.page.locator(':not([data-testid="receive-route-summary"])'));
      if (!(await networkModalSpark.count())) return false;
      await networkModalSpark.first().click();
      await this.waitShort();
      return true;
    }

    const sparkMethodChip = this.page.locator('[data-testid="deposit-method-spark"]');
    if (await sparkMethodChip.count()) {
      await sparkMethodChip.first().click();
      await this.waitShort();
    }

    return true;
  }

  /**
   * The invoice of the RGB receive request just created. The request view shows
   * it only as a QR and a copy button, so it is read from the background, the
   * same message the view uses; older builds showed it as text.
   */
  async waitForRgbInvoice(timeout = 240_000): Promise<string> {
    const legacy = this.page.locator('[data-testid="deposit-generated-address"]');
    const qr = this.page.locator('[data-testid="rgb-request-qr"]');
    await legacy.or(qr).first().waitFor({ state: "visible", timeout });
    if (
      await legacy
        .first()
        .isVisible()
        .catch(() => false)
    ) {
      return (await this.getGeneratedAddress()) ?? "";
    }
    const view = await this.page.evaluate(
      () =>
        new Promise<unknown>((resolve) =>
          chrome.runtime.sendMessage(
            { action: "RGB_LIST_RECEIVE_REQUESTS", data: { sync: false } },
            resolve,
          ),
        ),
    );
    const requests = ((view as { requests?: unknown[] } | null)?.requests ?? []) as Array<{
      invoice?: string;
      createdAt?: number;
    }>;
    const withInvoice = requests.filter((r) => typeof r.invoice === "string" && r.invoice);
    withInvoice.sort((a, b) => Number(b.createdAt ?? 0) - Number(a.createdAt ?? 0));
    return withInvoice[0]?.invoice ?? "";
  }

  async waitForGeneratedAddress(timeout = 30000) {
    await this.waitFor('[data-testid="deposit-generated-address"]', timeout);
  }

  async getGeneratedAddress() {
    // Some accounts render MORE than one address row under this testid (Arkade
    // shows both its VTXO "Arkade Address" and an "Onchain Boarding Address"),
    // so a bare locator trips Playwright strict mode. `.first()` is the
    // account's primary receive address — pushed first in deposit-execution.ts
    // (e.g. the Arkade VTXO address, not the boarding one).
    return this.page
      .locator('[data-testid="deposit-generated-address"]')
      .first()
      .getAttribute("data-address");
  }

  /**
   * The address row's own label ("BTC Address", "Liquid Address", "Spark
   * Address", ...) — both RGB-L1 and Liquid on-chain addresses render under
   * `data-network="onchain"` (deposit-execution.ts's own comment: "Liquid
   * reuses the onchain network category"), so the label is the only way to
   * tell which account an address actually came from.
   */
  async getGeneratedAddressLabel() {
    return this.page.locator('[data-testid="deposit-generated-address"] p').first().textContent();
  }

  /**
   * Open the receive-route picker and select a route by account (and optionally
   * a specific rail).
   *
   * The two chip rows this replaces ("Destination Account" / "Transfer Method")
   * are gone: one picker now presents the same matrix, enterable by method or by
   * account. Rows carry `data-account`/`data-method`, so a caller can name
   * exactly the rail it needs instead of clicking a chip and hoping the default
   * method follows.
   */
  async selectReceiveRoute(
    account: "RGB" | "RGB_L1" | "SPARK" | "ARKADE" | "LIQUID",
    method?: string,
    timeout = 20_000,
  ) {
    const summary = this.page.locator('[data-testid="receive-route-summary"]');
    if (!(await summary.count())) return false;
    if ((await summary.first().getAttribute("aria-expanded")) !== "true") {
      await summary.first().click();
    }

    // The axes carry different questions, so pick the one that can express this
    // call: naming a rail needs "by method", where rails are the grouping. "By
    // account" offers one row per destination and no rail at all, which is the
    // right axis when the caller only cares where the money lands.
    const axis = method ? "receive-axis-method" : "receive-axis-account";
    const axisTab = this.page.locator(`[data-testid="${axis}"]`);
    if (await axisTab.count()) await axisTab.first().click();

    const selector = method
      ? `[data-testid="receive-route-row"][data-account="${account}"][data-method="${method}"]`
      : `[data-testid="receive-route-row"][data-account="${account}"]`;
    const row = this.page.locator(selector).first();
    // A collapsed group hides its rows until the header is opened. Groups are
    // keyed on whichever axis is showing — the rail on "by method", the
    // destination on "by account" — so match the header on that.
    if (!(await row.isVisible().catch(() => false))) {
      const heading = (method ?? account).replace(/_/g, " ");
      const group = this.page
        .locator(`[data-testid="receive-route-group"]`)
        .filter({ hasText: new RegExp(heading, "i") });
      if (await group.count()) {
        await group.first().click();
        // A group with only one route has no rows to reveal: opening it *is*
        // the choice, and the panel closes on the spot. The click already did
        // what this call was asking for.
        if ((await summary.first().getAttribute("aria-expanded")) !== "true") return true;
      }
    }
    await row.waitFor({ state: "visible", timeout });
    if ((await row.getAttribute("data-disabled")) === "true") return false;
    await row.click();
    return true;
  }

  /**
   * On the generate-invoice (step 2) screen, switch the BTC destination
   * account/chip if a chip for it is present (e.g. "rgb" or "liquid" — the
   * Liquid chip is rate-extension-local, added alongside the shared
   * deposit-account-* convention from kaleido-ui).
   *
   * Waits for the generated address to actually CHANGE, not just for the
   * click to register — switching accounts re-derives the address
   * asynchronously, and the previous account's address stays visible in the
   * DOM the whole time. Waiting only for visibility (not for the value to
   * change) previously read Alice's stale on-chain BTC address even after
   * clicking the Liquid chip.
   */
  async chooseAccountIfVisible(account: "rgb" | "spark" | "arkade" | "liquid", timeout = 25000) {
    const ACCOUNTS = { rgb: "RGB_L1", spark: "SPARK", arkade: "ARKADE", liquid: "LIQUID" } as const;
    const chip = this.page.locator(`[data-testid="deposit-account-${account}"]`);
    // The chip row is gone; fall through to the picker when it is absent.
    if (!(await chip.count())) return this.selectReceiveRoute(ACCOUNTS[account]);

    const addressLocator = this.page.locator('[data-testid="deposit-generated-address"]');
    const before = await addressLocator
      .first()
      .getAttribute("data-address")
      .catch(() => null);

    await chip.first().click();

    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const current = await addressLocator
        .first()
        .getAttribute("data-address")
        .catch(() => null);
      if (current && current !== before) break;
      await this.page.waitForTimeout(300);
    }
    await this.waitShort();
    return true;
  }

  /**
   * On the asset-selection (step 1) screen, pick "receive a NEW RGB asset"
   * (an asset the wallet doesn't hold yet). The option may sit behind the
   * "add asset" toggle depending on whether the wallet already owns assets.
   */
  async selectNewRgbAsset() {
    const option = this.page.locator('[data-testid="deposit-new-asset-rgb"]');
    if (
      !(await option
        .first()
        .isVisible()
        .catch(() => false))
    ) {
      const addAsset = this.page.locator('[data-testid="deposit-add-asset"]');
      if (
        await addAsset
          .first()
          .isVisible()
          .catch(() => false)
      ) {
        await addAsset.first().click();
        await this.waitShort();
      }
    }
    await option.first().click();
    await this.waitShort();
  }

  /**
   * Switch the RGB on-chain receive to BLINDED (private) mode. The screen
   * defaults to Witness receive (usePrivacy=false); the kaleido-ui toggle
   * (aria-label "Toggle blinded (private) receive") flips it. Blinded spends
   * one of the wallet's colorable UTXOs as the receiving slot, so the sender
   * needs no witness data — the mature RGB receive path. Idempotent: only
   * clicks when currently on Witness ("Blinded receive" heading absent).
   * Returns true if it enabled blinded mode, false if unavailable/already on.
   */
  async enableBlindedReceive(timeout = 10000) {
    // The receive form offers the mode as two buttons, Blinded and Witness.
    const blindedMode = this.page.locator('[data-testid="rgb-receive-mode-blinded"]');
    // Receive RGB opens on the list of requests; the form is behind "New request".
    const newRequest = this.page.getByRole("button", { name: "New request" });
    if (
      !(await blindedMode
        .first()
        .isVisible()
        .catch(() => false)) &&
      (await newRequest
        .first()
        .isVisible({ timeout })
        .catch(() => false))
    ) {
      await newRequest.first().click();
    }
    if (
      await blindedMode
        .first()
        .isVisible({ timeout })
        .catch(() => false)
    ) {
      if ((await blindedMode.first().getAttribute("aria-pressed")) !== "true") {
        await blindedMode.first().click();
      }
      return (await blindedMode.first().getAttribute("aria-pressed")) === "true";
    }
    const toggle = this.page.locator('button[aria-label="Toggle blinded (private) receive"]');
    if (
      !(await toggle
        .first()
        .isVisible({ timeout })
        .catch(() => false))
    )
      return false;
    // Heading reads "Blinded receive" when already private, "Witness receive" otherwise.
    const alreadyBlinded = await this.page
      .locator("text=Blinded receive")
      .first()
      .isVisible()
      .catch(() => false);
    if (alreadyBlinded) return true;
    await toggle.first().click();
    await this.page
      .locator("text=Blinded receive")
      .first()
      .waitFor({ state: "visible", timeout: 5000 })
      .catch(() => undefined);
    await this.waitShort();
    return true;
  }

  /**
   * If the pre-generation screen is gating on colorable UTXOs, drive the
   * CreateRgbUtxosModal end-to-end: open it via the "Create Colorable UTXOs"
   * CTA, confirm with the modal's Create button (defaults: 3 × 3000 sats,
   * spends the wallet's own confirmed BTC), and wait for the modal to close
   * (creation broadcast, not confirmation — the invoice then auto-generates).
   * Returns false when no gate was shown (UTXOs already available).
   */
  async createColorableUtxosIfPrompted(timeout = 120000) {
    // The receive form names its CTA "Prepare and generate invoice"; older builds
    // said "Create Colorable UTXOs".
    const cta = this.page.locator(
      '[data-testid="rgb-receive-prepare"], button:has-text("Create Colorable UTXOs")',
    );
    if (
      !(await cta
        .first()
        .isVisible()
        .catch(() => false))
    )
      return false;
    await cta.first().click();

    // Modal's confirm button is exactly "Create" ("Creating…" while busy) —
    // :text-is avoids matching the "Create Colorable UTXOs" CTA behind it.
    // The receive flow labels it "Confirm and generate invoice".
    const create = this.page.locator(
      'button:text-is("Create"), button:has-text("Confirm and generate invoice")',
    );
    await create.first().waitFor({ state: "visible", timeout: 15000 });
    await create.first().click();
    // The label changes while it works ("Creating…", "Preparing your blinded
    // invoice…"), so wait for the modal itself to close.
    await this.page
      .locator("div.fixed.inset-0.z-50")
      .first()
      .waitFor({ state: "hidden", timeout })
      .catch(() => undefined);

    // Surface the modal's own error instead of a downstream timeout.
    const modalError = this.page.locator(".text-danger");
    if (
      await modalError
        .first()
        .isVisible()
        .catch(() => false)
    ) {
      const text = await modalError.first().textContent();
      throw new Error(`CreateRgbUtxosModal failed: ${text}`);
    }
    return true;
  }

  /**
   * Click the generate CTA on the pre-generation screen if one is showing
   * (the flow auto-generates in some paths — absent button is not an error).
   */
  async clickGenerateIfVisible() {
    // Never the "Prepare and generate invoice" CTA, which opens the UTXO modal.
    const button = this.page.locator(
      '[data-testid="rgb-receive-generate"], button:has-text("Generate"):not([data-testid="rgb-receive-prepare"])',
    );
    if (
      await button
        .first()
        .isVisible()
        .catch(() => false)
    ) {
      await button.first().click();
      await this.waitShort();
    }
  }

  /**
   * Select the node-backed RGB destination and bind its BOLT11 invoice to an
   * exact sat amount. Returns the invoice from the real generated-address row.
   */
  async createRlnLightningInvoice(amountSats: number, timeout = 60_000): Promise<string> {
    const rgbChip = this.page.locator('[data-testid="deposit-account-rgb"]');
    if (await rgbChip.count()) {
      await rgbChip.first().waitFor({ state: "visible", timeout: 20_000 });
      await rgbChip.first().click();
    } else {
      // Name the rail explicitly: RGB serves both on-chain and Lightning, and
      // this helper needs the BOLT11 one.
      await this.selectReceiveRoute("RGB", "lightning");
    }

    const invoiceRow = this.page.locator(
      '[data-testid="deposit-generated-address"][data-network="lightning"]',
    );
    await invoiceRow.first().waitFor({ state: "visible", timeout });
    const previousInvoice = await invoiceRow.first().getAttribute("data-address");

    await this.page.getByRole("button", { name: /Fixed amount/ }).click();
    const amountInput = this.page.locator("#deposit-amount");
    await amountInput.fill(String(amountSats));

    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const invoice = await invoiceRow
        .first()
        .getAttribute("data-address")
        .catch(() => null);
      if (invoice && invoice !== previousInvoice) {
        if (!/^ln/i.test(invoice)) {
          throw new Error("RLN Lightning row did not contain a BOLT11 invoice");
        }
        return invoice;
      }
      await this.page.waitForTimeout(250);
    }
    throw new Error("Timed out waiting for the amount-bound RLN Lightning invoice");
  }
}
