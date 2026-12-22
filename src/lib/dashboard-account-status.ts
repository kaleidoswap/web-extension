import type { WalletAccountId } from "@/lib/wallet/accounts";

interface LiquidStatusTabState {
  configured: boolean;
  connected: boolean;
}

/**
 * Keep Liquid's header position stable while a saved account reconnects.
 * Unconfigured users do not see the optional Liquid tab.
 */
export function shouldShowLiquidStatusTab(state: LiquidStatusTabState): boolean {
  return state.configured || state.connected;
}

/**
 * Per-account connectivity + query-health the dashboard derives its "degraded"
 * state from. `connected` is the socket/adapter flag; `failing` is true when any
 * of that account's balance/node-info queries is currently erroring.
 */
export interface AccountHealth {
  connected: boolean;
  failing: boolean;
}

export type DegradedAccountInput = Partial<Record<WalletAccountId, AccountHealth>>;

/**
 * Accounts that are *connected* but whose data queries are erroring — e.g.
 * Spark's `getBalance` timing out while the adapter still reports connected.
 *
 * This is the gap the dashboard needs to surface: a connected-but-failing
 * account otherwise shows a green "Ready" chip while its balances silently
 * never arrive, with the failure only visible in the console. A *disconnected*
 * account is not degraded — it has its own offline/error state.
 *
 * RGB_LN (RGB) and RGB_L1 remain separate: an indexer/WASM failure must not
 * mark the Lightning node unavailable, or vice versa.
 */
export function getDegradedAccountIds(input: DegradedAccountInput): Set<WalletAccountId> {
  const out = new Set<WalletAccountId>();
  for (const [id, health] of Object.entries(input) as [WalletAccountId, AccountHealth][]) {
    if (health?.connected && health.failing) out.add(id);
  }
  return out;
}

/**
 * Stable identity for a set of failing accounts, used to scope the banner's
 * dismissal: dismissing pins this key, and a *different* failure set produces a
 * different key so the banner re-appears on its own.
 */
export function getDegradedKey(labels: readonly string[]): string {
  return [...labels].sort().join(",");
}

/**
 * Headline for the degraded banner — names the account when exactly one is
 * failing, otherwise stays generic.
 */
export function getDegradedLabel(labels: readonly string[]): string {
  return labels.length === 1 ? labels[0] : "Some accounts";
}

/**
 * Whether to show the degraded banner. Suppressed while the wallet is still
 * connecting (protocols come up progressively during unlock, so transient
 * errors there are expected noise) and while the current failure set is the one
 * the user already dismissed.
 */
export function shouldShowDegradedBanner(params: {
  degradedCount: number;
  degradedKey: string;
  dismissedKey: string | null;
  isWalletUnlocking: boolean;
}): boolean {
  const { degradedCount, degradedKey, dismissedKey, isWalletUnlocking } = params;
  if (degradedCount === 0) return false;
  if (isWalletUnlocking) return false;
  return dismissedKey !== degradedKey;
}
