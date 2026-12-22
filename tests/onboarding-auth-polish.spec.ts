import { expect, openPopup, test } from "./fixtures/extension";

const PUBLIC_BIP39_TEST_VECTOR =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

const RESET_WARNING =
  "Your funds can only be recovered with your recovery phrase. RGB assets also need a backup of this wallet's data, which the recovery phrase alone can't restore.";

async function expectIconAlignedWithFirstLine(
  icon: import("@playwright/test").Locator,
  text: import("@playwright/test").Locator,
) {
  const [iconBox, textBox, lineHeight] = await Promise.all([
    icon.boundingBox(),
    text.boundingBox(),
    text.evaluate((element) => Number.parseFloat(getComputedStyle(element).lineHeight)),
  ]);

  expect(iconBox).not.toBeNull();
  expect(textBox).not.toBeNull();
  expect(Math.abs(iconBox!.y + iconBox!.height / 2 - (textBox!.y + lineHeight / 2))).toBeLessThan(
    2,
  );
}

async function seedLockedPasskeyWallet(context: import("@playwright/test").BrowserContext) {
  const [background] = context.serviceWorkers();
  await background.evaluate(async () => {
    await chrome.storage.local.set({
      firstTimeSetup: true,
      password_hash: "playwright-placeholder",
      master_mnemonic_encrypted: "playwright-placeholder",
      passkeyCredential: {
        version: 1,
        credentialId: "playwright-credential",
        prfSalt: "playwright-salt",
        encryptedMnemonic: {
          iv: "playwright-iv",
          ciphertext: "playwright-ciphertext",
        },
        createdAt: 1_700_000_000_000,
        userHandle: "playwright-user",
      },
    });
  });
}

async function openLockedPasskeyPopup(
  context: import("@playwright/test").BrowserContext,
  extensionId: string,
) {
  await seedLockedPasskeyWallet(context);
  return openPopup(context, extensionId, {
    beforeGoto: async (popup) => {
      await popup.addInitScript(() => {
        const originalSendMessage = chrome.runtime.sendMessage.bind(chrome.runtime);
        chrome.runtime.sendMessage = ((message: unknown, ...args: unknown[]) => {
          const request = message as { action?: string };
          const callback = args.find(
            (argument): argument is (response: unknown) => void => typeof argument === "function",
          );
          if (request.action === "GET_WALLET_STATE") {
            queueMicrotask(() =>
              callback?.({
                walletStatus: "locked",
                protocols: {
                  spark: "unconfigured",
                  arkade: "unconfigured",
                  rgb: "unconfigured",
                  rgbL1: "unconfigured",
                  liquid: "unconfigured",
                },
                rgbConfigured: false,
                rgbL1Configured: false,
                liquidConfigured: false,
                activeProtocol: null,
              }),
            );
            return undefined;
          }
          return Reflect.apply(originalSendMessage, chrome.runtime, [message, ...args]);
        }) as typeof chrome.runtime.sendMessage;
      });
    },
  });
}

test.describe("onboarding and authentication polish", () => {
  test("import flow is numbered and bypasses recovery-phrase backup", async ({
    context,
    extensionId,
  }) => {
    const page = await openPopup(context, extensionId);
    await page.getByRole("button", { name: "Import Existing Wallet" }).click();
    await page.getByTestId("import-method-phrase").click();
    await expect(page.getByRole("tab", { name: "Page 1 of 4" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const importInformation = page.getByText(
      "Enter your 12 or 24-word recovery phrase. Your Spark, Arkade, and Nostr keys will be restored automatically.",
      { exact: true },
    );
    await expectIconAlignedWithFirstLine(
      importInformation.locator("xpath=../../*[local-name()='svg']"),
      importInformation,
    );
    await page.getByPlaceholder("word1 word2 word3 ...").fill(PUBLIC_BIP39_TEST_VECTOR);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("tab", { name: "Page 2 of 4" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    await page.getByPlaceholder("Enter password").fill("StrongPass1");
    await page.getByPlaceholder("Confirm password").fill("StrongPass1");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("banner").getByText("Add Passkey", { exact: true })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByRole("tab", { name: "Page 3 of 4" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByRole("button", { name: "Reveal" })).toHaveCount(0);
  });

  test("password visibility, common-password rejection, and mismatch feedback work", async ({
    context,
    extensionId,
  }) => {
    const page = await openPopup(context, extensionId);
    await page.getByRole("button", { name: "Create New Wallet" }).click();
    await page.getByRole("button", { name: "Use a recovery phrase and password" }).click();
    await expect(
      page.getByRole("tablist", { name: "Onboarding progress" }).getByRole("tab"),
    ).toHaveCount(4);

    const password = page.getByPlaceholder("Enter password");
    const confirmation = page.getByPlaceholder("Confirm password");
    const revealButtons = page.getByRole("button", { name: "Show password" });
    await expect(revealButtons).toHaveCount(2);
    await expect(revealButtons.first()).toHaveAttribute("aria-pressed", "false");
    await revealButtons.first().click();
    await expect(password).toHaveAttribute("type", "text");
    await expect(confirmation).toHaveAttribute("type", "password");

    await password.fill("Password1");
    await confirmation.fill("Password1");
    await expect(page.getByRole("button", { name: "Continue" })).toBeDisabled();
    await expect(page.getByText("Password strength: weak", { exact: true })).toBeVisible();
    const segments = page.getByTestId("password-strength-meter").locator(":scope > div");
    await expect(segments).toHaveCount(3);
    await expect(segments.nth(0)).toHaveClass(/bg-danger\/30/);
    await expect(segments.nth(1)).toHaveClass(/bg-white\/10/);
    await expect(segments.nth(2)).toHaveClass(/bg-white\/10/);

    await password.fill("StrongPass10");
    await expect(page.getByText("Password strength: medium", { exact: true })).toBeVisible();
    await expect(segments.nth(0)).toHaveClass(/bg-warning\/30/);
    await expect(segments.nth(1)).toHaveClass(/bg-warning\/30/);
    await expect(segments.nth(2)).toHaveClass(/bg-white\/10/);

    await password.fill("Violet-River-74!");
    await expect(page.getByText("Password strength: strong", { exact: true })).toBeVisible();
    for (const segment of await segments.all()) {
      await expect(segment).toHaveClass(/bg-success\/30/);
      await expect(segment).not.toHaveClass(/bg-primary/);
    }

    await confirmation.fill("StrongPass2");
    await expect(page.getByText("Passwords do not match", { exact: true })).toBeVisible();
  });

  test("recovery phrase requires reveal before copy and confirmation", async ({
    context,
    extensionId,
  }) => {
    const page = await openPopup(context, extensionId);
    await page.getByRole("button", { name: "Create New Wallet" }).click();
    await page.getByRole("button", { name: "Use a recovery phrase and password" }).click();
    await page.getByPlaceholder("Enter password").fill("StrongPass1");
    await page.getByPlaceholder("Confirm password").fill("StrongPass1");
    await page.getByRole("button", { name: "Continue" }).click();

    await expect(page.getByRole("tab", { name: "Page 2 of 4" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const confirmation = page.getByRole("checkbox");
    await expect(confirmation).toBeDisabled();
    await expect(page.getByRole("button", { name: "Copy to clipboard" })).toHaveCount(0);

    const reveal = page.getByRole("button", { name: "Reveal" });
    const phrase = page.locator("p.font-mono");
    const [revealBox, phraseBox] = await Promise.all([reveal.boundingBox(), phrase.boundingBox()]);
    expect(revealBox).not.toBeNull();
    expect(phraseBox).not.toBeNull();
    expect(
      Math.abs(revealBox!.x + revealBox!.width / 2 - (phraseBox!.x + phraseBox!.width / 2)),
    ).toBeLessThan(2);
    expect(
      Math.abs(revealBox!.y + revealBox!.height / 2 - (phraseBox!.y + phraseBox!.height / 2)),
    ).toBeLessThan(2);

    const controls = page.getByTestId("recovery-controls-list").locator(":scope > div");
    const controlBoxes = await controls.evaluateAll((rows) =>
      rows.map((row) => {
        const box = row.getBoundingClientRect();
        return { y: box.y, height: box.height };
      }),
    );
    const controlGaps = controlBoxes.slice(1).map((box, index) => {
      const previous = controlBoxes[index];
      return box.y - (previous.y + previous.height);
    });
    expect(Math.max(...controlGaps)).toBeLessThan(8);

    const nostrText = page.getByText(/Nostr.*dApp login & signing/, { exact: false });
    await expectIconAlignedWithFirstLine(page.getByAltText("Nostr"), nostrText);

    await reveal.click();
    await expect(page.getByRole("button", { name: "Reveal" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Hide" })).toHaveCount(0);
    // Revealed, the phrase is a numbered list of the 12 words, nothing blurred.
    await expect(page.getByTestId("recovery-secret").locator("ol > li")).toHaveCount(12);
    await expect(page.getByTestId("recovery-secret").locator(".blur-sm")).toHaveCount(0);
    await expect(confirmation).toBeEnabled();
    await expect(page.getByRole("button", { name: "Copy to clipboard" })).toBeVisible();
  });

  test("passkey and account choice follow the reviewed hierarchy", async ({
    context,
    extensionId,
  }) => {
    const page = await openPopup(context, extensionId);
    await page.getByRole("button", { name: "Create New Wallet" }).click();
    await page.getByRole("button", { name: "Use a recovery phrase and password" }).click();
    await page.getByPlaceholder("Enter password").fill("StrongPass1");
    await page.getByPlaceholder("Confirm password").fill("StrongPass1");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Reveal" }).click();
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Continue" }).click();

    await expect(
      page.getByText(
        "Keep your wallet password and recovery phrase. They are still needed for recovery.",
        { exact: true },
      ),
    ).toBeVisible();
    await page.getByRole("button", { name: "Skip for now" }).click();

    // No Nostr identity step: the seed-derived identity is created by default.
    await expect(page.getByText("Nostr Identity", { exact: true })).toHaveCount(0);
    // RGB stays on-chain by default: the step only picks the optional accounts.
    await expect(page.getByTestId("onboarding-account-bitcoin")).toContainText("Always on");
    await expect(page.getByTestId("onboarding-account-bitcoin")).toContainText(
      "Bitcoin + RGB on-chain",
    );
    await expect(page.getByRole("switch", { name: "Spark" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    const arkade = page.getByRole("switch", { name: "Arkade" });
    await expect(arkade).toHaveAttribute("aria-checked", "false");
    await expect(page.getByRole("switch", { name: "Liquid" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await expect(page.getByRole("tab", { name: "Page 4 of 4" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.setViewportSize({ width: 400, height: 800 });
    await page.screenshot({ path: ".qa-state/ux-onboarding-accounts.png" });
    await arkade.click();
    await expect(arkade).toHaveAttribute("aria-checked", "true");
  });

  test("lock screen centers password fallback and keeps reset login unadorned", async ({
    context,
    extensionId,
  }) => {
    const page = await openLockedPasskeyPopup(context, extensionId);

    const passwordFallback = page.getByRole("button", { name: "Unlock with password" });
    await expect(passwordFallback).toBeVisible({ timeout: 15_000 });
    const [buttonBox, formBox] = await Promise.all([
      passwordFallback.boundingBox(),
      passwordFallback.locator("xpath=ancestor::form").boundingBox(),
    ]);
    expect(buttonBox).not.toBeNull();
    expect(formBox).not.toBeNull();
    expect(
      Math.abs(buttonBox!.x + buttonBox!.width / 2 - (formBox!.x + formBox!.width / 2)),
    ).toBeLessThan(1);

    const reset = page.getByRole("button", { name: "Forgot password? Reset wallet" });
    await expect(reset).toBeVisible();
    await reset.click();

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Reset Wallet?" })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const metrics = await dialog.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const title = element.querySelector("h2") as HTMLElement;
      const button = Array.from(element.querySelectorAll("button")).find(
        (candidate) => candidate.textContent?.trim() === "Reset Wallet",
      ) as HTMLElement;
      const input = element.querySelector("input") as HTMLInputElement;
      return {
        left: bounds.left,
        right: window.innerWidth - bounds.right,
        titleFont: getComputedStyle(title).fontFamily,
        buttonFont: getComputedStyle(button).fontFamily,
        inputFont: getComputedStyle(input).fontFamily,
      };
    });
    expect(metrics.left).toBeGreaterThanOrEqual(16);
    expect(metrics.right).toBeGreaterThanOrEqual(16);
    expect(metrics.titleFont).toContain("Satoshi");
    expect(metrics.buttonFont).toContain("Satoshi");
    expect(metrics.inputFont).toMatch(/mono/i);
    expect(metrics.inputFont).not.toContain("Satoshi");

    await expect(dialog.getByText(RESET_WARNING, { exact: true })).toHaveClass(/text-warning/);
    const resetWallet = dialog.getByRole("button", { name: "Reset Wallet", exact: true });
    await expect(resetWallet).toBeDisabled();
    await dialog.getByPlaceholder("RESET").fill("RESET");
    await expect(resetWallet).toBeEnabled();
    await expect(resetWallet).not.toHaveClass(/danger/);
  });

  test("reset dialog warns about recovery limits and clears its confirmation on cancel", async ({
    context,
    extensionId,
  }) => {
    const page = await openLockedPasskeyPopup(context, extensionId);
    const reset = page.getByRole("button", { name: "Forgot password? Reset wallet" });
    await expect(reset).toBeVisible({ timeout: 15_000 });
    await reset.click();

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("RESET", { exact: true })).toHaveClass(/font-mono/);
    await expect(dialog.getByText("RESET", { exact: true })).toHaveClass(/text-warning/);
    const warning = dialog.getByText(RESET_WARNING, { exact: true });
    await expect(warning).toBeVisible();
    await expect(warning.locator("xpath=../../..")).toHaveClass(/bg-warning\/10/);

    const confirmation = dialog.getByPlaceholder("RESET");
    const resetWallet = dialog.getByRole("button", { name: "Reset Wallet", exact: true });
    await confirmation.fill("reset");
    await expect(resetWallet).toBeDisabled();
    await confirmation.fill("RESET");
    await expect(resetWallet).toBeEnabled();

    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Unlock with password" })).toBeVisible();

    await reset.click();
    await expect(page.getByRole("dialog").getByPlaceholder("RESET")).toHaveValue("");
    await expect(
      page.getByRole("dialog").getByRole("button", { name: "Reset Wallet", exact: true }),
    ).toBeDisabled();
  });
});
