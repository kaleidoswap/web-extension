import type { BrowserContext, CDPSession } from "@playwright/test";
import { test, expect, openPopup } from "./fixtures/extension";

// Real browser WebAuthn + a virtual PRF authenticator: no wallet secrets or
// provider accounts belonging to the developer are used by this test.
test("passkey creation, cold unlock, and storage-free recovery keep the same wallet", async ({
  context,
  extensionId,
}) => {
  test.setTimeout(90_000);
  const page = await openPopup(context, extensionId);
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      ctap2Version: "ctap2_1",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
      hasPrf: true,
    },
  });
  await page.getByRole("button", { name: "Create New Wallet" }).click();
  await page.getByRole("button", { name: "Create with passkey", exact: true }).click();
  // Creation shows which wallet the passkey derived before continuing.
  await expect(page.getByText("Wallet created", { exact: true })).toBeVisible({ timeout: 20_000 });
  const createdId = (await page.getByTestId("passkey-wallet-id").innerText()).trim();
  expect(createdId).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}$/);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByTestId("onboarding-accounts")).toBeVisible();
  const original = await page.evaluate(async () => {
    const stored = await chrome.storage.local.get(null);
    return {
      record: stored.passkeyCredential,
      encrypted: stored.master_mnemonic_encrypted,
      password: stored.password_hash,
    };
  });
  expect(original.record.version).toBe(2);
  expect(original.record.rpId).toBe(extensionId);
  expect(original.encrypted).toBeUndefined();
  expect(original.password).toBeUndefined();

  // Simulate an interrupted onboarding and a cold popup. Same authenticator,
  // no JS session: unlock resumes onboarding instead of generating another seed.
  await page.reload();
  await expect(page.getByRole("button", { name: "Unlock with Passkey" })).toBeVisible();
  await expect(page.getByPlaceholder("Password", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Unlock with Passkey" }).click();
  await expect(page.getByTestId("onboarding-accounts")).toBeVisible();

  // Erase extension metadata to model a clean install; retain authenticator.
  await page.evaluate(async () => {
    await chrome.storage.local.clear();
    await chrome.storage.session.clear();
  });
  await page.reload();
  await page.getByRole("button", { name: "Import Existing Wallet" }).click();
  await page.getByTestId("import-method-passkey").click();
  await page.getByRole("button", { name: "Sign in with an existing passkey" }).click();
  // Restore names the derived wallet before finishing, so a wrong passkey is visible.
  await expect(page.getByText("Wallet found", { exact: true })).toBeVisible();
  await expect(page.getByTestId("passkey-wallet-id")).toHaveText(createdId);
  await expect(
    page.getByRole("button", { name: "Not this wallet? Use another passkey" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByTestId("onboarding-accounts")).toBeVisible();
  const restored = await page.evaluate(
    async () => (await chrome.storage.local.get("passkeyCredential")).passkeyCredential,
  );
  expect(restored.fingerprint).toBe(original.record.fingerprint);
  expect(restored.credentialId).toBe(original.record.credentialId);

  // The previous unmerged test RP must not silently become a new wallet.
  await page.evaluate(async () => {
    const { passkeyCredential } = await chrome.storage.local.get("passkeyCredential");
    await chrome.storage.local.set({
      passkeyCredential: { ...passkeyCredential, rpId: "keys.kaleidoswap.com" },
    });
    await chrome.storage.session.clear();
  });
  await page.reload();
  await page.getByRole("button", { name: "Unlock with Passkey" }).click();
  await expect(page.getByText(/This test passkey uses the old shared domain/)).toBeVisible();
  const legacy = await page.evaluate(
    async () => (await chrome.storage.local.get("passkeyCredential")).passkeyCredential,
  );
  expect(legacy).toEqual({ ...restored, rpId: "keys.kaleidoswap.com" });
});

async function addAuthenticator(cdp: CDPSession, hasPrf: boolean) {
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      ctap2Version: "ctap2_1",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
      hasPrf,
    },
  });
  return authenticatorId;
}

test("a deleted pending passkey can be discarded and replaced", async ({
  context,
  extensionId,
}) => {
  test.setTimeout(90_000);
  const page = await openPopup(context, extensionId);
  // Simulate an interrupted registration: the verifying prompt is cancelled.
  await page.evaluate(() => {
    const credentials = navigator.credentials;
    const realGet = credentials.get.bind(credentials);
    let cancelNext = true;
    credentials.get = async (options) => {
      if (cancelNext) {
        cancelNext = false;
        throw new DOMException("cancelled", "NotAllowedError");
      }
      return realGet(options);
    };
  });
  const cdp = await context.newCDPSession(page);
  const authenticatorId = await addAuthenticator(cdp, true);
  await page.getByRole("button", { name: "Create New Wallet" }).click();
  await page.getByRole("button", { name: "Create with passkey", exact: true }).click();
  await expect(page.getByText(/Setup was interrupted/)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("passkey-pending-notice")).toBeVisible();

  // The user deletes that passkey from their provider, then retries.
  await cdp.send("WebAuthn.clearCredentials", { authenticatorId });
  await page.getByRole("button", { name: "Create with passkey", exact: true }).click();
  await expect(page.getByText(/discard the unfinished setup and create a new passkey/)).toBeVisible(
    {
      timeout: 20_000,
    },
  );
  await page.getByRole("button", { name: "Discard and use a new passkey" }).click();
  await expect(page.getByTestId("passkey-pending-notice")).toHaveCount(0);
  await page.getByRole("button", { name: "Create with passkey", exact: true }).click();
  await expect(page.getByText("Wallet created", { exact: true })).toBeVisible({ timeout: 20_000 });
  const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
  expect(credentials).toHaveLength(1);
});

test("a provider without PRF gets a clear message and no stored wallet", async ({
  context,
  extensionId,
}) => {
  test.setTimeout(60_000);
  const page = await openPopup(context, extensionId);
  const cdp = await context.newCDPSession(page);
  const authenticatorId = await addAuthenticator(cdp, false);
  await page.getByRole("button", { name: "Create New Wallet" }).click();
  await page.getByRole("button", { name: "Create with passkey", exact: true }).click();
  await expect(page.getByText(/does not support wallet recovery \(WebAuthn PRF\)/)).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByTestId("passkey-leftover-hint")).toBeVisible();
  const stored = await page.evaluate(() => chrome.storage.local.get(null));
  expect(stored.passkeyCredential).toBeUndefined();
  expect(stored.passkey_wallet_pending).toMatchObject({ rpId: extensionId, version: 2 });
  const credentials = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
  expect(credentials.credentials).toHaveLength(1);
  await page.getByRole("button", { name: "Discard and use a new passkey" }).click();
  // Clicking does not await the async wallet setup lock and storage removal.
  await expect
    .poll(async () =>
      page.evaluate(
        async () =>
          (await chrome.storage.local.get("passkey_wallet_pending")).passkey_wallet_pending,
      ),
    )
    .toBeUndefined();
  await expect(page.getByRole("button", { name: "Discard and use a new passkey" })).toHaveCount(0);
  // Discard is local only: another device may already rely on this credential.
  expect((await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials).toHaveLength(
    1,
  );
});

test("another extension with broad host access cannot assert the wallet RP", async () => {
  const { chromium } = await import("@playwright/test");
  const { mkdtemp, writeFile, mkdir, readFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const { createHash } = await import("node:crypto");
  const root = await mkdtemp(path.join(tmpdir(), "passkey-rp-isolation-"));
  const attacker = path.join(root, "other-extension");
  const wallet = path.resolve("dist");
  const manifest = JSON.parse(await readFile(path.join(wallet, "manifest.json"), "utf8"));
  const walletId = Array.from(
    createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest().subarray(0, 16),
  )
    .map((byte) => String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15)))
    .join("");
  let context: BrowserContext | undefined;
  try {
    await mkdir(attacker);
    await writeFile(
      path.join(attacker, "manifest.json"),
      JSON.stringify({
        manifest_version: 3,
        name: "RP isolation test",
        version: "1.0",
        host_permissions: ["<all_urls>"],
        background: { service_worker: "worker.js" },
      }),
    );
    await writeFile(
      path.join(attacker, "worker.js"),
      "chrome.runtime.onInstalled.addListener(() => {});",
    );
    await writeFile(
      path.join(attacker, "page.html"),
      "<!doctype html><title>RP isolation test</title>",
    );
    context = await chromium.launchPersistentContext(path.join(root, "profile"), {
      ...(process.env.PLAYWRIGHT_CHROMIUM_PATH
        ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
        : {}),
      headless: false,
      args: [
        "--headless=new",
        "--no-sandbox",
        `--disable-extensions-except=${wallet},${attacker}`,
        `--load-extension=${wallet},${attacker}`,
      ],
    });
    await expect
      .poll(() => context!.serviceWorkers().filter((w) => !w.url().includes(walletId)).length)
      .toBe(1);
    const worker = context.serviceWorkers().find((w) => !w.url().includes(walletId))!;
    const attackerId = new URL(worker.url()).host;
    expect(attackerId).not.toBe(walletId);
    const page = await context.newPage();
    await page.goto(`chrome-extension://${attackerId}/page.html`);
    const cdp = await context.newCDPSession(page);
    await addAuthenticator(cdp, true);
    const result = await page.evaluate(async (rpId) => {
      try {
        await navigator.credentials.get({
          publicKey: {
            rpId,
            challenge: crypto.getRandomValues(new Uint8Array(32)),
            userVerification: "required",
            timeout: 1000,
            extensions: { prf: { eval: { first: new TextEncoder().encode("Default") } } },
          } as PublicKeyCredentialRequestOptions,
        });
        return "unexpected success";
      } catch (error) {
        return (error as DOMException).name;
      }
    }, walletId);
    expect(result).toBe("SecurityError");
  } finally {
    await context?.close();
    await rm(root, { recursive: true, force: true });
  }
});
