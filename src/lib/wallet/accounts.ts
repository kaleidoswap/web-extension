import type { ProtocolStatus, WalletStatus } from "@/lib/wallet/state";
import {
  DEFAULT_ACCOUNT_NETWORKS,
  type WalletAccountNetwork,
  type WalletAccountNetworkMap,
} from "@/lib/wallet/networks";

export type WalletAccountId = "RGB" | "RGB_L1" | "SPARK" | "ARKADE" | "BARK" | "LIQUID";
export type WalletReadiness =
  "uninitialized" | "locked" | "unlocking" | "ready" | "degraded" | "error";

export interface WalletAccountState {
  id: WalletAccountId;
  label: string;
  optional: boolean;
  configured: boolean;
  connected: boolean;
  status: ProtocolStatus;
  network: WalletAccountNetwork;
  networkChangedAt: number | null;
}

export type WalletAccounts = Record<WalletAccountId, WalletAccountState>;

const ACCOUNT_LABELS: Record<WalletAccountId, string> = {
  RGB: "RGB & Lightning",
  RGB_L1: "RGB on-chain",
  SPARK: "Spark",
  ARKADE: "Arkade",
  BARK: "Bark",
  LIQUID: "Liquid",
};

function buildAccount(
  id: WalletAccountId,
  status: ProtocolStatus,
  configured: boolean,
  optional: boolean,
  networkConfig: WalletAccountNetworkMap[WalletAccountId],
): WalletAccountState {
  return {
    id,
    label: ACCOUNT_LABELS[id],
    optional,
    configured,
    connected: status === "connected",
    status,
    network: networkConfig.network,
    networkChangedAt: networkConfig.networkChangedAt,
  };
}

export function deriveWalletAccounts(params: {
  protocols: {
    spark: ProtocolStatus;
    arkade: ProtocolStatus;
    rgb: ProtocolStatus;
    rgbL1?: ProtocolStatus;
    liquid?: ProtocolStatus;
    bark?: ProtocolStatus;
  };
  rgbConfigured?: boolean;
  rgbL1Configured?: boolean;
  liquidConfigured?: boolean;
  barkConfigured?: boolean;
  sparkEnabled?: boolean;
  arkadeEnabled?: boolean;
  accountNetworks?: WalletAccountNetworkMap;
}): WalletAccounts {
  const {
    protocols,
    rgbConfigured = false,
    rgbL1Configured = false,
    liquidConfigured = false,
    barkConfigured = false,
    sparkEnabled = true,
    arkadeEnabled = true,
    accountNetworks = DEFAULT_ACCOUNT_NETWORKS,
  } = params;
  const rgbL1Status = protocols.rgbL1 ?? "unconfigured";
  const liquidStatus = protocols.liquid ?? "unconfigured";
  const barkStatus = protocols.bark ?? "unconfigured";

  return {
    RGB: buildAccount(
      "RGB",
      protocols.rgb,
      rgbConfigured || protocols.rgb === "connected",
      true,
      accountNetworks.RGB,
    ),
    RGB_L1: buildAccount(
      "RGB_L1",
      rgbL1Status,
      rgbL1Configured || rgbL1Status === "connected",
      true,
      accountNetworks.RGB_L1,
    ),
    SPARK: buildAccount(
      "SPARK",
      protocols.spark,
      sparkEnabled || protocols.spark === "connected",
      false,
      accountNetworks.SPARK,
    ),
    ARKADE: buildAccount(
      "ARKADE",
      protocols.arkade,
      arkadeEnabled || protocols.arkade === "connected",
      false,
      accountNetworks.ARKADE,
    ),
    BARK: buildAccount(
      "BARK",
      barkStatus,
      barkConfigured || barkStatus === "connected",
      true,
      accountNetworks.BARK,
    ),
    LIQUID: buildAccount(
      "LIQUID",
      liquidStatus,
      liquidConfigured || liquidStatus === "connected",
      true,
      accountNetworks.LIQUID,
    ),
  };
}

/**
 * True when at least one account the wallet uses sits on mainnet, i.e. can
 * hold real funds. Accounts the user switched off do not count.
 */
export function hasMainnetAccount(accounts: WalletAccounts): boolean {
  return Object.values(accounts).some(
    (account) => account.configured && account.network === "mainnet",
  );
}

export function getConnectedAccounts(accounts: WalletAccounts): WalletAccountId[] {
  return (Object.keys(accounts) as WalletAccountId[]).filter((id) => accounts[id].connected);
}

/**
 * Lightweight connection-status map derived from WalletAccounts.
 * Use `isConnected.RGB` instead of `accounts.RGB.connected`.
 */
export type ConnectionMap = Record<WalletAccountId, boolean>;

export function getConnectionMap(accounts: WalletAccounts): ConnectionMap {
  return {
    RGB: accounts.RGB.connected,
    RGB_L1: accounts.RGB_L1.connected,
    SPARK: accounts.SPARK.connected,
    ARKADE: accounts.ARKADE.connected,
    BARK: accounts.BARK.connected,
    LIQUID: accounts.LIQUID.connected,
  };
}

/**
 * Return the first connected protocol in priority order (SPARK → RGB → ARKADE),
 * or `undefined` if nothing is connected.  Useful when you need *any* connected
 * protocol to call an API that requires one.
 */
export function getFirstConnectedProtocol(
  accounts: WalletAccounts | ConnectionMap,
  priority: WalletAccountId[] = ["SPARK", "RGB", "ARKADE", "RGB_L1"],
): WalletAccountId | undefined {
  for (const id of priority) {
    const connected =
      typeof accounts[id] === "boolean"
        ? accounts[id]
        : (accounts[id] as WalletAccountState).connected;
    if (connected) return id;
  }
  return undefined;
}

export function getPrimaryAccount(
  accounts: WalletAccounts,
  activeAccount: WalletAccountId | null,
): WalletAccountId {
  if (activeAccount && accounts[activeAccount]?.connected) {
    return activeAccount;
  }

  return getConnectedAccounts(accounts)[0] ?? "SPARK";
}

export function deriveWalletReadiness(params: {
  walletStatus: WalletStatus;
  accounts: WalletAccounts;
}): WalletReadiness {
  const { walletStatus, accounts } = params;

  if (walletStatus === "uninitialized") return "uninitialized";
  if (walletStatus === "locked") return "locked";
  if (walletStatus === "unlocking") return "unlocking";

  const connectedAccounts = getConnectedAccounts(accounts);
  if (connectedAccounts.length === 0) return "error";

  const hasRequiredAccountError = (["SPARK", "ARKADE"] as WalletAccountId[]).some(
    (id) => accounts[id].status === "error",
  );

  return hasRequiredAccountError ? "degraded" : "ready";
}
