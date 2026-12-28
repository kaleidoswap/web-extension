import { expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RgbSendReview, type RgbSendReviewProps } from "@/components/rgb/RgbSendReview";
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/store/wallet-store", () => ({
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector({ accounts: { RGB_L1: { network: "mutinynet" } } }),
}));
const props: RgbSendReviewProps = {
  isConfirming: false,
  isPollingStatus: false,
  onBack: vi.fn(),
  displayAmount: 1,
  selectedAssetId: "rgb:selected",
  destination: "rgb:invoice",
  networkLabel: "RGB",
  estimatedFee: 1,
  feeRate: "1",
  decodedRgbInvoice: { asset_id: "rgb:other" },
  witnessAmountSat: 0,
  reviewLabels: {
    recipientReceives: "Receives",
    estimatedNetworkFee: "Fee",
    totalDeducted: "Total",
  },
  onConfirm: vi.fn(),
};
it("blocks confirmation and displays the mismatched contract error in red", () => {
  const html = renderToStaticMarkup(createElement(RgbSendReview, props));
  expect(html).toContain('role="alert" class="text-sm text-danger"');
  expect(html).toContain("This invoice requests a different RGB asset");
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="rgb-sign-and-send"/);
});
it("allows an any-asset invoice for the selected concrete contract", () => {
  const html = renderToStaticMarkup(
    createElement(RgbSendReview, { ...props, decodedRgbInvoice: {} }),
  );
  expect(html).toContain("Any RGB asset");
  expect(html).not.toContain("This invoice requests a different RGB asset");
  expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*data-testid="rgb-sign-and-send"/);
});
it("names a collectible's schema instead of RGB20", () => {
  const render = (selectedAsset: RgbSendReviewProps["selectedAsset"]) =>
    renderToStaticMarkup(
      createElement(RgbSendReview, { ...props, decodedRgbInvoice: {}, selectedAsset }),
    );
  const uda = render({ ticker: "KALEI", precision: 0, collectibleSchema: "Uda" });
  expect(uda).toContain("UDA · <span>Collectible</span>");
  expect(uda).not.toContain("RGB20");
  expect(render({ ticker: "CARDS", precision: 0, collectibleSchema: "Cfa" })).toContain(
    "CFA · <span>Collectible series</span>",
  );
  expect(render({ ticker: "USDT", precision: 6 })).toContain("RGB20 · 6 dec");
});
it("disables confirmation and offers a lower fee rate when dry run detects a fee shortfall", () => {
  const html = renderToStaticMarkup(
    createElement(RgbSendReview, {
      ...props,
      decodedRgbInvoice: {},
      shortfall: {
        kind: "lower-fee-rate",
        currentFeeRate: 16,
        suggestedFeeRate: 3,
        suggestedFeeSat: 678,
        colorableSats: 3200,
        estimatedRequiredSats: 3616,
        shortfallSats: 416,
      },
      onSelectFeeRate: vi.fn(),
    }),
  );
  expect(html).toContain('data-testid="rgb-send-shortfall"');
  expect(html).toContain("Use 3 sat/vB");
  expect(html).toContain("rgbPrepare.lowerFee");
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="rgb-sign-and-send"/);
});
it("asks to prepare the wallet in plain words when the send needs a slot", () => {
  const html = renderToStaticMarkup(
    createElement(RgbSendReview, {
      ...props,
      decodedRgbInvoice: {},
      shortfall: {
        kind: "needs-slot",
        currentFeeRate: 1,
        colorableSats: 0,
        estimatedRequiredSats: 1000,
      },
      onCreateUtxo: vi.fn(),
    }),
  );
  expect(html).toContain("rgbPrepare.title");
  expect(html).toContain('data-testid="rgb-shortfall-prepare"');
  expect(html).not.toMatch(/colorable|RGB slot/i);
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="rgb-sign-and-send"/);
});
