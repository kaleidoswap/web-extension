import type { UnifiedAssetView } from "@/types/wallet";
import type { WalletAccountId } from "@/lib/wallet/accounts";
import { isKnownUsdtAsset } from "@/lib/assets/known-assets";

/** The other backings of the unified USDT card, for the asset the user opened. */
export function findUsdtCounterparts(
  inventory: readonly UnifiedAssetView[],
  selected: { assetId: string; accountId: WalletAccountId | null; network: string | undefined },
  options: {
    rgbAccountId: "RGB" | "RGB_L1";
    liquidConnected: boolean;
    hiddenAssetIds: ReadonlySet<string>;
  },
): UnifiedAssetView[] {
  const { accountId, assetId, network } = selected;
  if (!accountId || !isKnownUsdtAsset(accountId, network, assetId)) return [];
  const selectedIsLiquid = accountId === "LIQUID";

  return inventory.filter((view) => {
    if (options.hiddenAssetIds.has(view.asset_id)) return false;
    if ((network === "mainnet") !== (view.accountNetwork === "mainnet")) return false;
    if (selectedIsLiquid ? view.accountId !== options.rgbAccountId : view.accountId !== "LIQUID") {
      return false;
    }
    if (view.accountId === "LIQUID" && !options.liquidConnected) return false;
    return isKnownUsdtAsset(view.accountId, view.accountNetwork, view.asset_id);
  });
}

/** The balance the dashboard card shows for a backing, in its own base units. */
export function usdtBackingBalance(view: UnifiedAssetView): number {
  const bal = view.balance;
  if (view.accountId === "LIQUID") {
    return Number(bal.spendable || bal.available || bal.total || 0);
  }
  // RLN reports the on-chain RGB amount in `future`; node-less RGB-L1 has no
  // Lightning split, so its whole balance is on-chain.
  const offChain = Number(bal.offchain_outbound || 0);
  const onChain =
    Number(bal.future || 0) ||
    (offChain === 0 ? Number(bal.spendable ?? bal.settled ?? bal.total ?? 0) : 0);
  return onChain + offChain;
}

/** The part of a backing that can be spent now, in its own base units. */
export function usdtBackingSpendable(view: UnifiedAssetView): number {
  const bal = view.balance;
  if (view.accountId === "LIQUID") return Number(bal.spendable ?? bal.available ?? 0);
  return Number(bal.spendable ?? 0) + Number(bal.offchain_outbound || 0);
}

/** Convert an amount between two precisions, rounding to the target's base unit. */
export function rescaleAmount(amount: number, from: number, to: number): number {
  return Math.round((amount / Math.pow(10, from)) * Math.pow(10, to));
}
