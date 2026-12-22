import { clearExtensionStorage, expect, openPopup, test } from "./fixtures/extension";
import { STORAGE_KEYS } from "../src/lib/runtime/storage-keys";

test.use({ extensionOffline: true });

test("pairs from a fresh welcome screen without creating local wallet credentials", async ({
  context,
  extensionId,
}) => {
  await clearExtensionStorage(context);
  const popup = await openPopup(context, extensionId);
  await popup.getByRole("button", { name: "Import Existing Wallet" }).click();
  await popup.getByTestId("import-method-phone").click();
  await popup.getByRole("button", { name: "Show pairing code" }).click();
  await expect(popup.getByText("Scan this code", { exact: false })).toBeVisible();
  await popup.reload();
  await expect(popup.getByText("Scan this code", { exact: false })).toBeVisible();
  const seedKeys = [
    STORAGE_KEYS.PASSWORD_HASH,
    STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED,
    STORAGE_KEYS.PASSKEY_CREDENTIAL,
  ];
  expect(await popup.evaluate((keys) => chrome.storage.local.get(keys), seedKeys)).toEqual({});
  await popup.getByRole("button", { name: "Go back" }).click();
  await expect(popup.getByRole("button", { name: "Create New Wallet" })).toBeVisible();
});
