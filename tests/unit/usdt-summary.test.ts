import { describe, expect, it } from "vitest";
import { summarizeUsdt } from "@/components/dashboard/usdt-summary";
import type { WalletAsset } from "@/types/wallet";

const RGB_USDT = "rgb:Qk7UxhdW-SSeWzGK-r~_ujxS-PqGIAtt-qopmL0H-DBZNO5s";
const FAUCET_USDT = "rgb:rHl0WnFw-o_q5Ms6-iBo5mbV-v4V_Wmg-_UY93Ya-fQLQ7Vo";

const rgb = (asset_id: string, balance: Record<string, number>) =>
  ({ asset_id, ticker: "USDT", name: "Tether", precision: 6, balance }) as unknown as WalletAsset;

const summarizeMutinynet = (assets: WalletAsset[]) => summarizeUsdt(assets, "RGB_L1", "mutinynet");

describe("summarizeUsdt", () => {
  it("holds USDT once a known contract has a balance", () => {
    const s = summarizeMutinynet([rgb(RGB_USDT, { spendable: 2_500_000, settled: 2_500_000 })]);
    expect(s).toEqual({ holdsRgbUsdt: true, rgbAssetId: RGB_USDT });
  });

  it("counts the Mutinynet faucet's on-chain USDT (BFA)", () => {
    const s = summarizeMutinynet([rgb(FAUCET_USDT, { spendable: 100_000_000 })]);
    expect(s).toEqual({ holdsRgbUsdt: true, rgbAssetId: FAUCET_USDT });
  });

  it("counts an unconfirmed incoming amount", () => {
    expect(
      summarizeMutinynet([rgb(RGB_USDT, { future: 5_000_000, spendable: 0 })]).holdsRgbUsdt,
    ).toBe(true);
  });

  it("counts USDT that is only on Lightning", () => {
    expect(
      summarizeUsdt([rgb(RGB_USDT, { offchain_outbound: 1_000_000 })], "RGB", "signet")
        .holdsRgbUsdt,
    ).toBe(true);
  });

  it("ignores tokens that only call themselves USDT", () => {
    const s = summarizeMutinynet([rgb("rgb:fake", { spendable: 9_000_000 })]);
    expect(s).toEqual({ holdsRgbUsdt: false, rgbAssetId: null });
  });

  it("keeps offering the card for an emptied USDT contract, receiving into it", () => {
    const s = summarizeMutinynet([rgb(RGB_USDT, { spendable: 0 })]);
    expect(s).toEqual({ holdsRgbUsdt: false, rgbAssetId: RGB_USDT });
  });
});
