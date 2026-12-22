import type { WalletAccountId, WalletAccounts } from "@/lib/wallet/accounts";

/** Accounts that can pay for sites, in the background's fallback order. */
const SITE_WALLET_ACCOUNTS: WalletAccountId[] = ["SPARK", "ARKADE", "RGB", "RGB_L1"];

export function siteWalletOptions(accounts: WalletAccounts): { id: string; label: string }[] {
  return SITE_WALLET_ACCOUNTS.filter((id) => accounts[id]?.configured).map((id) => ({
    id,
    label: accounts[id].label,
  }));
}
