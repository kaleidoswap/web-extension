/**
 * Atomic RGB <-> BTC maker/RLN settlement through the real popup.
 *
 * The configured RLN must already have a usable bilateral channel carrying
 * both BTC and the selected RGB asset. The test buys the asset with BTC, proves
 * authoritative taker settlement + balances + Activity, then sells the exact
 * received amount back to BTC as deterministic principal cleanup.
 */

import { test, expect } from "../fixtures/extension";
import { SwapPage } from "../helpers/page-objects/swap";
import { generateFreshMnemonic } from "./helpers/faucet";
import { importWalletPopup } from "./helpers/popup-faucet";
import { resolveRlnSwapPopupConfig } from "./helpers/live-config";
import {
  assertSwapActivity,
  connectRlnThroughSettings,
  isRlnSwapSettled,
  readRlnBalance,
  readRlnSwaps,
  rlnCleanupAmountFromSettlement,
  rlnSettledMsatToSatsDisplay,
  sendExtensionMessage,
  waitForAdapterState,
  withCleanupAfterPrimarySettlement,
} from "./helpers/live-popup";
import { TEST_PASSWORD } from "./helpers/_helpers";

// Node endpoints and auth are entered through Settings. Keep them out of all
// browser recordings while retaining the HTML/JUnit result artifacts.
test.describe.configure({ retries: 0 });
test.use({ trace: "off", screenshot: "off", video: "off" });

const config = resolveRlnSwapPopupConfig(process.env);

test.describe("KaleidoSwap maker/RLN — live popup atomic RGB / BTC swap", () => {
  test.skip(!config.enabled, config.enabled ? "" : config.skipReason);

  test("settles both directions, updates balances and records Activity", async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(15 * 60_000);
    if (!config.enabled) return;

    const wallet = await importWalletPopup(
      context,
      extensionId,
      generateFreshMnemonic(),
      TEST_PASSWORD,
    );
    const { page, dashboard } = wallet;
    await connectRlnThroughSettings(page, dashboard, {
      nodeUrl: process.env.RLN_PRIMARY_NODE_URL!,
      makerUrl: process.env.RLN_MAKER_URL,
      biscuit: process.env.RLN_PRIMARY_BISCUIT,
    });

    // Fresh, differentiated preflight: a successful node-info read proves
    // reachability/auth; pair absence means maker product path; channel fields
    // distinguish missing/one-sided liquidity from either of those.
    const nodeInfo = await sendExtensionMessage<{ pubkey?: string }>(page, "GET_NODE_INFO", {
      protocol: "RGB_LN",
    });
    expect(nodeInfo.pubkey, "RLN responded but did not return a node public key").toBeTruthy();

    const pairsResponse = await sendExtensionMessage<{
      pairs?: Array<{
        base: {
          ticker: string;
          protocol_ids: Record<string, string>;
          precision: number;
        };
        quote: {
          ticker: string;
          protocol_ids: Record<string, string>;
          precision: number;
        };
        is_active?: boolean;
      }>;
    }>(page, "GET_TRADING_PAIRS");
    const pair = (pairsResponse.pairs ?? []).find((candidate) => {
      const tickers = [candidate.base.ticker, candidate.quote.ticker].map((ticker) =>
        ticker.toUpperCase(),
      );
      return (
        candidate.is_active !== false &&
        tickers.includes("BTC") &&
        tickers.includes(config.toTicker)
      );
    });
    expect(
      pair,
      `Maker is reachable but exposes no active BTC/${config.toTicker} pair`,
    ).toBeTruthy();
    const rgbSide = pair!.base.ticker.toUpperCase() === config.toTicker ? pair!.base : pair!.quote;
    const assetId = rgbSide.protocol_ids.RGB;
    expect(assetId, `Maker BTC/${config.toTicker} pair has no canonical RGB asset id`).toBeTruthy();

    const channels = await sendExtensionMessage<
      Array<Record<string, string | number | boolean | undefined>>
    >(page, "LIST_CHANNELS", { protocol: "RGB_LN" });
    const channel = channels.find(
      (candidate) =>
        candidate.asset_id === assetId &&
        candidate.ready !== false &&
        candidate.is_usable !== false,
    );
    expect(channel, `RLN is reachable but has no usable ${config.toTicker} channel`).toBeTruthy();
    const btcLocalMsat = Number(channel!.outbound_balance_msat ?? channel!.local_balance_msat ?? 0);
    const btcRemoteMsat = Number(
      channel!.inbound_balance_msat ?? channel!.remote_balance_msat ?? 0,
    );
    expect(
      btcLocalMsat,
      `RLN ${config.toTicker} channel has zero/insufficient outbound BTC liquidity`,
    ).toBeGreaterThan(config.amountSats * 1000);
    expect(
      btcRemoteMsat,
      `RLN ${config.toTicker} channel has no inbound BTC liquidity for cleanup`,
    ).toBeGreaterThan(0);
    expect(
      Number(channel!.asset_remote_amount ?? 0),
      `RLN ${config.toTicker} channel has no inbound RGB liquidity`,
    ).toBeGreaterThan(0);

    const before = await readRlnBalance(page, assetId);
    const oldHashes = new Set((await readRlnSwaps(page)).taker.map((entry) => entry.payment_hash));

    await dashboard.clickSwap();
    const swap = new SwapPage(page);
    await swap.waitForInput();
    await swap.selectVenue("kaleidoswap");
    await swap.selectPair("BTC", config.toTicker);
    await swap.enterAmount(String(config.amountSats));
    await swap.waitForQuote(/KaleidoSwap/i);
    expect(await swap.reviewQuoteId()).not.toBe("");
    let settledPrimary: Awaited<ReturnType<typeof readRlnSwaps>>["taker"][number] | undefined;
    let afterPrimary: Awaited<ReturnType<typeof readRlnBalance>> | undefined;

    await withCleanupAfterPrimarySettlement(
      async (markPrimarySettled) => {
        const primaryResult = await swap.confirmAndWaitForSettlement(config.settlementTimeoutMs);

        const primarySwapSet = await waitForAdapterState(
          () => readRlnSwaps(page),
          (history) =>
            history.taker.some(
              (entry) =>
                entry.payment_hash === primaryResult.paymentHash &&
                !oldHashes.has(entry.payment_hash) &&
                isRlnSwapSettled(entry.status),
            ),
          {
            label: "authoritative maker/RLN taker settlement",
            timeoutMs: config.settlementTimeoutMs,
          },
        );
        settledPrimary = primarySwapSet.taker.find(
          (entry) => entry.payment_hash === primaryResult.paymentHash,
        )!;
        markPrimarySettled();
        expect(primaryResult).toMatchObject({
          paymentHash: expect.any(String),
          fromTicker: "BTC",
          toTicker: config.toTicker,
        });
        expect(isRlnSwapSettled(settledPrimary.status)).toBe(true);

        afterPrimary = await waitForAdapterState(
          () => readRlnBalance(page, assetId),
          (snapshot) =>
            snapshot.lightningSats < before.lightningSats &&
            snapshot.assetSpendable > before.assetSpendable,
          {
            label: "BTC decrease and RGB asset increase after maker settlement",
            timeoutMs: config.settlementTimeoutMs,
          },
        );
        expect(afterPrimary.lightningSats).toBeLessThan(before.lightningSats);
        expect(afterPrimary.assetSpendable).toBeGreaterThan(before.assetSpendable);

        await swap.backToWallet();
        await dashboard.goToActivityTab();
        await assertSwapActivity(page, {
          paymentHash: primaryResult.paymentHash,
          inputAmount: `${rlnSettledMsatToSatsDisplay(settledPrimary.qty_from)} sats`,
          fromTicker: "BTC",
          toTicker: config.toTicker,
        });
      },
      async () => {
        if (!settledPrimary) {
          throw new Error("Maker cleanup was marked without an authoritative settlement.");
        }

        // Reverse the authoritative raw settled output at the asset's full
        // precision. Both channel directions were proven in preflight, so
        // inability to clean up is a real regression.
        const cleanupAmount = rlnCleanupAmountFromSettlement(
          settledPrimary.qty_to,
          rgbSide.precision,
        );
        await dashboard.returnToDashboard(8, 60_000, TEST_PASSWORD);
        const cleanupBefore = afterPrimary ?? (await readRlnBalance(page, assetId));
        await dashboard.clickSwap();
        await swap.waitForInput();
        await swap.selectVenue("kaleidoswap");
        await swap.selectPair(config.toTicker, "BTC");
        await swap.enterAmount(cleanupAmount);
        await swap.waitForQuote(/KaleidoSwap/i);
        const cleanupResult = await swap.confirmAndWaitForSettlement(config.settlementTimeoutMs);
        expect(cleanupResult).toMatchObject({
          paymentHash: expect.any(String),
          fromTicker: config.toTicker,
          toTicker: "BTC",
        });
        await waitForAdapterState(
          () => readRlnSwaps(page),
          (history) =>
            history.taker.some(
              (entry) =>
                entry.payment_hash === cleanupResult.paymentHash && isRlnSwapSettled(entry.status),
            ),
          {
            label: "reverse maker/RLN cleanup settlement",
            timeoutMs: config.settlementTimeoutMs,
          },
        );
        const afterCleanup = await waitForAdapterState(
          () => readRlnBalance(page, assetId),
          (snapshot) =>
            snapshot.lightningSats > cleanupBefore.lightningSats &&
            snapshot.assetSpendable < cleanupBefore.assetSpendable,
          {
            label: "reverse maker/RLN cleanup balance deltas",
            timeoutMs: config.settlementTimeoutMs,
          },
        );
        expect(afterCleanup.lightningSats).toBeGreaterThan(cleanupBefore.lightningSats);
        expect(afterCleanup.assetSpendable).toBeLessThan(cleanupBefore.assetSpendable);
      },
    );
  });
});
