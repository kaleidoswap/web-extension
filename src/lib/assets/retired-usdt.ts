import { RETIRED_MUTINYNET_USDT_ID } from "@/lib/assets/known-assets";
import type { UnifiedAssetView } from "@/types/wallet";

/** Whether the wallet holds some of the Mutinynet USDT retired by RGB 0.11.2-rc.4. */
export function holdsRetiredUsdt(assets: readonly UnifiedAssetView[]): boolean {
  return assets.some(
    (a) =>
      a.asset_id === RETIRED_MUTINYNET_USDT_ID &&
      Math.max(a.balance.total, a.balance.settled, a.balance.future, a.balance.spendable) > 0,
  );
}
