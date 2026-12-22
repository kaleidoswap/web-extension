import { isKnownUsdtAsset } from "@/lib/assets/known-assets";
import type { WalletAsset } from "@/types/wallet";

/** What the wallet holds of USDT over RGB: it decides whether the home card shows. */
export interface UsdtSummary {
  /** Some known RGB USDT is held, confirmed or still incoming. */
  holdsRgbUsdt: boolean;
  /** The RGB USDT contract the wallet knows, if any: receives go there. */
  rgbAssetId: string | null;
}

/**
 * Look at the known Tether contracts only: tickers are issuer-chosen, so a
 * token calling itself USDT never counts. A hidden contract still counts as
 * held: hiding a card must not bring the sign-up card back.
 */
export function summarizeUsdt(
  rgbAssets: readonly WalletAsset[],
  accountId: "RGB" | "RGB_L1",
  network: string,
): UsdtSummary {
  let holdsRgbUsdt = false;
  let rgbAssetId: string | null = null;

  for (const asset of rgbAssets) {
    if (!isKnownUsdtAsset(accountId, network, asset.asset_id)) continue;
    const bal = asset.balance as Record<string, number> | undefined;
    const held = Math.max(
      Number(bal?.future || 0),
      Number(bal?.settled || 0),
      Number(bal?.spendable || 0),
      Number(bal?.total || 0),
    );
    if (held + Number(bal?.offchain_outbound || 0) > 0) holdsRgbUsdt = true;
    rgbAssetId ??= asset.asset_id;
  }

  return { holdsRgbUsdt, rgbAssetId };
}
