import { expect, it } from "vitest";
import { officialUsdtAmount } from "@/confirmation-popup/rgb-amount";
import { USDT_RGB_CONTRACT_IDS } from "@/lib/assets/known-assets";

const { mainnet, signet } = USDT_RGB_CONTRACT_IDS;

it.each([
  [mainnet, 25_000_000, "25 USDT"],
  [signet, 1_500_000, "1.5 USDT"],
  [mainnet, 1, "0.000001 USDT"],
  [mainnet, 1_234_000_000, "1,234 USDT"],
  [mainnet, 0, "0 USDT"],
])("shows %s x %s as %s", (id, units, text) => {
  expect(officialUsdtAmount(id, units)).toBe(text);
});

it("names no other contract USDT", () => {
  expect(officialUsdtAmount("rgb:2dkSTbr-jFhznbPmo-TQafzswCN", 25_000_000)).toBeNull();
  expect(officialUsdtAmount(mainnet.toLowerCase(), 25_000_000)).toBeNull();
  expect(officialUsdtAmount(undefined, 1)).toBeNull();
});

it("never invents an amount", () => {
  for (const units of [undefined, null, "?", 1.5, -1]) {
    expect(officialUsdtAmount(mainnet, units)).toBeNull();
  }
});
