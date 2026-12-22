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
