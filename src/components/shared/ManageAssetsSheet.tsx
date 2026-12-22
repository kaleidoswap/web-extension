import { useMemo } from "react";
import { trustedAssetLogo } from "@/lib/assets/known-assets";
import { AssetIcon, BottomSheet, Switch } from "kaleido-ui";
import { useWalletStore } from "@/store/wallet-store";
import type { WalletAccountId } from "@/lib/wallet/accounts";

// Both RGB backings (node-backed RGB and node-less RGB-L1) surface as one
// "RGB" asset card on the dashboard, so they share a label here too.
const ACCOUNT_LABEL: Record<WalletAccountId, string> = {
  RGB: "RGB",
  RGB_L1: "RGB",
  SPARK: "Spark",
  ARKADE: "Arkade",
  BARK: "Bark",
  LIQUID: "Liquid",
};

interface ManageAssetsSheetProps {
  open: boolean;
  onClose: () => void;
}

/**
 * MetaMask-style "manage token list" sheet: every non-BTC asset in the wallet
 * with a visibility switch. Toggling an asset off hides it from the dashboard
 * asset list (cosmetic only — balances are unaffected).
 */
export function ManageAssetsSheet({ open, onClose }: ManageAssetsSheetProps) {
  const assetInventory = useWalletStore((state) => state.assetInventory);
  const hiddenAssetIds = useWalletStore((state) => state.hiddenAssetIds);
  const setAssetHidden = useWalletStore((state) => state.setAssetHidden);

  // BTC entries are excluded — BTC is the wallet's primary asset and can't be
  // hidden. Dedupe by asset_id (the hide key), so an asset held on more than
  // one backing renders a single switch.
  const rows = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{
      asset_id: string;
      ticker: string;
      name: string;
      icon?: string;
      accountLabel: string;
    }> = [];
    for (const asset of assetInventory) {
      if (asset.isNativeBtc || asset.layer === "BTC_LIQUID") continue;
      if (seen.has(asset.asset_id)) continue;
      seen.add(asset.asset_id);
      list.push({
        asset_id: asset.asset_id,
        ticker: asset.ticker,
        name: asset.name || asset.ticker,
        icon: trustedAssetLogo(asset.accountId, asset.accountNetwork, asset.asset_id),
        accountLabel: ACCOUNT_LABEL[asset.accountId] ?? asset.accountId,
      });
    }
    return list.sort((a, b) => a.ticker.localeCompare(b.ticker));
  }, [assetInventory]);

  const hiddenAssetIdSet = useMemo(() => new Set(hiddenAssetIds), [hiddenAssetIds]);

  return (
    // The modal z-index ties with the fixed BottomNav in the built CSS; the
    // Dashboard renders this sheet after the nav so it paints on top.
    <BottomSheet
      open={open}
      onClose={onClose}
      title="Manage asset list"
      className="z-[var(--z-modal)]"
    >
      {rows.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">No assets to manage yet.</p>
      ) : (
        <ul className="mt-3 space-y-1">
          {rows.map((row) => (
            <li key={row.asset_id} className="flex items-center gap-3 rounded-lg px-1 py-2">
              <AssetIcon ticker={row.ticker} logoUri={row.icon} size={32} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold text-foreground">{row.ticker}</div>
                <div className="truncate text-xs text-muted-foreground">
                  {row.name} · {row.accountLabel}
                </div>
              </div>
              <Switch
                checked={!hiddenAssetIdSet.has(row.asset_id)}
                onCheckedChange={(checked) => void setAssetHidden(row.asset_id, !checked)}
              />
            </li>
          ))}
        </ul>
      )}
    </BottomSheet>
  );
}
