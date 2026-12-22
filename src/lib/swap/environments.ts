import { mutinynetMakerLane } from "./maker-endpoints";
import type { WalletAccountId, WalletAccounts } from "@/lib/wallet/accounts";

export const SWAP_ENVIRONMENTS = ["mainnet", "signet", "mutinynet"] as const;
export type SwapEnvironment = (typeof SWAP_ENVIRONMENTS)[number];
/** The networks a user can swap on: mainnet, and the test network KaleidoSwap's
 * own maker serves (Mutinynet). No maker serves
 * public Signet, so it is never offered. */
export const SWAP_NETWORK_CHOICES = [
  "mainnet",
  "mutinynet",
] as const satisfies readonly SwapEnvironment[];
export type SwapNetworkChoice = (typeof SWAP_NETWORK_CHOICES)[number];
export function isSwapNetworkChoice(value: unknown): value is SwapNetworkChoice {
  return SWAP_NETWORK_CHOICES.includes(value as SwapNetworkChoice);
}
export const SWAP_ENVIRONMENT_LABELS: Record<SwapEnvironment, string> = {
  mainnet: "Mainnet",
  signet: "Signet",
  mutinynet: "Mutinynet",
};

/** Do not fold public Signet, custom Signets or regtest into Mutinynet. */
export function swapEnvironment(network: unknown): SwapEnvironment | null {
  if (typeof network !== "string") return null;
  const value = network.toLowerCase();
  if (value === "bitcoin") return "mainnet";
  return SWAP_ENVIRONMENTS.includes(value as SwapEnvironment) ? (value as SwapEnvironment) : null;
}

/** Legacy Arkade `signet` is our pinned Mutinynet deployment. Liquid Testnet
 * belongs to the maker's Mutinynet corridor, never to public Bitcoin Signet. */
export function accountSwapEnvironment(account: string, network: unknown): SwapEnvironment | null {
  if (account === "ARKADE" && network === "signet") return "mutinynet";
  if (account === "LIQUID" && network === "testnet") return "mutinynet";
  return swapEnvironment(network);
}

/** Exact deployment identity, not a substring such as `signet` in an arbitrary URL. */
export function makerSwapEnvironment(url: string | null): SwapEnvironment | null {
  return mutinynetMakerLane(url) ? "mutinynet" : null;
}

export function makerAccountId(account: string): WalletAccountId | null {
  if (account === "RGB_LN") return "RGB";
  return ["RGB_L1", "SPARK", "ARKADE", "LIQUID", "RGB", "BARK"].includes(account)
    ? (account as WalletAccountId)
    : null;
}

export function accountInSwapEnvironment(
  accounts: WalletAccounts,
  account: string,
  environment: SwapEnvironment,
): boolean {
  const id = makerAccountId(account);
  return (
    id !== null &&
    accounts[id].connected &&
    accountSwapEnvironment(id, accounts[id].network) === environment
  );
}

export function assertSameSwapEnvironment(
  provider: SwapEnvironment | null,
  ...accounts: (SwapEnvironment | null)[]
): void {
  if (
    !provider ||
    !accounts.length ||
    accounts.some((environment) => environment === null || environment !== provider)
  ) {
    throw new Error("Swap networks do not match or could not be verified. Review the swap again.");
  }
}

export interface ArkadeSwapEnvironmentContext {
  environment: SwapEnvironment;
  account: string;
}
