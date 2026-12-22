/**
 * Funded Flashnet BTC <-> USDB live settlement through the real extension
 * popup. This test runs only when explicitly enabled.
 *
 * The primary BTC -> USDB swap proves quote, review, execution, authoritative
 * gateway settlement, both balance deltas, and visible Activity history. A
 * reverse USDB -> BTC swap then returns the received principal (minus Orchestra fees)
 * to keep the funded wallet deterministic across scheduled runs.
 */

import { test, expect } from "../fixtures/extension";
import { SwapPage } from "../helpers/page-objects/swap";
import { importWalletPopup } from "./helpers/popup-faucet";
import { resolveFlashnetPopupConfig } from "./helpers/live-config";
import {
  assertActivitySearch,
  rawAmountFromDisplay,
  readFlashnetBalance,
  sendExtensionMessage,
  waitForAdapterState,
  withCleanupAfterPrimarySettlement,
} from "./helpers/live-popup";
import { TEST_PASSWORD } from "./helpers/_helpers";
import { USDB_DECIMALS } from "../../src/protocols/types/flashnet";
import { isSparkSwapRoute } from "../../src/lib/swap/orchestra-spark";
import type { OrchestraSparkRoute } from "../../src/protocols/spark/orchestra-client";
import type { CrossChainOrderRecord } from "../../src/lib/crosschain-order-history";
import { STORAGE_KEYS } from "../../src/lib/runtime/storage-keys";

// This suite imports a funded mnemonic through the real onboarding UI.
// Retain HTML/JUnit results, but never record credential-bearing browser state.
test.describe.configure({ retries: 0 });
test.use({ trace: "off", screenshot: "off", video: "off" });

const config = resolveFlashnetPopupConfig(process.env);

test.describe("Flashnet — live popup BTC / USDB settlement", () => {
  test.skip(!config.enabled, config.enabled ? "" : config.skipReason);

  test("quotes, reviews, settles, records Activity, and reverses the swap", async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(15 * 60_000);
    if (!config.enabled) return;

    const mnemonic = process.env.FLASHNET_MNEMONIC!;
    const wallet = await importWalletPopup(context, extensionId, mnemonic, TEST_PASSWORD);
    const { page, dashboard } = wallet;

    await dashboard.clickRefresh(8_000);
    const before = await readFlashnetBalance(page);
    expect(
      before.balance,
      "FLASHNET_MNEMONIC has zero/insufficient settled Spark BTC; fund it before running",
    ).toBeGreaterThan(BigInt(config.amountSats));

    const routes = await sendExtensionMessage<OrchestraSparkRoute[]>(
      page,
      "ORCHESTRA_SPARK_ROUTES",
    );
    expect(
      routes
        .filter(isSparkSwapRoute)
        .map((route) => route.sourceAsset)
        .sort(),
    ).toEqual(["BTC", "USDB"]);

    await dashboard.clickSwap();
    const swap = new SwapPage(page);
    await swap.waitForInput();
    await swap.selectVenue("flashnet");
    await swap.selectPair("BTC", "USDB");
    await swap.enterAmount(String(config.amountSats));
    await swap.waitForQuote(/Flashnet Orchestra/i);
    expect(await swap.reviewQuoteId()).not.toBe("");

    let primaryResult: Awaited<ReturnType<SwapPage["confirmAndWaitForSettlement"]>> | undefined;
    let afterPrimary: Awaited<ReturnType<typeof readFlashnetBalance>> | undefined;

    await withCleanupAfterPrimarySettlement(
      async (markPrimarySettled) => {
        primaryResult = await swap.confirmAndWaitForSettlement(config.settlementTimeoutMs);
        markPrimarySettled();
        expect(primaryResult).toMatchObject({ fromTicker: "BTC", toTicker: "USDB" });
        expect(rawAmountFromDisplay(primaryResult.toAmount, USDB_DECIMALS)).toBeGreaterThan(0n);

        afterPrimary = await waitForAdapterState(
          () => readFlashnetBalance(page),
          (snapshot) =>
            snapshot.balance < before.balance && snapshot.usdbBalance > before.usdbBalance,
          {
            label: "Flashnet BTC decrease and USDB increase after primary settlement",
            timeoutMs: config.settlementTimeoutMs,
          },
        );
        expect(afterPrimary.balance).toBeLessThan(before.balance);
        expect(afterPrimary.usdbBalance).toBeGreaterThan(before.usdbBalance);

        const primaryHistory = await page.evaluate(
          async (key) => (await chrome.storage.local.get(key))[key] as CrossChainOrderRecord[],
          STORAGE_KEYS.CROSSCHAIN_ORDER_HISTORY,
        );
        expect(
          primaryHistory.find((order) => order.orderId === primaryResult!.paymentHash),
        ).toMatchObject({
          direction: "swap",
          status: "completed",
          sourceChain: "spark",
          destChain: "spark",
          sourceAsset: "BTC",
          destToken: "USDB",
          sourceAmountRaw: String(config.amountSats),
          destAmountRaw: rawAmountFromDisplay(primaryResult.toAmount, USDB_DECIMALS).toString(),
        });

        await swap.backToWallet();
        await dashboard.goToActivityTab();
        await assertActivitySearch(page, primaryResult.paymentHash, ["BTC on Spark", "USDB"]);
      },
      async () => {
        const settledPrimary = primaryResult;
        if (!settledPrimary) {
          throw new Error("Flashnet cleanup was marked without a primary settlement result.");
        }

        // Protocol-permitted cleanup: reverse exactly the popup-confirmed USDB
        // output. The round trip returns principal while leaving only Orchestra fees.
        await dashboard.returnToDashboard(8, 60_000, TEST_PASSWORD);
        const cleanupBefore = afterPrimary ?? (await readFlashnetBalance(page));
        await dashboard.clickSwap();
        await swap.waitForInput();
        await swap.selectVenue("flashnet");
        await swap.selectPair("USDB", "BTC");
        await swap.enterAmount(settledPrimary.toAmount.replace(/,/g, ""));
        await swap.waitForQuote(/Flashnet Orchestra/i);
        const cleanupResult = await swap.confirmAndWaitForSettlement(config.settlementTimeoutMs);
        expect(cleanupResult).toMatchObject({ fromTicker: "USDB", toTicker: "BTC" });

        const afterCleanup = await waitForAdapterState(
          () => readFlashnetBalance(page),
          (snapshot) =>
            snapshot.usdbBalance < cleanupBefore.usdbBalance &&
            snapshot.balance > cleanupBefore.balance,
          {
            label: "reverse Flashnet cleanup settlement",
            timeoutMs: config.settlementTimeoutMs,
          },
        );
        expect(afterCleanup.usdbBalance).toBeLessThan(cleanupBefore.usdbBalance);
        expect(afterCleanup.balance).toBeGreaterThan(cleanupBefore.balance);
      },
    );
  });
});
