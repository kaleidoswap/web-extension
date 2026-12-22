import { useCallback, useEffect, useRef, useState } from "react";
import { RgbNetworkIcon } from "kaleido-ui";
import { getAssetBalance } from "@/lib/runtime/background-api-protocol";
import { getRgbL1BalanceBreakdown } from "@/lib/assets/rgb-balance";
import { useWalletStore } from "@/store/wallet-store";
import { usePolling } from "@/hooks/use-polling";
import { rgbReceiveNetworkLabel } from "@/lib/transfers/rgb-receive-progress";

export function RgbSpendability({
  assetId,
  precision = 0,
  ticker = "units",
}: {
  assetId: string;
  precision?: number;
  ticker?: string;
}) {
  const connected = useWalletStore((s) => s.accounts.RGB_L1.connected);
  const network = useWalletStore((s) => s.accounts.RGB_L1.network);
  const navigate = useWalletStore((s) => s.setCurrentView);
  const [balance, setBalance] = useState<ReturnType<typeof getRgbL1BalanceBreakdown> | null>(null);
  const [error, setError] = useState(false);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    if (!connected || !assetId.startsWith("rgb:")) return;
    const token = generation.current;
    try {
      const next = getRgbL1BalanceBreakdown(await getAssetBalance(assetId, "RGB_L1"));
      if (token !== generation.current) return;
      setBalance(next);
      setError(false);
    } catch {
      if (token === generation.current) setError(true);
    }
  }, [connected, assetId]);
  useEffect(() => {
    const token = ++generation.current;
    setBalance(null);
    setError(false);
    void refresh();
    return () => {
      generation.current = token + 1;
    };
  }, [refresh, network]);
  usePolling(refresh, 15_000, connected);
  if (!connected || !assetId.startsWith("rgb:")) return null;
  const fmt = (n: number) => `${n / 10 ** precision} ${ticker}`;
  return (
    <aside className="rounded-xl bg-white/5 p-3 space-y-2 text-xs" data-testid="rgb-send-balances">
      <p className="flex gap-2 items-center font-semibold">
        <RgbNetworkIcon className="size-4" alt="" />
        RGB · {rgbReceiveNetworkLabel(network)}
      </p>
      {error ? (
        <p role="alert">Balance unavailable. Refresh before sending.</p>
      ) : balance ? (
        <dl className="space-y-1">
          <div className="flex justify-between gap-2">
            <dt>Available</dt>
            <dd>{fmt(balance.onchain)}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>Incoming</dt>
            <dd>{fmt(balance.incoming)}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>Reserved</dt>
            <dd>{fmt(balance.reserved)}</dd>
          </div>
        </dl>
      ) : (
        <p>Checking spendable balance…</p>
      )}
      {balance && balance.reserved > 0 && (
        <>
          <p className="text-white/80">
            Reserved assets cannot be sent yet. Inspect the allocations and pending requests.
          </p>
          <button
            type="button"
            className="underline"
            onClick={() => navigate("settings-rgb-utxos")}
          >
            Manage UTXO allocations
          </button>
        </>
      )}
    </aside>
  );
}
