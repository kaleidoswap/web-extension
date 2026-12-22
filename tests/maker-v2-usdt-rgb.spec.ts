/**
 * Lightning → USDT-RGB against the DEPLOYED signet maker, paid from the
 * wallet's own external Lightning wallet (NWC) and claimed into RGB-L1.
 *
 *   MAKER_V2_LIVE=1 NWC_URI_FILE=… npx playwright test tests/maker-v2-usdt-rgb.spec.ts --grep @setup
 *   MAKER_V2_LIVE=1 SWAP_SATS=50000 npx playwright test tests/maker-v2-usdt-rgb.spec.ts --grep @swap
 *   MAKER_V2_LIVE=1 npx playwright test tests/maker-v2-usdt-rgb.spec.ts --grep @watch
 *
 * The profile persists between runs: the swap outlives one browser session.
 */
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { mkdir, readFile } from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { LockScreenPage } from './helpers/page-objects/lock-screen';
import { OnboardingPage } from './helpers/page-objects/onboarding';
import { backupServerBlockArgs } from './fixtures/extension';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');
const PROFILE = path.join(REPO, '.qa-state/maker-v2-usdt-rgb-profile');
const DIST = path.join(REPO, 'dist');
const PASSWORD = process.env.EXT_PASSWORD || 'UsdtRgbSwapTest!2026';
const MAKER_URL = 'https://maker.signet.kaleidoswap.com/v2';

test.describe.configure({ mode: 'serial' });
test.setTimeout(1_800_000);

async function launch(): Promise<{ context: BrowserContext; page: Page }> {
  await mkdir(PROFILE, { recursive: true, mode: 0o700 });
  const context = await chromium.launchPersistentContext(PROFILE, {
    headless: false,
    locale: 'en-US',
    viewport: { width: 400, height: 760 },
    args: [
      '--headless=new',
      `--disable-extensions-except=${DIST}`,
      `--load-extension=${DIST}`,
      '--disable-crash-reporter',
      '--disable-crashpad',
      '--no-sandbox',
      '--lang=en-US',
      ...backupServerBlockArgs(),
    ],
  });
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 60_000 });
  const extensionId = worker.url().split('/')[2];
  worker.on('console', (msg) => {
    const text = msg.text();
    if (/MakerV2|USDT-RGB|RGB-L1|claim|swap/i.test(text)) console.log(`[sw] ${text.slice(0, 400)}`);
  });
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await page.waitForLoadState('domcontentloaded');
  return { context, page };
}

async function unlockIfLocked(page: Page): Promise<void> {
  const lock = new LockScreenPage(page);
  await page.waitForTimeout(3000);
  if (await lock.isLocked().catch(() => false)) {
    await lock.unlock(PASSWORD);
    await page.waitForTimeout(3000);
  }
}

async function bg<T = unknown>(page: Page, action: string, data?: Record<string, unknown>): Promise<T> {
  return page.evaluate(
    ([action, data]) =>
      new Promise<unknown>((resolve) => {

        chrome.runtime.sendMessage({ action, data: data ?? {} }, (response: unknown) => {

          const err = chrome.runtime.lastError;
          resolve(err ? { __error: err.message } : response);
        });
      }),
    [action, data ?? {}] as const,
  ) as Promise<T>;
}

const live = () => test.skip(!process.env.MAKER_V2_LIVE, 'set MAKER_V2_LIVE=1 to drive the deployed maker');

test('@setup onboard on test networks, maker, NWC wallet', async () => {
  live();
  const { context, page } = await launch();
  try {
    await unlockIfLocked(page);
    const onboarding = new OnboardingPage(page);
    if (await onboarding.isOnWelcomeScreen().catch(() => false)) {
      await onboarding.completeCreateOnboarding(PASSWORD);
    }
    console.log('RGB_L1 CONNECT: ' + JSON.stringify(await bg(page, 'CONNECT_PROTOCOL', {
      protocol: 'RGB_L1',
      config: {
        protocol: 'RGB_L1',
        network: 'signet',
        indexerUrl: 'https://esplora.mutinynet.kaleidoswap.com',
        transportEndpoints: ['rpcs://proxy.iriswallet.com/0.2/json-rpc'],
      },
    })).slice(0, 300));
    console.log('MAKER: ' + JSON.stringify(await bg(page, 'MAKER_V2_SET_CONFIG', { makerUrl: MAKER_URL })));
    const uri = (await readFile(process.env.NWC_URI_FILE!, 'utf8')).trim();
    console.log('NWC: ' + JSON.stringify(await bg(page, 'LIGHTNING_NWC_CONNECT', { connectionUri: uri, switchExternalNode: true })));
    console.log('NWC BALANCE: ' + JSON.stringify(await bg(page, 'LIGHTNING_NWC_GET_BALANCE')));
    console.log('RGB_L1 BALANCE: ' + JSON.stringify(await bg(page, 'GET_ONCHAIN_BALANCE', { protocol: 'RGB_L1' })));
  } finally {
    await context.close();
  }
});

test('@swap create a Lightning → USDT-RGB swap and pay it from the NWC wallet', async () => {
  live();
  const { context, page } = await launch();
  try {
    await unlockIfLocked(page);
    const quote = await bg<Record<string, unknown>>(page, 'MAKER_V2_CREATE_REVERSE', {
      amountSats: Number(process.env.SWAP_SATS ?? 50_000),
      to: 'USDT-RGB',
    });
    console.log('QUOTE: ' + JSON.stringify(quote));
    expect(quote.__error ?? quote.error).toBeFalsy();
    const paid = await bg(page, 'MAKER_V2_PAY_REVERSE', { id: quote.id, protocol: 'EXTERNAL_LN' });
    console.log('PAY: ' + JSON.stringify(paid));
  } finally {
    await context.close();
  }
});

test('@watch keep the worker alive while the watcher claims', async () => {
  live();
  const { context, page } = await launch();
  try {
    await unlockIfLocked(page);
    let payId = process.env.PAY_SWAP_ID;
    if (process.env.CREATE_SATS) {
      const quote = await bg<Record<string, unknown>>(page, 'MAKER_V2_CREATE_REVERSE', {
        amountSats: Number(process.env.CREATE_SATS),
        to: 'USDT-RGB',
      });
      console.log('QUOTE: ' + JSON.stringify(quote).slice(0, 300));
      payId = String(quote.id);
    }
    if (payId) {
      console.log('PAY: ' + JSON.stringify(await bg(page, 'MAKER_V2_PAY_REVERSE', { id: payId, protocol: 'EXTERNAL_LN' })));
    }
    const deadline = Date.now() + Number(process.env.WATCH_MINUTES ?? 25) * 60_000;
    let last = '';
    while (Date.now() < deadline) {
      const { swaps } = await bg<{ swaps: Array<Record<string, unknown>> }>(page, 'MAKER_V2_LIST_SWAPS');
      const swap = swaps?.find((s) => s.pairId === 'BTC/USDT-RGB');
      const line = JSON.stringify({
        id: swap?.id,
        status: swap?.status,
        paying: swap?.paying,
        claimed: swap?.claimed,
        claimTxid: swap?.claimTxid,
        claimConfirmed: swap?.claimConfirmed,
        lastError: swap?.lastError,
      });
      if (line !== last) console.log('SWAP: ' + line);
      last = line;
      if (swap?.claimConfirmed) break;
      await page.waitForTimeout(20_000);
    }
    const assets = await bg(page, 'LIST_ALL_ASSETS', { protocol: 'RGB_L1' });
    console.log('RGB_L1 ASSETS: ' + JSON.stringify(assets).slice(0, 800));
  } finally {
    await context.close();
  }
});
