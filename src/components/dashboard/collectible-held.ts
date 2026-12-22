import type { UnifiedAssetView } from "@/types/wallet";

/** A collectible the wallet still holds, or is receiving. */
export function isHeldCollectible(asset: UnifiedAssetView): boolean {
  const b = asset.balance;
  return Math.max(b.total || 0, b.future || 0, b.settled || 0, b.pending || 0) > 0;
}
