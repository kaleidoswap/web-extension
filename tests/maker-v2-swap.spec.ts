/**
 * Drive the maker-rs v2 venue against the DEPLOYED signet maker.
 *
 * A spec so it can reuse `OnboardingPage`, but it owns its browser context
 * rather than taking the `extension` fixture: that fixture deletes its profile
 * on teardown, and this wallet has to survive between runs — we fund it, then
 * come back and spend from it. A wallet we fund and then delete is funds
 * thrown away.
 *
 *   MAKER_V2_LIVE=1 npx playwright test tests/maker-v2-swap.spec.ts --grep @address
 *   MAKER_V2_LIVE=1 MAKER_V2_INVOICE=lntbs… npx playwright test tests/maker-v2-swap.spec.ts --grep @swap
 *
 * `MAKER_V2_LIVE` gates both: this drives the DEPLOYED maker and spends real
 * signet coin, which the default suite (`test:e2e`, no env) must never do.
 */
import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile } from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { LockScreenPage } from "./helpers/page-objects/lock-screen";
import { OnboardingPage } from "./helpers/page-objects/onboarding";
import { backupServerBlockArgs } from "./fixtures/extension";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "..");
const PROFILE = path.join(REPO, ".qa-state/maker-v2-swap-profile");
const DIST = path.join(REPO, "dist");
const PASSWORD = process.env.EXT_PASSWORD || "MakerV2SwapTest!2026";
const MAKER_URL = "https://maker.signet.kaleidoswap.com/v2";

test.describe.configure({ mode: "serial" });
test.setTimeout(300_000);

async function launch(): Promise<{ context: BrowserContext; page: Page }> {
  await mkdir(PROFILE, { recursive: true, mode: 0o700 });
  const context = await chromium.launchPersistentContext(PROFILE, {
    headless: false, // --headless=new is passed manually; extensions need it
    locale: "en-US",
    args: [
      "--headless=new",
      `--disable-extensions-except=${DIST}`,
      `--load-extension=${DIST}`,
      "--disable-crash-reporter",
      "--disable-crashpad",
      "--no-sandbox",
      "--lang=en-US",
      ...backupServerBlockArgs(),
    ],
  });
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 60_000 });
  const extensionId = worker.url().split("/")[2];
  // Persistent Chromium profiles can retain the previous unpacked worker.
  // Reload after a build, keeping wallet storage and recovery records intact.
  if (process.env.QA_RELOAD_EXTENSION) {
    await worker.evaluate(() => chrome.runtime.reload()).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await page.waitForLoadState("domcontentloaded");
  return { context, page };
}

/**
 * Clear the lock screen if this launch landed on one.
 *
 * The profile persists the ENCRYPTED seed, not the session key, so every
 * relaunch after onboarding starts locked — and every background call that
 * needs the mnemonic answers "Unlock the wallet before …" until this runs.
 * Argon2id in a cold service worker takes seconds, which the page object
 * already waits out.
 */
async function unlockIfLocked(page: Page): Promise<boolean> {
  const lock = new LockScreenPage(page);
  await page.waitForTimeout(3000);
  if (!(await lock.isLocked().catch(() => false))) return false;
  await lock.unlock(PASSWORD);
  await page.waitForTimeout(2000);
  return true;
}

/** One background message, from a page in the extension's own origin. */
async function bg<T = unknown>(
  page: Page,
  action: string,
  data?: Record<string, unknown>,
): Promise<T> {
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

/**
 * A background call that must succeed: a transport error (`__error`) or a
 * route error (`error`) fails the test here, instead of being logged and
 * read as a pass further down.
 */
async function bgOk<T extends object>(
  page: Page,
  action: string,
  data?: Record<string, unknown>,
): Promise<T> {
  const response = await bg<T & { __error?: string; error?: string }>(page, action, data);
  expect(response?.__error, `${action}: transport error`).toBeUndefined();
  expect(response?.error, `${action}: route error`).toBeUndefined();
  return response;
}

const TXID = /^[0-9a-f]{64}$/;

/**
 * The payment hash of the invoice a stored swap pays. Funding requires it as
 * the pin on what gets funded, so a test that funds an existing swap reads it
 * from the wallet's own record.
 */
async function swapPaymentHash(page: Page, id: string): Promise<string> {
  const listed = await bgOk<{ swaps: Array<{ id: string; paymentHash?: string }> }>(
    page,
    "MAKER_V2_LIST_SWAPS",
  );
  const hash = listed.swaps.find((s) => s.id === id)?.paymentHash;
  expect(hash, `swap ${id} should carry its invoice's payment hash`).toMatch(TXID);
  return hash!;
}

/** Maker statuses that prove it has seen the lockup, in progression order. */
const SUBMARINE_LOCKUP_SEEN = [
  "transaction.mempool",
  "transaction.confirmed",
  "invoice.pending",
  "invoice.paid",
  "transaction.claim.pending",
  "transaction.claimed",
];
const SUBMARINE_FAILED = [
  "invoice.failedToPay",
  "swap.expired",
  "transaction.lockupFailed",
  "transaction.refunded",
];

/**
 * The listed swap, funded with a txid and nothing unresolved. The list is the
 * popup's view, so this is what the progress screen will render.
 */
async function expectListedAsFunded(page: Page, id: string, txid?: string) {
  const listed = await bgOk<{
    swaps: Array<{
      id: string;
      funded: boolean;
      fundedTxid?: string;
      fundingUnresolved?: boolean;
      lastError?: string;
    }>;
  }>(page, "MAKER_V2_LIST_SWAPS");
  const swap = listed.swaps.find((s) => s.id === id);
  expect(swap, `swap ${id} should be listed`).toBeTruthy();
  expect(swap?.funded, `swap ${id} should be funded: ${JSON.stringify(swap)}`).toBe(true);
  expect(swap?.fundedTxid, "the funded txid should be recorded").toMatch(TXID);
  if (txid) expect(swap?.fundedTxid).toBe(txid);
  expect(swap?.fundingUnresolved, "funding should be reconciled").not.toBe(true);
  return swap!;
}

/** Poll the maker until it has seen the lockup; a terminal failure fails at once. */
async function expectMakerSeesLockup(page: Page, id: string) {
  let last = "";
  await expect
    .poll(
      async () => {
        const status = await bgOk<{ status?: string }>(page, "MAKER_V2_SWAP_STATUS", { id });
        const summary = JSON.stringify(status);
        if (summary !== last) {
          console.log("STATUS: " + summary);
          last = summary;
        }
        const current = status.status ?? "";
        expect(SUBMARINE_FAILED, `the maker failed the swap: ${current}`).not.toContain(current);
        return current;
      },
      { timeout: 240_000, intervals: [5_000, 10_000] },
    )
    .toMatch(new RegExp(`^(${SUBMARINE_LOCKUP_SEEN.join("|")})$`));
}

test("@address onboard, configure the maker, and print the Liquid address", async () => {
  test.skip(!process.env.MAKER_V2_LIVE, "set MAKER_V2_LIVE=1 to drive the deployed maker");

  const { context, page } = await launch();
  try {
    console.log("UNLOCKED: " + (await unlockIfLocked(page)));
    const onboarding = new OnboardingPage(page);
    if (await onboarding.isOnWelcomeScreen().catch(() => false)) {
      console.log("ONBOARDING: creating a new wallet");
      await onboarding.completeCreateOnboarding(PASSWORD);
    } else {
      console.log("ONBOARDING: already done for this profile");
    }

    // This persistent QA wallet must never publish a mainnet funding address.
    for (const [protocol, network] of [
      ["RGB_L1", "signet"],
      ["LIQUID", "testnet"],
    ] as const) {
      const result = await bg<{ error?: string }>(page, "CONNECT_PROTOCOL", {
        protocol,
        config: {
          protocol,
          network,
          ...(protocol === "RGB_L1"
            ? {
                indexerUrl: "https://esplora.mutinynet.kaleidoswap.com",
                transportEndpoints: ["rpcs://proxy.iriswallet.com/0.2/json-rpc"],
              }
            : {}),
        },
      });
      expect(result.error).toBeUndefined();
    }
    const apiKey = process.env.PARTNER_API_KEY;
    const configured = await bg<{ error?: string }>(page, "MAKER_V2_SET_CONFIG", {
      makerUrl: MAKER_URL,
      ...(apiKey ? { apiKey } : {}),
    });
    expect(configured.error).toBeUndefined();
    const bitcoin = await bg<{ address?: string }>(page, "GET_RECEIVE_ADDRESS", {
      protocol: "RGB_L1",
    });
    expect(bitcoin.address).toMatch(/^tb1/);
    console.log("BITCOIN_SIGNET_ADDRESS: " + bitcoin.address);
    console.log("MAKER_V2_GET_STATE: " + JSON.stringify(await bg(page, "MAKER_V2_GET_STATE")));

    const address = await bg<{ address?: string }>(page, "GET_RECEIVE_ADDRESS", {
      protocol: "LIQUID",
    });
    expect(address.address).toMatch(/^tlq1/);
    console.log("LIQUID_ADDRESS: " + JSON.stringify(address));
    console.log(
      "LIQUID_BALANCE: " + JSON.stringify(await bg(page, "GET_BALANCE", { protocol: "LIQUID" })),
    );
  } finally {
    await context.close();
  }
});

test("@swap quote and fund a submarine swap out of L-BTC", async () => {
  test.skip(!process.env.MAKER_V2_LIVE, "set MAKER_V2_LIVE=1 to drive the deployed maker");
  const invoice = process.env.MAKER_V2_INVOICE;
  test.skip(!invoice, "set MAKER_V2_INVOICE to a BOLT11 the maker can pay");

  const { context, page } = await launch();
  try {
    console.log("UNLOCKED: " + (await unlockIfLocked(page)));
    // Force a Liquid rescan before spending. `transfer()` syncs too, but a
    // wallet that reports a zero balance takes the send-max branch — which
    // drains to a BLINDED address and fails on an explicit one, looking
    // exactly like the bug the patch fixes. Prove the balance first.
    console.log("REFRESH(LIQUID): " + JSON.stringify(await bg(page, "REFRESH_LIQUID_SNAPSHOT")));
    console.log(
      "ONCHAIN(LIQUID): " +
        JSON.stringify(await bg(page, "GET_ONCHAIN_BALANCE", { protocol: "LIQUID" })),
    );
    console.log(
      "ASSETS(LIQUID): " +
        JSON.stringify(await bg(page, "LIST_ALL_ASSETS", { protocol: "LIQUID" })).slice(0, 400),
    );
    // Every funding response is written before it is asserted on: a failed
    // assertion must never hide a lockup that did go out.
    await mkdir(PROFILE, { recursive: true });
    const receiptFile = path.join(PROFILE, "qa-live-swap-receipt.json");
    const receipt: Record<string, unknown> = await readFile(receiptFile, "utf8")
      .then(JSON.parse)
      .catch(() => ({}));
    const persist = async () =>
      writeFile(receiptFile, JSON.stringify(receipt, null, 2), { mode: 0o600 });

    // Funding an EXISTING swap skips the quote, so a retry does not need a
    // fresh invoice and does not leave another unfunded swap behind — the
    // maker refuses a second swap for a preimage hash it already has.
    const existing = process.env.MAKER_V2_SWAP_ID;
    if (existing) {
      const fund = await bg<{ id?: string; txid?: string; error?: string; __error?: string }>(
        page,
        "MAKER_V2_FUND_SUBMARINE",
        { id: existing, paymentHash: await swapPaymentHash(page, existing) },
      );
      receipt[`fund:${existing}:${Date.now()}`] = fund;
      await persist();
      console.log("FUND: " + JSON.stringify(fund));
      expect(fund.__error, "transport error").toBeUndefined();
      if (fund.error) {
        // The only acceptable refusal is "this one is already paid for". Any
        // other error is a failed funding, not a pass.
        expect(fund.error).toMatch(/already funded|already started|not reconciled/i);
      } else {
        expect(fund.id).toBe(existing);
        expect(fund.txid).toMatch(TXID);
      }
      await expectListedAsFunded(page, existing, fund.txid);
      await expectMakerSeesLockup(page, existing);
      return;
    }

    const quote = await bgOk<{ id: string; expectedAmount: number; paymentHash?: string }>(
      page,
      "MAKER_V2_QUOTE_SUBMARINE",
      { from: "L-BTC", to: "BTC", invoice },
    );
    receipt[`quote:${Date.now()}`] = quote;
    await persist();
    console.log("QUOTE: " + JSON.stringify(quote));
    expect(quote.id, "the maker should return a swap id").toBeTruthy();
    expect(quote.expectedAmount, "the maker should ask for a positive lockup").toBeGreaterThan(0);

    const fund = await bg<{
      id?: string;
      txid?: string;
      amount?: number;
      error?: string;
      __error?: string;
    }>(page, "MAKER_V2_FUND_SUBMARINE", {
      id: quote.id,
      paymentHash: quote.paymentHash ?? (await swapPaymentHash(page, quote.id)),
    });
    receipt[`fund:${quote.id}:${Date.now()}`] = fund;
    await persist();
    console.log("FUND: " + JSON.stringify(fund));
    expect(fund.__error, "transport error").toBeUndefined();
    expect(fund.error, "funding should succeed").toBeUndefined();
    expect(fund.id).toBe(quote.id);
    expect(fund.txid, "funding should return the lockup txid").toMatch(TXID);
    expect(fund.amount).toBe(quote.expectedAmount);

    await expectListedAsFunded(page, quote.id, fund.txid);
    await expectMakerSeesLockup(page, quote.id);
  } finally {
    await context.close();
  }
});

test("@funded-qa inspect funded Bitcoin and prepare own Arkade receiver", async () => {
  test.skip(!process.env.MAKER_V2_LIVE, "live QA opt-in required");
  const { context, page } = await launch();
  try {
    await unlockIfLocked(page);
    console.log(
      "BTC_BALANCE: " +
        JSON.stringify(await bg(page, "GET_ONCHAIN_BALANCE", { protocol: "RGB_L1" })),
    );
    const connected = await bg<{ error?: string }>(page, "UPDATE_PROTOCOL_NETWORK", {
      protocol: "ARKADE",
      network: "signet",
    });
    expect(connected.error).toBeUndefined();
    console.log("INTENTS_STATE: " + JSON.stringify(await bg(page, "ARK_INTENTS_GET_STATE")));
    console.log("INTENTS_CARD: " + JSON.stringify(await bg(page, "ARK_INTENTS_GET_CARD")));
    const receiptFile = path.join(PROFILE, "qa-swap-receipt.json");
    const saved = await readFile(receiptFile, "utf8")
      .then(JSON.parse)
      .catch(() => null);
    if (!saved) {
      const received = await bg<{ rfqId?: string; invoice?: string; error?: string }>(
        page,
        "ARK_INTENTS_QUOTE_RECEIVE",
        { amountSats: 20000 },
      );
      expect(received.error).toBeUndefined();
      expect(received.rfqId).toBeTruthy();
      await writeFile(receiptFile, JSON.stringify({ receive: received }, null, 2), { mode: 0o600 });
      console.log("RECEIVE_PREPARED: " + JSON.stringify({ id: received.rfqId }));
    }
    console.log(
      "ARKADE_BALANCE: " +
        JSON.stringify(await bg(page, "GET_ONCHAIN_BALANCE", { protocol: "ARKADE" })),
    );
  } finally {
    await context.close();
  }
});

test("@settle-qa Bitcoin submarine pays the local LDK node", async () => {
  test.skip(!process.env.MAKER_V2_LIVE, "live QA opt-in required");
  test.setTimeout(900_000);
  const { context, page } = await launch();
  const receiptFile = path.join(PROFILE, "qa-swap-receipt.json");
  try {
    await unlockIfLocked(page);
    const receipt = JSON.parse(await readFile(receiptFile, "utf8"));
    if (!receipt.submarine) {
      const receiver = JSON.parse(
        await readFile(path.join(REPO, ".qa-state/ldk-qa-invoice.json"), "utf8"),
      );
      receipt.receiver = { kind: "ldk", paymentHash: receiver.paymentHash };
      const quote = await bg<{ id?: string; expectedAmount?: number; error?: string }>(
        page,
        "MAKER_V2_QUOTE_SUBMARINE",
        {
          from: "BTC",
          to: "BTC",
          invoice: receiver.invoice,
        },
      );
      expect(quote.error).toBeUndefined();
      expect(quote.id).toBeTruthy();
      expect(quote.expectedAmount).toBeLessThanOrEqual(30000);
      receipt.submarine = quote;
      await writeFile(receiptFile, JSON.stringify(receipt, null, 2), { mode: 0o600 });
      console.log(
        "SUBMARINE_PREPARED: " +
          JSON.stringify({ id: quote.id, expectedAmount: quote.expectedAmount }),
      );
    }
    const listed = await bg<{ swaps: Array<{ id: string; funded: boolean; fundedTxid?: string }> }>(
      page,
      "MAKER_V2_LIST_SWAPS",
    );
    const existing = listed.swaps.find((s) => s.id === receipt.submarine.id);
    if (!existing?.funded && !existing?.fundedTxid && !receipt.funding) {
      const funded = await bg<{ error?: string }>(page, "MAKER_V2_FUND_SUBMARINE", {
        id: receipt.submarine.id,
        paymentHash: await swapPaymentHash(page, receipt.submarine.id),
      });
      // Persist the response even on failure: never silently make a second payment.
      receipt.funding = funded;
      await writeFile(receiptFile, JSON.stringify(receipt, null, 2), { mode: 0o600 });
      console.log("FUNDING: " + JSON.stringify(funded));
      expect(funded.error).toBeUndefined();
    }
    let last = "";
    await expect
      .poll(
        async () => {
          const status = await bg<{ status?: string }>(page, "MAKER_V2_SWAP_STATUS", {
            id: receipt.submarine.id,
          });
          const summary = JSON.stringify({ maker: status });
          if (summary !== last) {
            console.log("SETTLEMENT: " + summary);
            last = summary;
          }
          receipt.latest = { maker: status };
          await writeFile(receiptFile, JSON.stringify(receipt, null, 2), { mode: 0o600 });
          return ["invoice.paid", "transaction.claimed", "transaction.claim.pending"].includes(
            status.status ?? "",
          );
        },
        { timeout: 780_000, intervals: [10000] },
      )
      .toBe(true);
    console.log(
      "FINAL_ARKADE_BALANCE: " +
        JSON.stringify(await bg(page, "GET_ONCHAIN_BALANCE", { protocol: "ARKADE" })),
    );
    console.log(
      "FINAL_BTC_BALANCE: " +
        JSON.stringify(await bg(page, "GET_ONCHAIN_BALANCE", { protocol: "RGB_L1" })),
    );
  } finally {
    await context.close();
  }
});

test("@ark-receive-qa LDK pays into the extension's Arkade wallet", async () => {
  test.skip(
    !process.env.MAKER_V2_LIVE || !process.env.LDK_QA_HELPER,
    "live QA and local LDK helper required",
  );
  test.setTimeout(900_000);
  const { context, page } = await launch();
  const receiptFile = path.join(PROFILE, "qa-swap-receipt.json");
  try {
    await unlockIfLocked(page);
    const receipt = JSON.parse(await readFile(receiptFile, "utf8"));
    if (!receipt.arkReceive) {
      const quote = await bg<{
        rfqId?: string;
        payAmountSats?: number;
        expectedAmountSats?: number;
        error?: string;
      }>(page, "ARK_INTENTS_QUOTE_RECEIVE", { amountSats: 15000 });
      expect(quote.error).toBeUndefined();
      expect(quote.rfqId).toBeTruthy();
      expect(quote.payAmountSats).toBeLessThanOrEqual(16000);
      receipt.arkReceive = quote;
      await writeFile(receiptFile, JSON.stringify(receipt, null, 2), { mode: 0o600 });
      console.log(
        "ARK_RECEIVE_QUOTE: " +
          JSON.stringify({
            id: quote.rfqId,
            pay: quote.payAmountSats,
            receive: quote.expectedAmountSats,
          }),
      );
    }
    if (!receipt.arkPaymentStarted) {
      await writeFile(
        path.join(REPO, ".qa-state/ldk-qa-pay.json"),
        JSON.stringify(receipt.arkReceive),
        { mode: 0o600 },
      );
      receipt.arkPaymentStarted = true;
      await writeFile(receiptFile, JSON.stringify(receipt, null, 2), { mode: 0o600 });
      const result = await promisify(execFile)(
        process.execPath,
        [process.env.LDK_QA_HELPER!, "pay"],
        { cwd: REPO },
      );
      console.log("LDK_PAYMENT_STARTED: " + result.stdout.trim());
    }
    let last = "";
    await expect
      .poll(
        async () => {
          await bg(page, "ARK_INTENTS_RECONCILE");
          const { swaps } = await bg<{
            swaps: Array<{
              id: string;
              phase: string;
              resolvedTxid?: string;
              failureReason?: string;
              managerState?: string;
            }>;
          }>(page, "ARK_INTENTS_LIST_SWAPS");
          const swap = swaps.find((s) => s.id === receipt.arkReceive.rfqId);
          if (!last) {
            console.log(
              "CURRENT_INTENTS_STATE: " + JSON.stringify(await bg(page, "ARK_INTENTS_GET_STATE")),
            );
            console.log(
              "INTENTS_VISIBLE_IDS: " +
                JSON.stringify(swaps.map((s) => ({ id: s.id, phase: s.phase }))),
            );
            console.log(
              "INTENTS_STORAGE_KEYS: " +
                JSON.stringify(
                  await page.evaluate(async () =>
                    Object.keys(await chrome.storage.local.get(null)).filter((k) =>
                      k.startsWith("arkade:intents:"),
                    ),
                  ),
                ),
            );
          }
          const view = swap && {
            id: swap.id,
            phase: swap.phase,
            txid: swap.resolvedTxid,
            reason: swap.failureReason,
            managerState: swap.managerState,
          };
          const text = JSON.stringify(view ?? null);
          if (text !== last) {
            console.log("ARK_RECEIVE_STATUS: " + text);
            last = text;
          }
          receipt.arkReceiveStatus = view;
          await writeFile(receiptFile, JSON.stringify(receipt, null, 2), { mode: 0o600 });
          return swap?.phase;
        },
        { timeout: 780000, intervals: [10000] },
      )
      .toBe("settled");
    const balance = await bg<{ total: number }>(page, "GET_ONCHAIN_BALANCE", {
      protocol: "ARKADE",
    });
    console.log("ARK_RECEIVED_BALANCE: " + JSON.stringify(balance));
    expect(balance.total).toBeGreaterThanOrEqual(15000);
  } finally {
    await context.close();
  }
});

test("@refund-qa cancelled LDK hold invoice refunds the Bitcoin lockup", async () => {
  test.skip(
    !process.env.MAKER_V2_LIVE || !process.env.LDK_QA_HELPER,
    "live QA and local LDK helper required",
  );
  test.setTimeout(900_000);
  const { context, page } = await launch();
  const receiptFile = path.join(PROFILE, "qa-refund-receipt.json");
  try {
    await unlockIfLocked(page);
    const receipt = await readFile(receiptFile, "utf8")
      .then(JSON.parse)
      .catch(() => ({}));
    const save = () => writeFile(receiptFile, JSON.stringify(receipt, null, 2), { mode: 0o600 });
    if (!receipt.quote) {
      const hold = JSON.parse(
        await readFile(path.join(REPO, ".qa-state/ldk-qa-hold.json"), "utf8"),
      );
      const quote = await bg<{ id?: string; expectedAmount?: number; error?: string }>(
        page,
        "MAKER_V2_QUOTE_SUBMARINE",
        { from: "BTC", to: "BTC", invoice: hold.invoice },
      );
      expect(quote.error).toBeUndefined();
      expect(quote.id).toBeTruthy();
      expect(quote.expectedAmount).toBeLessThanOrEqual(12000);
      receipt.quote = quote;
      receipt.paymentHash = hold.paymentHash;
      await save();
      console.log(
        "REFUND_TEST_QUOTE: " + JSON.stringify({ id: quote.id, amount: quote.expectedAmount }),
      );
    }
    if (!receipt.funding) {
      const funding = await bg<{ error?: string }>(page, "MAKER_V2_FUND_SUBMARINE", {
        id: receipt.quote.id,
        paymentHash: await swapPaymentHash(page, receipt.quote.id),
      });
      receipt.funding = funding;
      await save();
      console.log("REFUND_TEST_FUNDING: " + JSON.stringify(funding));
      expect(funding.error).toBeUndefined();
    }
    if (!receipt.invoiceFailed) {
      await expect
        .poll(
          async () => {
            const state = await bg<{ events?: Array<{ kind: string }> }>(
              page,
              "MAKER_V2_SWAP_STATUS",
              { id: receipt.quote.id },
            );
            return state.events?.some((e) => e.kind === "payment_attempted");
          },
          { timeout: 240000, intervals: [10000] },
        )
        .toBe(true);
      const result = await promisify(execFile)(
        process.execPath,
        [process.env.LDK_QA_HELPER!, "fail-hold"],
        { cwd: REPO },
      );
      receipt.invoiceFailed = true;
      await save();
      console.log("HOLD_CANCELLED: " + result.stdout.trim());
    }
    let last = "";
    await expect
      .poll(
        async () => {
          const outcome = await bg<{ state?: string; txid?: string; error?: string }>(
            page,
            "MAKER_V2_REFUND_SUBMARINE",
            { id: receipt.quote.id },
          );
          const text = JSON.stringify(outcome);
          if (text !== last) {
            console.log("REFUND_OUTCOME: " + text);
            last = text;
          }
          receipt.refund = outcome;
          await save();
          return outcome.state;
        },
        { timeout: 540000, intervals: [15000] },
      )
      .toBe("confirmed");
    console.log(
      "REFUND_FINAL_BALANCE: " +
        JSON.stringify(await bg(page, "GET_ONCHAIN_BALANCE", { protocol: "RGB_L1" })),
    );
  } finally {
    await context.close();
  }
});

test("@ark-send-qa extension Arkade wallet pays local LDK", async () => {
  test.skip(!process.env.MAKER_V2_LIVE, "live QA opt-in required");
  test.setTimeout(900000);
  const { context, page } = await launch();
  const receiptFile = path.join(PROFILE, "qa-ark-send-receipt.json");
  try {
    await unlockIfLocked(page);
    const receipt = await readFile(receiptFile, "utf8")
      .then(JSON.parse)
      .catch(() => ({}));
    const save = () => writeFile(receiptFile, JSON.stringify(receipt, null, 2), { mode: 0o600 });
    if (!receipt.quote) {
      const { invoice, paymentHash } = JSON.parse(
        await readFile(path.join(REPO, ".qa-state/ldk-qa-send-invoice.json"), "utf8"),
      );
      const quote = await bg<{
        rfqId?: string;
        fundAmountSats?: number;
        invoiceAmountSats?: number;
        error?: string;
      }>(page, "ARK_INTENTS_QUOTE_SEND", { invoice });
      expect(quote.error).toBeUndefined();
      expect(quote.rfqId).toBeTruthy();
      expect(quote.fundAmountSats).toBeLessThanOrEqual(11000);
      receipt.quote = quote;
      receipt.paymentHash = paymentHash;
      await save();
      console.log(
        "ARK_SEND_QUOTE: " +
          JSON.stringify({
            id: quote.rfqId,
            debit: quote.fundAmountSats,
            receive: quote.invoiceAmountSats,
          }),
      );
    }
    if (!receipt.funding) {
      const funded = await bg<{ error?: string }>(page, "ARK_INTENTS_FUND_SEND", {
        rfqId: receipt.quote.rfqId,
      });
      receipt.funding = funded;
      await save();
      console.log("ARK_SEND_FUNDED: " + JSON.stringify(funded));
      expect(funded.error).toBeUndefined();
    }
    let last = "";
    await expect
      .poll(
        async () => {
          await bg(page, "ARK_INTENTS_RECONCILE");
          const { swaps } = await bg<{
            swaps: Array<{
              id: string;
              phase: string;
              resolvedTxid?: string;
              failureReason?: string;
            }>;
          }>(page, "ARK_INTENTS_LIST_SWAPS");
          const record = swaps.find((s) => s.id === receipt.quote.rfqId);
          receipt.latest = record && {
            id: record.id,
            phase: record.phase,
            txid: record.resolvedTxid,
            reason: record.failureReason,
          };
          const text = JSON.stringify(receipt.latest);
          if (text !== last) {
            console.log("ARK_SEND_STATUS: " + text);
            last = text;
          }
          await save();
          return record?.phase;
        },
        { timeout: 780000, intervals: [10000] },
      )
      .toBe("settled");
    console.log(
      "ARK_SEND_FINAL_BALANCE: " +
        JSON.stringify(await bg(page, "GET_ONCHAIN_BALANCE", { protocol: "ARKADE" })),
    );
  } finally {
    await context.close();
  }
});

test("@reverse-qa LDK pays a Bitcoin reverse swap claimed by the extension", async () => {
  test.skip(
    !process.env.MAKER_V2_LIVE || !process.env.LDK_QA_HELPER,
    "live QA and local LDK helper required",
  );
  test.setTimeout(900000);
  const { context, page } = await launch();
  const receiptFile = path.join(PROFILE, "qa-reverse-receipt.json");
  try {
    await unlockIfLocked(page);
    const receipt = await readFile(receiptFile, "utf8")
      .then(JSON.parse)
      .catch(() => ({}));
    const save = () => writeFile(receiptFile, JSON.stringify(receipt, null, 2), { mode: 0o600 });
    if (!receipt.quote) {
      const quote = await bg<{
        id?: string;
        invoice?: string;
        onchainAmount?: number;
        error?: string;
      }>(page, "MAKER_V2_CREATE_REVERSE", { amountSats: 10000, to: "BTC" });
      expect(quote.error).toBeUndefined();
      expect(quote.id).toBeTruthy();
      expect(quote.invoice).toBeTruthy();
      expect(quote.onchainAmount).toBeGreaterThan(7000);
      receipt.quote = quote;
      await save();
      console.log(
        "REVERSE_QUOTE: " + JSON.stringify({ id: quote.id, onchainAmount: quote.onchainAmount }),
      );
    }
    if (!receipt.paymentStarted) {
      await writeFile(path.join(REPO, ".qa-state/ldk-qa-pay.json"), JSON.stringify(receipt.quote), {
        mode: 0o600,
      });
      receipt.paymentStarted = true;
      await save();
      const result = await promisify(execFile)(
        process.execPath,
        [process.env.LDK_QA_HELPER!, "pay"],
        { cwd: REPO },
      );
      receipt.paymentId = JSON.parse(result.stdout).paymentId;
      await save();
      console.log("REVERSE_PAID: " + result.stdout.trim());
    }
    let last = "";
    await expect
      .poll(
        async () => {
          const result = await bg<{ state?: string; txid?: string; error?: string }>(
            page,
            "MAKER_V2_SETTLE_NOW",
            { id: receipt.quote.id },
          );
          const text = JSON.stringify(result);
          if (text !== last) {
            console.log("REVERSE_CLAIM: " + text);
            last = text;
          }
          receipt.latest = result;
          await save();
          return result.state;
        },
        { timeout: 780000, intervals: [15000] },
      )
      .toBe("confirmed");
    console.log(
      "REVERSE_FINAL_BTC: " +
        JSON.stringify(await bg(page, "GET_ONCHAIN_BALANCE", { protocol: "RGB_L1" })),
    );
  } finally {
    await context.close();
  }
});

test("@history-qa funded swap history is visible after reopening the extension", async () => {
  test.skip(
    !process.env.MAKER_V2_LIVE || !process.env.MAKER_LIVE_SHOTS,
    "live QA screenshot path required",
  );
  const { context, page } = await launch();
  try {
    await page.setViewportSize({ width: 400, height: 800 });
    await unlockIfLocked(page);
    await bg(page, "ARK_INTENTS_RECONCILE");
    const { swaps } = await bg<{ swaps: Array<{ id: string; phase: string }> }>(
      page,
      "ARK_INTENTS_LIST_SWAPS",
    );
    expect(swaps.filter((s) => s.phase === "settled").length).toBeGreaterThanOrEqual(2);
    await page.getByText("Activity", { exact: true }).click();
    await page.getByTestId("intents-recent-toggle").click();
    const rows = page.getByTestId("intents-recent-row");
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toHaveAttribute("data-phase", "settled");
    await expect(rows.last()).toHaveAttribute("data-phase", "settled");
    await page.screenshot({
      path: path.join(process.env.MAKER_LIVE_SHOTS!, "live-swap-history.png"),
    });
    await rows.first().click();
    const detail = page.getByTestId("intents-swap-status");
    await expect(detail).toBeVisible();
    await page.evaluate(() =>
      Promise.all(
        document
          .getAnimations()
          .filter((a) => a.effect?.getTiming().iterations !== Infinity)
          .map((a) => a.finished),
      ),
    );
    await expect(detail.getByText("10,000", { exact: true })).toBeVisible();
    const cardBounds = (await detail.getByTestId("swap-success-card").boundingBox())!;
    const amountBounds = (await detail.getByText("10,000", { exact: true }).boundingBox())!;
    expect(amountBounds.y + amountBounds.height).toBeLessThanOrEqual(
      cardBounds.y + cardBounds.height,
    );
    await page.screenshot({
      path: path.join(process.env.MAKER_LIVE_SHOTS!, "live-arkade-settled.png"),
    });
  } finally {
    await context.close();
  }
});
