import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

import {
  resolveFlashnetPopupConfig,
  resolveRlnLightningPopupConfig,
  resolveRlnSwapPopupConfig,
} from "../integration-e2e/helpers/live-config";
import {
  assertDistinctRlnNodePubkeys,
  rlnCleanupAmountFromSettlement,
  rlnSettledMsatToSatsDisplay,
} from "../integration-e2e/helpers/live-popup";
import { mapRlnSwapActivityItem } from "@/components/activity/use-activity-data";

const packageJson = JSON.parse(readFileSync("package.json", "utf8")) as {
  scripts: Record<string, string>;
};
const fundedSpecSources = [
  "tests/integration-e2e/flashnet-live-popup-swap.spec.ts",
  "tests/integration-e2e/rln-maker-live-popup-swap.spec.ts",
  "tests/integration-e2e/rln-lightning-live-popup.spec.ts",
].map((path) => readFileSync(path, "utf8"));
const flashnetSpecSource = fundedSpecSources[0];
const rlnMakerSpecSource = fundedSpecSources[1];
const rlnLightningSpecSource = fundedSpecSources[2];
const rlnSettledLegHelperSource = rlnLightningSpecSource.slice(
  rlnLightningSpecSource.indexOf("async function assertSettledLeg"),
  rlnLightningSpecSource.indexOf("async function assertPaymentActivity"),
);
const livePopupHelperSource = readFileSync("tests/integration-e2e/helpers/live-popup.ts", "utf8");
const cleanupHelperSource = livePopupHelperSource.slice(
  livePopupHelperSource.indexOf("export async function withCleanupAfterPrimarySettlement"),
  livePopupHelperSource.indexOf("export async function sendExtensionMessage"),
);
const activityDetailsSource = readFileSync(
  "src/components/activity/ActivityDetailsPanel.tsx",
  "utf8",
);
const onboardingPageSource = readFileSync("tests/helpers/page-objects/onboarding.ts", "utf8");

describe("live popup integration contracts", () => {
  it("does not record credential-bearing funded popup sessions", () => {
    for (const source of fundedSpecSources) {
      expect(source).toContain("test.describe.configure({ retries: 0 });");
      expect(source).toContain('trace: "off"');
      expect(source).toContain('screenshot: "off"');
      expect(source).toContain('video: "off"');
    }
    expect(onboardingPageSource).toContain("newCDPSession");
    expect(onboardingPageSource).not.toContain(
      "this.fill(this.selectors.importScreen.mnemonicInput, mnemonic)",
    );
  });

  it("wires every funded reverse leg to cleanup after its settlement proof", () => {
    expect(cleanupHelperSource).toContain("finally {");
    expect(cleanupHelperSource).toContain("new AggregateError");
    for (const source of fundedSpecSources) {
      expect(source).toContain("withCleanupAfterPrimarySettlement");
    }
    expect(flashnetSpecSource).toMatch(
      /confirmAndWaitForSettlement\(config\.settlementTimeoutMs\);\s*markPrimarySettled\(\);/,
    );
    expect(rlnMakerSpecSource).toMatch(
      /settledPrimary = primarySwapSet\.taker\.find\([\s\S]*?\)!;\s*markPrimarySettled\(\);/,
    );
    expect(rlnMakerSpecSource.indexOf("markPrimarySettled();")).toBeLessThan(
      rlnMakerSpecSource.indexOf("expect(primaryResult).toMatchObject"),
    );
    expect(rlnMakerSpecSource.indexOf("markPrimarySettled();")).toBeLessThan(
      rlnMakerSpecSource.indexOf("expect(isRlnSwapSettled(settledPrimary.status))"),
    );
    expect(rlnLightningSpecSource).toMatch(
      /legOne = await assertSettledLeg\(\{[\s\S]*?onSettled: markPrimarySettled,[\s\S]*?\}\);/,
    );
    expect(rlnSettledLegHelperSource).toContain("onSettled?: () => void;");
    expect(rlnSettledLegHelperSource.indexOf("params.onSettled?.();")).toBeGreaterThan(
      rlnSettledLegHelperSource.indexOf("const sent ="),
    );
    expect(rlnSettledLegHelperSource.indexOf("params.onSettled?.();")).toBeLessThan(
      rlnSettledLegHelperSource.indexOf("expect(Math.floor"),
    );
  });

  describe("Flashnet popup swap", () => {
    it("is explicitly gated and names the funded prerequisite without exposing it", () => {
      expect(resolveFlashnetPopupConfig({})).toEqual({
        enabled: false,
        skipReason:
          "FLASHNET_POPUP_INTEGRATION is not true; the funded Flashnet popup suite is opt-in.",
      });

      expect(() => resolveFlashnetPopupConfig({ FLASHNET_POPUP_INTEGRATION: "true" })).toThrow(
        /FLASHNET_MNEMONIC/,
      );

      const config = resolveFlashnetPopupConfig({
        FLASHNET_POPUP_INTEGRATION: "true",
        FLASHNET_MNEMONIC: "test mnemonic kept out of diagnostics",
        FLASHNET_SWAP_AMOUNT_SATS: "2500",
      });

      expect(config).toMatchObject({
        enabled: true,
        amountSats: 2500,
        fromTicker: "BTC",
        toTicker: "USDB",
      });
      expect(JSON.stringify(config)).not.toContain("test mnemonic");
    });

    it("is reachable through a dedicated package script", () => {
      expect(packageJson.scripts["test:integration-e2e:flashnet-live-popup"]).toContain(
        "flashnet-live-popup-swap.spec.ts",
      );
    });
  });

  describe("maker/RLN popup swap", () => {
    it("proves the atomic swap row instead of a same-hash Lightning payment leg", () => {
      expect(rlnMakerSpecSource).toContain("assertSwapActivity");
      expect(rlnMakerSpecSource).not.toContain(
        "assertActivitySearch(page, primaryResult.paymentHash",
      );
      expect(rlnMakerSpecSource).toContain("inputAmount:");
      expect(livePopupHelperSource).toContain('getByRole("tab", { name: /Swaps/i })');
      expect(livePopupHelperSource).toContain('[data-testid="activity-swap-row"]');
      expect(livePopupHelperSource).toContain(
        "getByText(`-${expected.inputAmount}`, { exact: true })",
      );
      expect(livePopupHelperSource).not.toContain('locator(":scope > div > div")');
      expect(livePopupHelperSource).toContain("`${expected.fromTicker} → ${expected.toTicker}`");
      expect(activityDetailsSource).toContain('"activity-swap-row"');
      expect(activityDetailsSource).toContain('label="Swap"');
    });

    it("reverses the authoritative settled raw RGB amount instead of popup display output", () => {
      expect(rlnMakerSpecSource).toMatch(
        /rlnCleanupAmountFromSettlement\(\s*settledPrimary\.qty_to,\s*rgbSide\.precision,?\s*\)/,
      );
      expect(rlnMakerSpecSource).not.toContain(
        'swap.enterAmount(primaryResult.toAmount.replace(/,/g, ""))',
      );
      expect(rlnCleanupAmountFromSettlement(123_456_789, 8)).toBe("1.23456789");
      expect(rlnCleanupAmountFromSettlement(120_000_000, 8)).toBe("1.2");
      expect(rlnCleanupAmountFromSettlement("9007199254740993", 8)).toBe("90071992.54740993");
      expect(rlnSettledMsatToSatsDisplay("9007199254740993")).toBe("9,007,199,254,740");
      expect(() => rlnCleanupAmountFromSettlement(Number.MAX_SAFE_INTEGER + 1, 8)).toThrow(
        /safe integer/,
      );
    });

    it("requires an explicit live node and RGB asset while keeping auth out of config", () => {
      expect(resolveRlnSwapPopupConfig({})).toEqual({
        enabled: false,
        skipReason: "RLN_SWAP_INTEGRATION is not true; the funded maker/RLN popup suite is opt-in.",
      });

      expect(() => resolveRlnSwapPopupConfig({ RLN_SWAP_INTEGRATION: "true" })).toThrow(
        /RLN_PRIMARY_NODE_URL/,
      );
      expect(() =>
        resolveRlnSwapPopupConfig({
          RLN_SWAP_INTEGRATION: "true",
          RLN_PRIMARY_NODE_URL: "https://node.invalid",
        }),
      ).toThrow(/RLN_SWAP_ASSET_TICKER/);

      const config = resolveRlnSwapPopupConfig({
        RLN_SWAP_INTEGRATION: "true",
        RLN_PRIMARY_NODE_URL: "https://node.invalid",
        RLN_PRIMARY_BISCUIT: "secret auth material",
        RLN_SWAP_ASSET_TICKER: "USDT",
        RLN_SWAP_AMOUNT_SATS: "3000",
      });
      expect(config).toMatchObject({
        enabled: true,
        amountSats: 3000,
        fromTicker: "BTC",
        toTicker: "USDT",
      });
      expect(JSON.stringify(config)).not.toContain("secret auth material");
      expect(JSON.stringify(config)).not.toContain("node.invalid");
    });

    it("maps an RLN BTC-to-token swap to the outbound BTC input leg", () => {
      const item = mapRlnSwapActivityItem(
        {
          qty_from: 3_000_000,
          qty_to: 1_250_000,
          from_asset: null,
          to_asset: "rgb:asset-1",
          payment_hash: "atomic-payment-hash",
          status: "Succeeded",
          requested_at: 1_700_000_000,
          expires_at: 1_700_000_300,
          completed_at: 1_700_000_030,
        },
        "taker",
        {
          "rgb:asset-1": { ticker: "USDT", precision: 6, name: "Tether USD" },
        },
      );

      expect(item).toMatchObject({
        id: "rln-swap-taker-atomic-payment-hash",
        type: "swap",
        status: "confirmed",
        paymentHash: "atomic-payment-hash",
        txid: "atomic-payment-hash",
        amount: "3,000",
        asset: "BTC",
        assetTicker: "sats",
        rawSats: 3_000n,
        from: "BTC",
        to: "USDT",
        layer: "RGB-LN",
      });
    });

    it("does not display a false exact RLN amount from an already-rounded unsafe number", () => {
      const item = mapRlnSwapActivityItem(
        {
          qty_from: 9_007_199_254_740_992,
          qty_to: 2_500_000,
          from_asset: "rgb:precise-asset",
          to_asset: null,
          payment_hash: "reverse-atomic-payment-hash",
          status: "Succeeded",
          requested_at: 1_700_000_000,
          expires_at: 1_700_000_300,
          completed_at: 1_700_000_030,
        },
        "taker",
        {
          "rgb:precise-asset": {
            ticker: "PRECISE",
            precision: 18,
            name: "Precise token",
          },
        },
      );

      expect(item).toMatchObject({
        amount: "Amount unavailable",
        asset: "rgb:precise-asset",
        assetName: "Precise token",
        assetTicker: "PRECISE",
        assetPrecision: 18,
        rawSats: undefined,
        from: "PRECISE",
        to: "BTC",
      });
      expect(item.amount).not.toContain("9007199254740992");
    });

    it("is reachable through a dedicated package script", () => {
      expect(packageJson.scripts["test:integration-e2e:rln-maker-swap"]).toContain(
        "rln-maker-live-popup-swap.spec.ts",
      );
    });
  });

  describe("RLN Lightning popup payments", () => {
    it("rejects two endpoint configs that resolve to the same RLN pubkey", () => {
      expect(() =>
        assertDistinctRlnNodePubkeys("02ABCDEF0123456789", "  02abcdef0123456789  "),
      ).toThrow(/same RLN node identity/i);
      expect(() =>
        assertDistinctRlnNodePubkeys("02abcdef0123456789", "03abcdef0123456789"),
      ).not.toThrow();
      expect(rlnLightningSpecSource).toContain("assertDistinctRlnNodePubkeys");
      expect(rlnLightningSpecSource).toMatch(
        /assertDistinctRlnNodePubkeys\(\s*primaryPubkey,\s*counterpartyPubkey/,
      );
    });

    it("requires two distinct live nodes and omits their auth material", () => {
      expect(resolveRlnLightningPopupConfig({})).toEqual({
        enabled: false,
        skipReason:
          "RLN_LIGHTNING_INTEGRATION is not true; the funded two-node Lightning popup suite is opt-in.",
      });
      expect(() => resolveRlnLightningPopupConfig({ RLN_LIGHTNING_INTEGRATION: "true" })).toThrow(
        /RLN_PRIMARY_NODE_URL/,
      );
      expect(() =>
        resolveRlnLightningPopupConfig({
          RLN_LIGHTNING_INTEGRATION: "true",
          RLN_PRIMARY_NODE_URL: "https://one.invalid",
          RLN_COUNTERPARTY_NODE_URL: "https://one.invalid",
        }),
      ).toThrow(/distinct/);

      const config = resolveRlnLightningPopupConfig({
        RLN_LIGHTNING_INTEGRATION: "true",
        RLN_PRIMARY_NODE_URL: "https://one.invalid",
        RLN_COUNTERPARTY_NODE_URL: "https://two.invalid",
        RLN_PRIMARY_BISCUIT: "primary secret",
        RLN_COUNTERPARTY_BISCUIT: "counterparty secret",
        RLN_LN_AMOUNT_SATS: "1500",
      });
      expect(config).toMatchObject({ enabled: true, amountSats: 1500 });
      expect(JSON.stringify(config)).not.toMatch(/secret|one\.invalid|two\.invalid/);
    });

    it("is reachable through a dedicated package script", () => {
      expect(packageJson.scripts["test:integration-e2e:rln-lightning"]).toContain(
        "rln-lightning-live-popup.spec.ts",
      );
    });
  });
});
