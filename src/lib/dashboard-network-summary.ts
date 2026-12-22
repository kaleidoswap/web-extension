import type { NodeInfoResponse } from "@/lib/runtime/background-api-protocol";
import type { ProtocolStatus } from "@/lib/wallet/state";
import type { WalletAccountId, WalletAccounts } from "@/lib/wallet/accounts";
import type { UnifiedAssetView } from "@/types/wallet";

export type DashboardConnectionStatus =
  "connected" | "connecting" | "unavailable" | "not-configured" | "error";

interface DashboardConnectionStatusInput {
  configured: boolean;
  adapterConnected: boolean;
  adapterStatus: ProtocolStatus;
  requiresNodeReadiness?: boolean;
  nodeInfo?: NodeInfoResponse | null;
  nodeInfoLoading?: boolean;
  nodeInfoError?: Error | null;
  walletUnlocking: boolean;
}

function hasLiveNodeIdentity(nodeInfo: NodeInfoResponse | null | undefined): boolean {
  if (!nodeInfo) return false;

  return Boolean(
    nodeInfo.pubkey ||
    nodeInfo.id ||
    nodeInfo.alias ||
    nodeInfo.network ||
    typeof nodeInfo.synced_to_chain === "boolean" ||
    typeof nodeInfo.block_height === "number" ||
    typeof nodeInfo.blockHeight === "number",
  );
}

/**
 * Derive the dashboard status from live adapter/query state.
 *
 * Configuration only says that reconnect information exists. In particular,
 * RGB_LN is not connected until both the adapter and a real node-info response
 * are ready.
 */
export function deriveDashboardConnectionStatus({
  configured,
  adapterConnected,
  adapterStatus,
  requiresNodeReadiness = false,
  nodeInfo,
  nodeInfoLoading = false,
  nodeInfoError = null,
  walletUnlocking,
}: DashboardConnectionStatusInput): DashboardConnectionStatus {
  if (adapterConnected) {
    if (!requiresNodeReadiness) return "connected";
    if (nodeInfoError) return "unavailable";
    if (hasLiveNodeIdentity(nodeInfo)) return "connected";
    if (nodeInfoLoading) return "connecting";
    return "unavailable";
  }

  if (adapterStatus === "connecting" || (walletUnlocking && configured)) {
    return "connecting";
  }
  if (adapterStatus === "error") return "error";
  if (configured) return "unavailable";
  return "not-configured";
}

/**
 * Pick the one RGB backing the dashboard may expose. A connected backing wins
 * over stale configuration from the inactive one.
 */
export function getActiveDashboardRgbAccountId(
  accounts: WalletAccounts,
): Extract<WalletAccountId, "RGB" | "RGB_L1"> {
  if (accounts.RGB.connected && !accounts.RGB_L1.connected) return "RGB";
  if (accounts.RGB_L1.connected && !accounts.RGB.connected) return "RGB_L1";
  if (accounts.RGB.connected) return "RGB";

  if (accounts.RGB.status === "connecting") return "RGB";
  if (accounts.RGB_L1.status === "connecting") return "RGB_L1";
  if (accounts.RGB.configured && !accounts.RGB_L1.configured) return "RGB";
  return "RGB_L1";
}

/** Keep the inactive RGB backing out even while the store replaces its slice. */
export function getVisibleDashboardRgbAssets(
  inventory: UnifiedAssetView[],
  activeRgbAccountId: Extract<WalletAccountId, "RGB" | "RGB_L1">,
): UnifiedAssetView[] {
  const protocol = activeRgbAccountId === "RGB" ? "RGB_LN" : "RGB_L1";
  return inventory.filter(
    (asset) =>
      asset.protocol === protocol &&
      asset.accountId === activeRgbAccountId &&
      asset.assetFamily === "RGB",
  );
}

/** Backing-qualified keys prevent a warm RLN balance from hydrating RGB_L1. */
export function getRgbBalanceCacheKey(
  accountId: Extract<WalletAccountId, "RGB" | "RGB_L1">,
): string {
  return `balance:onchain:${accountId === "RGB" ? "RGB_LN" : "RGB_L1"}`;
}
