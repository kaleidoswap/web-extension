import { entropyToMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { test, expect, openPopup, clearExtensionStorage } from './fixtures/extension';

const VALID_MNEMONIC =
    'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

test.describe('@smoke import wallet flow', () => {
    test.beforeEach(async ({ context }) => {
        await clearExtensionStorage(context);
    });

    test('opens the recovery phrase form and can return to welcome', async ({
        context,
        extensionId,
    }) => {
        const page = await openPopup(context, extensionId);

        await page.getByRole('button', { name: 'Import Existing Wallet' }).click();
        await page.getByTestId('import-method-phrase').click();

        await expect(page.getByText('Import Existing Wallet', { exact: true })).toBeVisible();
        await expect(page.getByPlaceholder('word1 word2 word3 ...')).toBeVisible();
        await expect(page.getByRole('button', { name: 'Continue' })).toBeDisabled();
        await expect(
            page.getByText(/Spark, Arkade, and Nostr keys will be restored automatically/i),
        ).toBeVisible();

        await page.getByRole('button', { name: 'Go back' }).click();
        await expect(page.getByTestId('import-method-passkey')).toBeVisible();
        await page.getByRole('button', { name: 'Go back' }).click();

        await expect(page.getByRole('button', { name: 'Create New Wallet' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Import Existing Wallet' })).toBeVisible();
    });

    test('rejects recovery phrases with an invalid length or checksum', async ({
        context,
        extensionId,
    }) => {
        const page = await openPopup(context, extensionId);
        await page.getByRole('button', { name: 'Import Existing Wallet' }).click();
        await page.getByTestId('import-method-phrase').click();

        const phraseInput = page.getByPlaceholder('word1 word2 word3 ...');
        await phraseInput.fill('abandon ability able');
        await page.getByRole('button', { name: 'Continue' }).click();
        const lengthError = page.getByText('Enter your 12 or 24-word recovery phrase', {
            exact: true,
        });
        await expect(lengthError).toBeVisible();

        await phraseInput.fill('abandon '.repeat(12).trim());
        await expect(lengthError).toBeHidden();
        await page.getByRole('button', { name: 'Continue' }).click();
        await expect(
            page.getByText('Invalid recovery phrase. Check the words and their order.'),
        ).toBeVisible();
        await expect(phraseInput).toBeVisible();
    });

    for (const mnemonic of [VALID_MNEMONIC, entropyToMnemonic(new Uint8Array(32), wordlist)]) {
    test(`normalizes a valid ${mnemonic.split(' ').length}-word recovery phrase before continuing to password setup`, async ({
        context,
        extensionId,
    }) => {
        const page = await openPopup(context, extensionId);
        await page.getByRole('button', { name: 'Import Existing Wallet' }).click();
        await page.getByTestId('import-method-phrase').click();

        const irregularlyFormattedMnemonic = `  ${mnemonic.toUpperCase().replaceAll(' ', '   ')}  `;
        await page.getByPlaceholder('word1 word2 word3 ...').fill(irregularlyFormattedMnemonic);
        await page.getByRole('button', { name: 'Continue' }).click();

        await expect(page.getByText('Set Password', { exact: true })).toBeVisible();
        await expect(page.getByPlaceholder('Enter password')).toBeVisible();
        await expect(page.getByPlaceholder('Confirm password')).toBeVisible();
        await expect(page.getByPlaceholder('word1 word2 word3 ...')).toBeHidden();
    });
    }
});
