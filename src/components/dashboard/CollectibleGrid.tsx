import { Icon } from "kaleido-ui";
import { isRenderableRgbVideo } from "@/hooks/use-rgb-media";
import { formatDisplayAssetAmount } from "@/lib/assets/amounts";
import type { UnifiedAssetView } from "@/types/wallet";

/** RGB collectibles (UDA, CFA) as an image grid; a CFA shows how many units the wallet holds. */
export function CollectibleGrid({
  assets,
  imageUrls,
  balanceVisible,
  onOpen,
}: {
  assets: UnifiedAssetView[];
  imageUrls: ReadonlyMap<string, string>;
  balanceVisible: boolean;
  onOpen: (asset: UnifiedAssetView) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3" data-testid="collectible-grid">
      {assets.map((asset) => {
        const url = imageUrls.get(asset.asset_id);
        const owned = asset.balance.future || asset.balance.total || 0;
        const isSeries = asset.collectible?.schema === "Cfa";
        return (
          <button
            key={asset.key}
            type="button"
            onClick={() => onOpen(asset)}
            data-testid="collectible-tile"
            className="group overflow-hidden rounded-2xl bg-card text-left transition-colors hover:bg-white/[0.06]"
          >
            <div className="relative aspect-square w-full bg-black/30">
              {url && isRenderableRgbVideo(asset.collectible?.media) ? (
                <video
                  src={url}
                  aria-label={asset.name}
                  muted
                  loop
                  playsInline
                  autoPlay
                  data-testid="collectible-video"
                  className="size-full object-cover"
                />
              ) : url ? (
                <img src={url} alt={asset.name} className="size-full object-cover" />
              ) : (
                <div className="flex size-full items-center justify-center text-muted-foreground">
                  <Icon name="token" className="text-icon-lg" />
                </div>
              )}
              {isSeries && balanceVisible && (
                <span className="absolute right-2 top-2 rounded-full bg-black/60 px-2 py-0.5 text-xxs font-bold text-white">
                  ×{formatDisplayAssetAmount(owned, asset.precision || 0)}
                </span>
              )}
            </div>
            <div className="px-2.5 py-2">
              <p className="truncate text-xs font-semibold text-white/90">{asset.name}</p>
              <p className="truncate text-xxs text-muted-foreground">
                {isSeries ? "Collectible series" : asset.ticker}
              </p>
            </div>
          </button>
        );
      })}
    </div>
  );
}
