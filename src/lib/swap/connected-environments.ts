import type { MakerV2State } from "@/lib/runtime/background-api-protocol";
import { SWAP_ENVIRONMENTS, type SwapEnvironment } from "@/lib/swap/environments";
import type { WalletAccounts } from "@/lib/wallet/accounts";

/** Networks that have at least one connected account able to swap, in display order. */
export function connectedSwapEnvironments(
  accounts: WalletAccounts,
  state: MakerV2State | null,
): SwapEnvironment[] {
  const found = new Set<SwapEnvironment>();
  for (const [id, account] of Object.entries(accounts)) {
    const environment = state?.swapEnvironments?.[id];
    if (account.connected && environment) found.add(environment);
  }
  return SWAP_ENVIRONMENTS.filter((environment) => found.has(environment));
}
