import { useCallback, useEffect, useMemo, useState } from "react";

import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type { WalletAccounts } from "@/lib/wallet/accounts";

export interface MakerNetworkState {
  /** Null until the first answer, and when the accounts changed and asking again failed. */
  readonly state: backgroundApi.MakerV2State | null;
  readonly failed: boolean;
  readonly reload: () => void;
}

/**
 * The maker's view of which swap network each account is on. Asked again only
 * when an account's identity changes or on `reload`, not on every wallet
 * refresh, and the previous answer stays while it is asked again: resetting it
 * on each refresh could keep the swap screen loading for good.
 */
export function useMakerNetworkState(accounts: WalletAccounts): MakerNetworkState {
  const [answer, setAnswer] = useState<{
    identity: string;
    state: backgroundApi.MakerV2State;
  } | null>(null);
  const [failed, setFailed] = useState(false);
  const [nonce, setNonce] = useState(0);
  const identity = useMemo(
    () =>
      JSON.stringify(
        Object.values(accounts).map(({ id, network, networkChangedAt, connected }) => [
          id,
          network,
          networkChangedAt,
          connected,
        ]),
      ),
    [accounts],
  );
  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    void backgroundApi
      .getMakerV2State()
      .then((state) => {
        if (!cancelled) setAnswer({ identity, state });
      })
      .catch(() => {
        if (cancelled) return;
        // An answer for other accounts or networks must not outlive them.
        setAnswer((current) => (current?.identity === identity ? current : null));
        setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [identity, nonce]);
  const reload = useCallback(() => setNonce((value) => value + 1), []);
  return { state: answer?.state ?? null, failed, reload };
}
