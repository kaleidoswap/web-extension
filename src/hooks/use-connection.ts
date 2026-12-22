import { useMemo } from "react";
import { useWalletStore } from "@/store/wallet-store";
import {
  getConnectionMap,
  getFirstConnectedProtocol,
  type ConnectionMap,
  type WalletAccountId,
} from "@/lib/wallet/accounts";
import { toEngineProtocol } from "@/lib/wallet/routing";
import type { ProtocolType } from "@/protocols/types/base";

export interface ConnectionInfo {
  /** Quick boolean lookup: `isConnected.RGB`, `isConnected.SPARK`, etc. */
  isConnected: ConnectionMap;
  /**
   * First connected protocol in the given priority order.
   * Defaults to SPARK → RGB → ARKADE.  Returns `undefined` when nothing is up.
   */
  firstConnected: WalletAccountId | undefined;
  /**
   * Same as `firstConnected` but typed as `ProtocolType | undefined` for
   * direct use in `backgroundApi.*` calls.
   */
  firstConnectedProtocol: ProtocolType | undefined;
}

/**
 * Derive connection status from the wallet store without scattering
 * `const isRgbConnected = accounts.RGB.connected` across every component.
 *
 * ```tsx
 * const { isConnected, firstConnectedProtocol } = useConnection()
 * if (isConnected.SPARK) { … }
 * await backgroundApi.getOnchainBalance(firstConnectedProtocol)
 * ```
 */
export function useConnection(priority?: WalletAccountId[]): ConnectionInfo {
  const accounts = useWalletStore((s) => s.accounts);

  return useMemo(() => {
    const map = getConnectionMap(accounts);
    const first = getFirstConnectedProtocol(map, priority);
    return {
      isConnected: map,
      firstConnected: first,
      firstConnectedProtocol: first ? toEngineProtocol(first) : undefined,
    };
  }, [accounts, priority]);
}
