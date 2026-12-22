import { getAccountNetworkLabel } from "@/lib/wallet/networks";
import type { WalletAccounts } from "@/lib/wallet/accounts";

/**
 * Single source of truth for RGB connection status + copy, shared by the
 * Settings list tile and the RGB account hub so they can't drift. RGB is one
 * account with two connection modes: node-less (default) and RLN node (adds
 * Lightning). Node-less wins the "active" label when both somehow report
 * connected (they're mutually exclusive in practice).
 */
export type RgbStatusState = "ready" | "offline" | "optional";
export type RgbMode = "node-less" | "rln";

export interface RgbStatus {
  state: RgbStatusState;
  /** Active connection mode, or null when not connected. */
  mode: RgbMode | null;
  /** Display network of the active mode (e.g. "Mutinynet"), or null. */
  networkLabel: string | null;
  /** One-line description for the Settings list tile. */
  tileDescription: string;
  /** Short status for the hub header (e.g. "Connected · Node-less · Mutinynet"). */
  headerLabel: string;
}

export function getRgbStatus(
  accounts: Pick<WalletAccounts, "RGB" | "RGB_L1">,
  nodeInfo?: { alias?: string | null } | null,
): RgbStatus {
  const rln = accounts.RGB;
  const nodeless = accounts.RGB_L1;

  const state: RgbStatusState =
    rln.connected || nodeless.connected
      ? "ready"
      : rln.configured || nodeless.configured
        ? "offline"
        : "optional";

  const mode: RgbMode | null = nodeless.connected ? "node-less" : rln.connected ? "rln" : null;
  const active = nodeless.connected ? nodeless : rln.connected ? rln : null;
  const networkLabel = active ? getAccountNetworkLabel(active.network, active.id) : null;

  const tileDescription =
    mode === "node-less"
      ? "BTC and RGB assets on this device."
      : mode === "rln"
        ? `Connected via your RLN node${nodeInfo?.alias ? ` (${nodeInfo.alias})` : ""} — RGB + Lightning.`
        : state === "offline"
          ? "RGB is configured but currently offline."
          : "Self-custodial RGB assets & BTC on Bitcoin.";

  const headerLabel =
    mode === "node-less"
      ? `Connected · Node-less${networkLabel ? ` · ${networkLabel}` : ""}`
      : mode === "rln"
        ? "Connected · RLN node"
        : state === "offline"
          ? "Configured · offline"
          : "Not connected";

  return { state, mode, networkLabel, tileDescription, headerLabel };
}
