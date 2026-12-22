import { useWalletStore } from "@/store/wallet-store";
import type { ConnectionMap } from "@/lib/wallet/accounts";
import { parseAssetAmount, type Asset } from "@/components/deposit/amount-helpers";

export function getConnectedAccountsSnapshot(): ConnectionMap {
  const { accounts } = useWalletStore.getState();
  return {
    RGB: accounts.RGB.connected,
    RGB_L1: accounts.RGB_L1.connected,
    SPARK: accounts.SPARK.connected,
    ARKADE: accounts.ARKADE.connected,
    BARK: accounts.BARK?.connected ?? false,
    LIQUID: accounts.LIQUID.connected,
  };
}

export function getEnteredDepositAmount(amount: string, asset: Asset | null): number {
  // A blank field explicitly leaves the amount to the sender.
  if (!amount.trim()) return 0;
  const units = parseAssetAmount(amount, asset);
  if (!Number.isSafeInteger(units)) throw new Error("Amount too high");
  if (units <= 0) throw new Error("Invalid amount");
  return units;
}
