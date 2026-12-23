import AxeBuilder from "@axe-core/playwright";
import type { BrowserContext, Page } from "@playwright/test";

import { expect, openPopup, test } from "./fixtures/extension";
import { chooseSwapNetwork } from "./helpers/swap-network";
import {
  SIGNET_REVERSE_PAIRS,
  SIGNET_SUBMARINE_PAIRS,
} from "./unit/fixtures/maker-v2-signet-pairs";

/*
 * The USDT → Lightning and Lightning → L-USDT maker routes on the swap
 * screen, in Italian, against a stubbed background: the signet maker's own
 * published pairs, placeholder balances, no endpoints and no funds.
 *
 * Covers the live limits and fee terms, the L-BTC fee requirement, the block
 * while the wallet engine cannot run a route, the review, the progress screen
 * and the refund path.
 */

test.use({ extensionOffline: true });

const SHOTS = process.env.MAKER_ASSET_SHOTS;

async function shot(page: Page, name: string) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
        .map((animation) => animation.finished),
    ),
  );
  const audit = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(
    audit.violations.filter((v) => v.impact === "serious" || v.impact === "critical"),
    name,
  ).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name).toBe(
    true,
  );
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

// The signet maker's default USDT contract (BFA), as in src/lib/assets/known-assets.ts.
const USDT_RGB = "rgb:rHl0WnFw-o_q5Ms6-iBo5mbV-v4V_Wmg-_UY93Ya-fQLQ7Vo";
const L_USDT = "5a061a1c68cb9f18c945d9d8cf24f5b9e1360fad120614eb6633113a04e22c1d";

interface Stub {
  arkade?: boolean;
  settleIntents?: boolean;
  expiredIntentsQuote?: boolean;
  withdrawOnConfirm?: boolean;
  pairs: { submarine: unknown; reverse: unknown };
  liquid: boolean;
  bitcoin: boolean;
  /** Engine readiness the background reports. */
  ready: { usdtRgbToLightning: boolean; liquidUsdt: boolean };
  lbtcSat: number;
  /** Swaps the list starts with (refund screens). */
  swaps?: Array<Record<string, unknown>>;
}

async function openAssetSwap(context: BrowserContext, extensionId: string, stub: Stub) {
  const [background] = context.serviceWorkers();
  await background.evaluate(async () => {
    await chrome.storage.local.set({
      firstTimeSetup: true,
      password_hash: "playwright-placeholder",
      master_mnemonic_encrypted: "playwright-placeholder",
      betaAckAt: 1_700_000_000_000,
      language: "it",
      popupUiState: JSON.stringify({
        onboardingStep: "welcome",
        lastUnlockedView: "swap",
        dashboardTab: "assets",
        depositPreSelectedAssetId: null,
        withdrawPreSelectedAssetId: null,
        selectedAssetId: null,
        selectedAsset: null,
      }),
    });
  });

  return openPopup(context, extensionId, {
    beforeGoto: async (popup) => {
      await popup.addInitScript(
        ({ stub, USDT_RGB, L_USDT }) => {
          const originalSendMessage = chrome.runtime.sendMessage.bind(chrome.runtime);
          const swaps: Array<Record<string, unknown>> = [...(stub.swaps ?? [])];
          let intentsPhase = "prepared";
          let intentsDirection = "send";
          let invoiceAmount = 0;
          let pairReads = 0;
          const observed = window as unknown as { __makerWriteActions: string[] };
          observed.__makerWriteActions = [];
          let quoted: Record<string, unknown> | null = null;
          const reverseRate =
            (stub.pairs.reverse as { BTC?: { "L-USDT"?: { rate?: number } } }).BTC?.["L-USDT"]
              ?.rate ?? 82_745;
          const notReady = {
            ready: false,
            reason: "This wallet's engine cannot run this route yet.",
          };
          const asset = (id: string, ticker: string, precision: number, available: number) => ({
            id,
            name: ticker,
            ticker,
            precision,
            protocol: "RGB_L1",
            layer: "L1",
            balance: {
              total: available,
              available,
              pending: 0,
              totalDisplay: "",
              availableDisplay: "",
            },
            capabilities: {},
          });

          chrome.runtime.sendMessage = ((message: unknown, ...args: unknown[]) => {
            const request = message as { action?: string; data?: Record<string, unknown> };
            const callback = args.find(
              (argument): argument is (response: unknown) => void => typeof argument === "function",
            );
            const reply = (response: unknown) => {
              queueMicrotask(() => callback?.(response));
              return undefined;
            };
            const protocol = request.data?.protocol;
            if (/^MAKER_V2_(CREATE|QUOTE|FUND|PAY)_/.test(request.action ?? "")) {
              observed.__makerWriteActions.push(request.action!);
            }

            switch (request.action) {
              case "GET_WALLET_STATE":
                return reply({
                  walletStatus: "connected",
                  protocols: {
                    spark: "unconfigured",
                    arkade: stub.arkade ? "connected" : "unconfigured",
                    rgb: "connected",
                    rgbL1: stub.bitcoin ? "connected" : "unconfigured",
                    liquid: stub.liquid ? "connected" : "unconfigured",
                  },
                  rgbConfigured: true,
                  rgbL1Configured: stub.bitcoin,
                  liquidConfigured: stub.liquid,
                  activeProtocol: "RGB_LN",
                });
              case "LIST_ASSETS":
                if (protocol === "RGB_L1") return reply([asset(USDT_RGB, "USDT", 6, 150_000_000)]);
                if (protocol === "LIQUID") {
                  return reply([asset(L_USDT, "USDT", 8, 15_000_000_000)]);
                }
                return reply([]);
              case "LIST_ALL_ASSETS":
              case "LIST_CHANNELS":
              case "ORCHESTRA_SPARK_ROUTES":
                return reply([]);
              case "GET_NODE_INFO":
                return reply({ pubkey: "02" + "11".repeat(32), local_balance_sat: 412300 });
              case "GET_BTC_PRICE_MULTI":
                return reply({ USD: 65_000 });
              case "GET_ONCHAIN_BALANCE":
                if (protocol === "LIQUID") {
                  return reply({ confirmed: stub.lbtcSat, unconfirmed: 0, total: stub.lbtcSat });
                }
                return reply({ confirmed: 412_300, unconfirmed: 0, total: 412_300 });
              case "ARK_INTENTS_GET_CARD":
                return reply({
                  status: "live",
                  solverUrl: "https://solver.invalid",
                  feeBps: 100,
                  send: { minSats: 10000, maxSats: 1000000 },
                  receive: { minSats: 10000, maxSats: 1000000 },
                });
              case "ARK_INTENTS_QUOTE_SEND":
                intentsDirection = "send";
                return reply({
                  rfqId: "intent-1",
                  fundAmountSats: invoiceAmount + 250,
                  invoiceAmountSats: invoiceAmount,
                  feeSats: 250,
                  validUntil: stub.expiredIntentsQuote ? 1 : Date.now() / 1000 + 120,
                  solverPubkey: "pubkey",
                  solverName: "Test solver",
                });
              case "ARK_INTENTS_QUOTE_RECEIVE":
                intentsDirection = "receive";
                invoiceAmount = Number(request.data?.amountSats);
                return reply({
                  rfqId: "intent-1",
                  invoice: "lntbs-hold",
                  payAmountSats: invoiceAmount + 250,
                  expectedAmountSats: invoiceAmount,
                  invoiceExpiresAt: Date.now() / 1000 + 120,
                  solverName: "Test solver",
                });
              case "ARK_INTENTS_FUND_SEND":
                observed.__makerWriteActions.push(request.action);
                intentsPhase = stub.settleIntents ? "settled" : "funded";
                return reply({
                  rfqId: "intent-1",
                  fundingTxid: "a".repeat(64),
                  fundAmountSats: invoiceAmount + 250,
                });
              case "SEND_PAYMENT":
                observed.__makerWriteActions.push(request.action);
                return reply({ status: "pending", paymentHash: "b".repeat(64) });
              case "ARK_INTENTS_LIST_SWAPS":
                return reply({
                  swaps: [
                    {
                      id: "intent-1",
                      direction: intentsDirection,
                      phase: intentsPhase,
                      createdAt: Math.floor(Date.now() / 1000),
                      fromAmountSats: invoiceAmount + 250,
                      toAmountSats: invoiceAmount,
                      feeSats: 250,
                    },
                  ],
                });
              case "MAKER_V2_GET_STATE":
                return reply({
                  configured: true,
                  makerUrl: "https://maker.signet.kaleidoswap.com/v2",
                  swapEnvironments: {
                    RGB: "mutinynet",
                    RGB_L1: "mutinynet",
                    LIQUID: "mutinynet",
                    ARKADE: "mutinynet",
                    SPARK: "mainnet",
                  },
                  attributed: false,
                  apiKeyId: null,
                  apiKeyEnvironment: null,
                  assetRoutes: {
                    usdtRgbToLightning: stub.ready.usdtRgbToLightning ? { ready: true } : notReady,
                    liquidUsdt: stub.ready.liquidUsdt ? { ready: true } : notReady,
                  },
                });
              case "MAKER_V2_LIST_PAIRS":
                if (stub.withdrawOnConfirm && ++pairReads > 1)
                  return reply({ submarine: {}, reverse: {}, chain: {} });
                return reply({ ...stub.pairs, chain: {} });
              case "MAKER_V2_LIST_SWAPS":
                return reply({ swaps });
              case "CREATE_INVOICE":
                invoiceAmount = Number(request.data?.amount ?? 0);
                return reply({
                  // a decodable BOLT11 (the spec example): funding pins it by payment hash
                  invoice:
                    "lnbc2500u1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpuaztrnwngzn3kdzw5hydlzf03qdgm2hdq27cqv3agm2awhz5se903vruatfhq77w3ls4evs3ch9zw97j25emudupq63nyw24cg27h2rspfj9srp",
                });
              case "MAKER_V2_QUOTE_SUBMARINE": {
                const from = String(request.data?.from);
                const pair = (stub.pairs.submarine as Record<string, { BTC: { rate: number } }>)[
                  from
                ].BTC;
                const sat = invoiceAmount + Math.ceil(invoiceAmount * 0.005) + 1000;
                quoted = {
                  id: "asset-sub-1",
                  pairId: `${from}/BTC`,
                  chain: from === "L-USDT" || from === "L-BTC" ? "liquid" : "bitcoin",
                  expectedAmount: Math.ceil(sat / pair.rate),
                  invoiceAmount,
                  funded: false,
                };
                return reply(quoted);
              }
              case "MAKER_V2_FUND_SUBMARINE":
                swaps.unshift({
                  ...quoted,
                  kind: "submarine",
                  funded: true,
                  fundedTxid: "ab".repeat(32),
                  status: "transaction.mempool",
                  claimed: false,
                  claimConfirmed: false,
                  lockupLost: false,
                  refundable: false,
                  timedOut: false,
                  refunded: false,
                  lockupClaimed: false,
                  createdAt: Date.now(),
                });
                return reply({ id: "asset-sub-1", txid: "ab".repeat(32) });
              case "MAKER_V2_CREATE_REVERSE": {
                const amount = Number(request.data?.amountSats ?? request.data?.amount ?? 0);
                const target = String(request.data?.to ?? "L-USDT");
                const onchainAmount = Math.floor(
                  amount * (target === "L-BTC" ? 1 : reverseRate) * 0.995 - 1000,
                );
                swaps.unshift({
                  id: "asset-rev-1",
                  pairId: `BTC/${target}`,
                  chain: "liquid",
                  kind: "reverse",
                  expectedAmount: onchainAmount,
                  invoiceAmount: amount,
                  funded: false,
                  paying: true,
                  paymentProtocol: "RGB_LN",
                  paidAt: Date.now(),
                  claimed: false,
                  claimConfirmed: false,
                  lockupLost: false,
                  refundable: false,
                  timedOut: false,
                  refunded: false,
                  lockupTxid: "cd".repeat(32),
                  lockupSeenAt: Date.now(),
                  lockupConfirmations: 1,
                  lockupConfirmationsNeeded: 2,
                  status: "transaction.mempool",
                  createdAt: Date.now(),
                });
                return reply({ id: "asset-rev-1", onchainAmount, invoiceAmount: amount });
              }
              case "MAKER_V2_PAY_REVERSE":
                return reply({ id: "asset-rev-1", started: true });
              case "MAKER_V2_SETTLE_NOW":
                return reply({ state: "not-claimable", status: "transaction.mempool" });
              case "MAKER_V2_SWAP_STATUS":
                return reply({ status: "transaction.mempool" });
            }
            return Reflect.apply(originalSendMessage, chrome.runtime, [message, ...args]);
          }) as typeof chrome.runtime.sendMessage;
        },
        { stub, USDT_RGB, L_USDT },
      );
    },
  });
}

const ONLY = (table: Record<string, Record<string, unknown>>, from: string, to: string) => ({
  [from]: { [to]: table[from][to] },
});
const SUB = SIGNET_SUBMARINE_PAIRS as unknown as Record<string, Record<string, unknown>>;
const REV = SIGNET_REVERSE_PAIRS as unknown as Record<string, Record<string, unknown>>;

function refundableSwap(pairId: string, chain: string, expectedAmount: number) {
  return {
    id: `refund-${pairId}`,
    pairId,
    chain,
    kind: "submarine",
    expectedAmount,
    invoiceAmount: 23_000,
    funded: true,
    fundedTxid: "ef".repeat(32),
    status: "swap.expired",
    claimed: false,
    claimConfirmed: false,
    lockupLost: false,
    refundable: true,
    timedOut: false,
    refunded: false,
    lockupClaimed: false,
    timeoutBlockHeight: 3_000,
    createdAt: Date.now() - 3_600_000,
  };
}

async function inputStep(page: Page) {
  await page.setViewportSize({ width: 400, height: 800 });
  await chooseSwapNetwork(page, "Mutinynet");
  const input = page.locator('[data-testid="swap-input-step"][data-swap-venue="maker"]');
  await expect(input).toBeVisible({ timeout: 15_000 });
  return input;
}

async function review(page: Page) {
  const input = page.locator('[data-testid="swap-input-step"][data-swap-venue="maker"]');
  await input
    .getByRole("button")
    .filter({ hasText: /Rivedi|Review/ })
    .last()
    .click();
  const step = page.locator('[data-testid="swap-review"][data-swap-venue="maker"]');
  await expect(step).toBeVisible();
  return step;
}

async function openRefund(page: Page) {
  const list = page.locator('[data-testid="maker-swaps-in-progress"]');
  await expect(list).toBeVisible();
  // Only the seeded refundable swap: the one just funded is still in flight.
  const rows = list.locator("li button");
  await expect(rows).toHaveCount(1);
  await rows.click();
  const progress = page.locator('[data-testid="maker-swap-progress"]');
  await expect(progress).toBeVisible();
  await expect(progress.getByTestId("maker-swap-refund")).toBeVisible();
  await expect(progress.getByTestId("maker-swap-refund-note")).toBeVisible();
  return progress;
}

test("USDT on RGB → Lightning: limits, review, progress and refund", async ({
  context,
  extensionId,
}) => {
  const page = await openAssetSwap(context, extensionId, {
    pairs: { submarine: ONLY(SUB, "USDT-RGB", "BTC"), reverse: {} },
    bitcoin: true,
    liquid: false,
    ready: { usdtRgbToLightning: true, liquidUsdt: false },
    lbtcSat: 0,
    swaps: [refundableSwap("USDT-RGB/BTC", "bitcoin", 20_000_000)],
  });
  const input = await inputStep(page);
  await expect(input).toHaveAttribute("data-swap-kind", "submarine");
  await input.locator('input[placeholder="0"]').fill("20");
  const terms = page.getByTestId("maker-asset-route-terms");
  await expect(terms).toContainText("Limiti: 10.00 – 787");
  await expect(terms).toContainText("0.5% + 1,000 sat");
  await shot(page, "usdt-rgb-1-input");

  const step = await review(page);
  await expect(step.getByText("20.00 USDT")).toBeVisible();
  await shot(page, "usdt-rgb-2-review");

  await step
    .getByRole("button")
    .filter({ hasText: /Conferma|Confirm/ })
    .click();
  const progress = page.locator('[data-testid="maker-swap-progress"]');
  await expect(progress).toBeVisible();
  await expect(progress).toHaveAttribute("data-phase", "pending");
  await shot(page, "usdt-rgb-3-progress");

  await progress
    .getByRole("button")
    .filter({ hasText: /Fatto|Done/ })
    .click();
  await openRefund(page);
  await shot(page, "usdt-rgb-4-refund");
});

test("the partner fee shows on the review when the maker declares one", async ({
  context,
  extensionId,
}) => {
  const submarine = structuredClone(ONLY(SUB, "USDT-RGB", "BTC")) as Record<
    string,
    Record<string, { fees: Record<string, unknown> }>
  >;
  const pair = submarine["USDT-RGB"].BTC;
  pair.fees = { ...pair.fees, percentage: 5.5, partnerPercentage: 5 };
  const page = await openAssetSwap(context, extensionId, {
    pairs: { submarine, reverse: {} },
    bitcoin: true,
    liquid: false,
    ready: { usdtRgbToLightning: true, liquidUsdt: false },
    lbtcSat: 0,
  });
  const input = await inputStep(page);
  await input.locator('input[placeholder="0"]').fill("20");
  const step = await review(page);
  await expect(step.getByTestId("maker-review-partner-fee")).toHaveText(
    /^Commissione partner \(inclusa\)[\d,]+ sat · 5%$/,
  );
  await shot(page, "partner-fee-review");
});

test("USDT on RGB → Lightning is blocked while the RGB engine cannot lock it", async ({
  context,
  extensionId,
}) => {
  const page = await openAssetSwap(context, extensionId, {
    pairs: { submarine: ONLY(SUB, "USDT-RGB", "BTC"), reverse: {} },
    bitcoin: true,
    liquid: false,
    ready: { usdtRgbToLightning: false, liquidUsdt: false },
    lbtcSat: 0,
  });
  const input = await inputStep(page);
  await input.locator('input[placeholder="0"]').fill("20");
  await expect(page.getByTestId("maker-asset-route-blocked")).toBeVisible();
  await expect(input.getByRole("button", { name: /Non ancora disponibile/ }).last()).toBeDisabled();
  await shot(page, "usdt-rgb-0-blocked");
});

test("L-USDT → Lightning: L-BTC fee notice, review, progress and refund", async ({
  context,
  extensionId,
}) => {
  const page = await openAssetSwap(context, extensionId, {
    pairs: { submarine: ONLY(SUB, "L-USDT", "BTC"), reverse: {} },
    bitcoin: false,
    liquid: true,
    ready: { usdtRgbToLightning: false, liquidUsdt: true },
    lbtcSat: 25_000,
    swaps: [refundableSwap("L-USDT/BTC", "liquid", 2_000_000_000)],
  });
  const input = await inputStep(page);
  await input.locator('input[placeholder="0"]').fill("20");
  const terms = page.getByTestId("maker-asset-route-terms");
  await expect(terms).toContainText("L-BTC");
  await shot(page, "l-usdt-out-1-input");

  const step = await review(page);
  await expect(step.getByTestId("maker-review-lbtc")).toBeVisible();
  await shot(page, "l-usdt-out-2-review");

  await step
    .getByRole("button")
    .filter({ hasText: /Conferma|Confirm/ })
    .click();
  const progress = page.locator('[data-testid="maker-swap-progress"]');
  await expect(progress).toBeVisible();
  await shot(page, "l-usdt-out-3-progress");

  await progress
    .getByRole("button")
    .filter({ hasText: /Fatto|Done/ })
    .click();
  await openRefund(page);
  await shot(page, "l-usdt-out-4-refund");
});

test("L-USDT routes are blocked without L-BTC for fees", async ({ context, extensionId }) => {
  const page = await openAssetSwap(context, extensionId, {
    pairs: { submarine: ONLY(SUB, "L-USDT", "BTC"), reverse: {} },
    bitcoin: false,
    liquid: true,
    ready: { usdtRgbToLightning: false, liquidUsdt: true },
    lbtcSat: 200,
  });
  const input = await inputStep(page);
  await input.locator('input[placeholder="0"]').fill("20");
  await expect(
    input.getByRole("button", { name: /L-BTC insufficienti per le commissioni/ }).last(),
  ).toBeDisabled();
  await shot(page, "l-usdt-out-0-no-lbtc");
});

test("Lightning → L-USDT: limits, review and progress", async ({ context, extensionId }) => {
  const page = await openAssetSwap(context, extensionId, {
    pairs: { submarine: {}, reverse: ONLY(REV, "BTC", "L-USDT") },
    bitcoin: false,
    liquid: true,
    ready: { usdtRgbToLightning: false, liquidUsdt: true },
    lbtcSat: 25_000,
  });
  const input = await inputStep(page);
  await expect(input).toHaveAttribute("data-swap-kind", "reverse");
  await input.locator('input[placeholder="0"]').fill("100000");
  const terms = page.getByTestId("maker-asset-route-terms");
  await expect(terms).toContainText("50,000 – 1,000,000 sat");
  await shot(page, "l-usdt-in-1-input");

  const step = await review(page);
  await expect(step.getByTestId("maker-review-lbtc")).toBeVisible();
  await shot(page, "l-usdt-in-2-review");

  await step
    .getByRole("button")
    .filter({ hasText: /Conferma|Confirm/ })
    .click();
  const progress = page.locator('[data-testid="maker-swap-progress"]');
  await expect(progress).toBeVisible();
  await shot(page, "l-usdt-in-3-progress");
});

test("L-BTC → Lightning funds Liquid and presents readable review and progress", async ({
  context,
  extensionId,
}) => {
  const page = await openAssetSwap(context, extensionId, {
    pairs: { submarine: ONLY(SUB, "L-BTC", "BTC"), reverse: {} },
    bitcoin: false,
    liquid: true,
    ready: { usdtRgbToLightning: false, liquidUsdt: false },
    lbtcSat: 200000,
  });
  const input = await inputStep(page);
  await input.locator('input[placeholder="0"]').fill("100000");
  await shot(page, "lbtc-out-input");
  const step = await review(page);
  await expect(step.getByText("Liquid", { exact: true })).toBeVisible();
  await shot(page, "lbtc-out-review");
  await step.getByRole("button", { name: /Conferma swap|Confirm Swap/ }).click();
  const progress = page.getByTestId("maker-swap-progress");
  await expect(progress).toBeVisible();
  await expect(progress.locator('[data-swap-network-badge="liquid"]').first()).toBeVisible();
  await shot(page, "lbtc-out-progress");
});

test("Lightning → L-BTC uses the Liquid payout route", async ({ context, extensionId }) => {
  const page = await openAssetSwap(context, extensionId, {
    pairs: { submarine: {}, reverse: ONLY(REV, "BTC", "L-BTC") },
    bitcoin: false,
    liquid: true,
    ready: { usdtRgbToLightning: false, liquidUsdt: false },
    lbtcSat: 0,
  });
  const input = await inputStep(page);
  await input.locator('input[placeholder="0"]').fill("60000");
  const step = await review(page);
  await shot(page, "lbtc-in-review");
  await step.getByRole("button", { name: /Conferma swap|Confirm Swap/ }).click();
  const progress = page.getByTestId("maker-swap-progress");
  await expect(progress).toBeVisible();
  await expect(progress.locator('[data-swap-network-badge="liquid"]').first()).toBeVisible();
  await expect(progress).toHaveAttribute("data-phase", "pending");
  await shot(page, "lbtc-in-progress");
});

test("a route withdrawn after review cannot be created", async ({ context, extensionId }) => {
  const page = await openAssetSwap(context, extensionId, {
    pairs: { submarine: ONLY(SUB, "USDT-RGB", "BTC"), reverse: {} },
    bitcoin: true,
    liquid: false,
    ready: { usdtRgbToLightning: true, liquidUsdt: false },
    lbtcSat: 0,
    withdrawOnConfirm: true,
  });
  const input = await inputStep(page);
  await input.locator('input[placeholder="0"]').fill("20");
  const step = await review(page);
  await step.getByRole("button", { name: /Conferma swap|Confirm Swap/ }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: /Route unavailable|Percorso non disponibile/ }),
  ).toBeVisible();
  await expect(step).toBeVisible();
  await expect(page.getByTestId("maker-swap-progress")).toHaveCount(0);
  expect(
    await page.evaluate(
      () => (window as unknown as { __makerWriteActions: string[] }).__makerWriteActions,
    ),
  ).toEqual([]);
});

for (const direction of ["send", "receive"] as const) {
  test(`Arkade ${direction}: binding solver quote and Intents progress`, async ({
    context,
    extensionId,
  }) => {
    const pair = {
      limits: { minimal: 10000, maximal: 1000000 },
      fees: { percentage: 1, minerFees: 0 },
    };
    const page = await openAssetSwap(context, extensionId, {
      pairs:
        direction === "send"
          ? { submarine: { ARKD: { BTC: pair } }, reverse: {} }
          : { submarine: {}, reverse: { BTC: { ARKD: pair } } },
      bitcoin: false,
      liquid: false,
      arkade: true,
      settleIntents: direction === "send",
      ready: { usdtRgbToLightning: false, liquidUsdt: false },
      lbtcSat: 0,
    });
    const input = await inputStep(page);
    await input.locator('input[placeholder="0"]').fill("20200");
    const step = await review(page);
    await expect(step.getByText("Test solver")).toBeVisible();
    await expect(step.getByText(/^250 sat/)).toBeVisible();
    await shot(page, `arkade-${direction}-review`);
    await step.getByRole("button", { name: /Conferma swap|Confirm Swap/ }).click();
    await expect(step).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as { __makerWriteActions: string[] }).__makerWriteActions,
        ),
      )
      .toContain(direction === "send" ? "ARK_INTENTS_FUND_SEND" : "SEND_PAYMENT");
    if (direction === "send") {
      const card = page.getByTestId("swap-success-card");
      await expect(card).toBeVisible();
      expect((await card.boundingBox())!.height).toBeGreaterThan(150);
      const timeline = page.getByTestId("swap-event-log");
      await expect(timeline.locator('li[data-state="done"]')).toHaveCount(4);
      await expect(timeline.locator('[aria-current="step"]')).toHaveCount(0);
      await expect(page.getByRole("status")).toContainText(/completato/i);
      const summary = page.locator("summary");
      for (let i = 0; i < 12; i++) {
        await page.keyboard.press("Tab");
        if (await summary.evaluate((el) => el === document.activeElement)) break;
      }
      await expect(summary).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.locator("details")).toHaveAttribute("open", "");
      expect(
        await summary.evaluate((el) => parseFloat(getComputedStyle(el).outlineWidth)),
      ).toBeGreaterThanOrEqual(2);
      await page.keyboard.press("Enter");
      await expect(page.locator("details")).not.toHaveAttribute("open", "");
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      await shot(page, "arkade-completed-text-200");
      const cardBounds = (await card.boundingBox())!;
      const unitBounds = (await card.getByText("sat", { exact: true }).boundingBox())!;
      expect(unitBounds.x).toBeGreaterThanOrEqual(cardBounds.x);
      expect(unitBounds.x + unitBounds.width).toBeLessThanOrEqual(cardBounds.x + cardBounds.width);
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "";
      });
    }
    await shot(page, `arkade-${direction}-progress`);
  });
}

test("an expired Arkade quote cannot fund", async ({ context, extensionId }) => {
  const pair = {
    limits: { minimal: 10000, maximal: 1000000 },
    fees: { percentage: 1, minerFees: 0 },
  };
  const page = await openAssetSwap(context, extensionId, {
    pairs: { submarine: { ARKD: { BTC: pair } }, reverse: {} },
    bitcoin: false,
    liquid: false,
    arkade: true,
    expiredIntentsQuote: true,
    ready: { usdtRgbToLightning: false, liquidUsdt: false },
    lbtcSat: 0,
  });
  const input = await inputStep(page);
  await input.locator('input[placeholder="0"]').fill("20200");
  const step = await review(page);
  await expect(step.getByRole("alert")).toContainText("expired");
  await expect(step.getByRole("button", { name: /Conferma swap|Confirm Swap/ })).toBeDisabled();
  expect(
    await page.evaluate(
      () => (window as unknown as { __makerWriteActions: string[] }).__makerWriteActions,
    ),
  ).toEqual([]);
  await shot(page, "arkade-expired-review");
});
