import type { WalletStatePayload } from "@/lib/wallet/state";
import type { WalletAccountNetworkMap } from "@/lib/wallet/networks";
import {
  deriveWalletAccounts,
  deriveWalletReadiness,
  getConnectedAccounts,
  getPrimaryAccount,
  type WalletAccountId,
} from "@/lib/wallet/accounts";
import { fromEngineProtocol } from "@/lib/wallet/routing";

export function deriveConnectionStateFromWalletPayload(
  walletState: WalletStatePayload,
  accountNetworks: WalletAccountNetworkMap,
) {
  const accounts = deriveWalletAccounts({
    protocols: walletState.protocols,
    rgbConfigured: walletState.rgbConfigured,
    rgbL1Configured: walletState.rgbL1Configured,
    liquidConfigured: walletState.liquidConfigured,
    sparkEnabled: walletState.sparkEnabled,
    arkadeEnabled: walletState.arkadeEnabled,
    accountNetworks,
  });
  // `activeProtocol` is the wallet-engine `ProtocolType` (e.g. `RGB_LN`); bridge
  // it back to the extension's account id (`RGB`) before comparing/persisting,
  // otherwise every UI `activeNetwork === "RGB"` check and the primary-account
  // lookup (accounts are keyed by account id) silently miss. `BTC` is not an
  // account, so it maps to no active account.
  const activeAccount = walletState.activeProtocol
    ? fromEngineProtocol(walletState.activeProtocol)
    : null;
  const activeAccountId: WalletAccountId | null =
    activeAccount && activeAccount !== "BTC" ? activeAccount : null;
  const connectedAccounts = getConnectedAccounts(accounts);
  const primaryAccount = getPrimaryAccount(accounts, activeAccountId);

  return {
    walletStatus: walletState.walletStatus,
    protocols: { ...walletState.protocols },
    accountNetworks,
    accounts,
    connectedAccounts,
    primaryAccount,
    walletReadiness: deriveWalletReadiness({
      walletStatus: walletState.walletStatus,
      accounts,
    }),
    loading: walletState.walletStatus === "unlocking",
    isConnecting: walletState.walletStatus === "unlocking",
    ...(activeAccountId ? { activeNetwork: activeAccountId } : {}),
  };
}
