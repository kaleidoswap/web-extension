import type { NetworkType } from "@/hooks/use-deposit-generation";
import type { BtcReceiveAccount } from "@/lib/wallet/routing";

const BTC_DEPOSIT_NETWORKS: readonly NetworkType[] = [
  "onchain",
  "lightning",
  "spark",
  "arkade",
  "liquid",
];
// RGB_L1 is deliberately excluded: `walletChoice` only ever holds it folded
// onto "RGB" (see `applyMethodSelection` in DepositInvoiceGeneration), since
// kaleido-ui's account chips have no RGB-L1 slot to render it with.
const BTC_DEPOSIT_WALLET_CHOICES: readonly BtcReceiveAccount[] = ["RGB", "SPARK", "ARKADE"];

/**
 * Validate a persisted "last BTC deposit rail" against the current
 * connections before trusting it as a default — the account it names may
 * have been disconnected since it was saved.
 */
export function readValidBtcDepositRoute(
  route: { network: string; walletChoice: string; variant?: string } | null,
  accounts: Record<string, boolean>,
): {
  network: NetworkType;
  walletChoice: BtcReceiveAccount;
  variant?: "liquid" | "boarding";
} | null {
  if (!route) return null;
  if (!BTC_DEPOSIT_NETWORKS.includes(route.network as NetworkType)) return null;
  if (!BTC_DEPOSIT_WALLET_CHOICES.includes(route.walletChoice as BtcReceiveAccount)) return null;
  // L-BTC is its own rail: it is restorable while Liquid is connected, whatever
  // account the route names.
  if (route.variant === "liquid") {
    if (!accounts.LIQUID) return null;
    return {
      network: route.network as NetworkType,
      walletChoice: route.walletChoice as BtcReceiveAccount,
      variant: "liquid",
    };
  }
  // "RGB" stands for either backing: the RLN node, or the node-less RGB-L1
  // wallet that `applyMethodSelection` folds onto it. Checking the node alone
  // dropped the remembered rail for every RGB-L1 user.
  const connected =
    route.walletChoice === "RGB" ? accounts.RGB || accounts.RGB_L1 : accounts[route.walletChoice];
  if (!connected) return null;
  return {
    network: route.network as NetworkType,
    walletChoice: route.walletChoice as BtcReceiveAccount,
    ...(route.variant === "boarding" && route.walletChoice === "ARKADE"
      ? { variant: "boarding" as const }
      : {}),
  };
}
