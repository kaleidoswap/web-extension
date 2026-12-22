import { getKnownAsset, trustedAssetLogo } from "@/lib/assets/known-assets";
import type { UnifiedAssetView } from "@/types/wallet";
import type { ConnectionMap } from "@/lib/wallet/accounts";
import type { Asset } from "./amount-helpers";

export const ANY_RGB_ASSET_ID = "__any_rgb_asset__";
/** Receive USDT on RGB on-chain before the wallet holds it: a new RGB asset, shown as USDT. */
export const USDT_RGB_RECEIVE_ID = "__usdt_rgb_receive__";

const isRgbRow = (asset: UnifiedAssetView): boolean =>
  (asset.accountId === "RGB" || asset.accountId === "RGB_L1") && asset.assetFamily === "RGB";

/**
 * Owned non-BTC assets offered by the Receive picker. Each protocol's assets
 * are only deposit-able when its account is connected, so the user can't pick
 * an asset they couldn't actually receive.
 */
export function buildDepositPickerAssets(
  assetInventory: UnifiedAssetView[],
  isConnected: Pick<ConnectionMap, "RGB" | "RGB_L1" | "SPARK" | "ARKADE" | "LIQUID">,
): Asset[] {
  const owned = assetInventory.filter((asset) => {
    if (!asset.asset_id || asset.assetFamily === "BTC") return false;
    // RGB assets are receivable on either backing (L1 or RLN).
    if (isRgbRow(asset)) return isConnected.RGB || isConnected.RGB_L1;
    if (asset.accountId === "SPARK") return isConnected.SPARK;
    if (asset.accountId === "ARKADE") return isConnected.ARKADE;
    // Bark is BTC-only, and the kaleido-ui selector has no badge for it.
    if (asset.accountId === "BARK") return false;
    // Liquid assets (USDt…) — receivable when Liquid is connected. The
    // L-BTC policy row (layer BTC_LIQUID) is EXCLUDED: it's the unified
    // Bitcoin asset, deposited via the BTC card → Liquid destination chip.
    if (asset.accountId === "LIQUID") return isConnected.LIQUID && asset.layer !== "BTC_LIQUID";
    return false;
  });

  // RGB-L1 and RLN list the same contract under separate inventory keys; when
  // both report it, keep the RLN row (the active RGB account when both connect).
  const rgbLnIds = new Set(owned.filter((a) => a.accountId === "RGB").map((a) => a.asset_id));

  const assets: Asset[] = owned.flatMap((a) => {
    // Filtered out above; narrows the badge union kaleido-ui accepts.
    if (a.accountId === "BARK") return [];
    if (a.accountId === "RGB_L1" && rgbLnIds.has(a.asset_id)) return [];
    return [
      {
        asset_id: a.asset_id,
        ticker: a.ticker,
        name: a.name,
        icon: trustedAssetLogo(a.accountId, a.accountNetwork, a.asset_id),
        artworkAccount: a.accountId,
        artworkNetwork: a.accountNetwork,
        knownStablecoin: getKnownAsset(a.accountId, a.accountNetwork, a.asset_id)?.usdPeg,
        precision: a.precision ?? 8,
        // The kaleido-ui deposit selector only knows the 3 account badges; the
        // distinct RGB-L1 account isn't surfaced here yet, so fold it onto RGB.
        accountId: a.accountId === "RGB_L1" ? ("RGB" as const) : a.accountId,
        balance: a.balance?.spendable ?? a.balance?.available ?? a.balance?.total ?? 0,
      },
    ];
  });
  if (isConnected.RGB_L1)
    assets.unshift({
      asset_id: ANY_RGB_ASSET_ID,
      ticker: "RGB",
      name: "New RGB asset",
      precision: 0,
      accountId: "RGB",
    });
  return assets;
}
