import { useEffect, useState } from "react";
import { cn, Icon, RgbNetworkIcon } from "kaleido-ui";

import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { summarizeRgbUtxos, type RgbUtxoSummary } from "@/lib/assets/rgb-utxo-summary";

function shortOutpoint(outpoint: string): string {
  const [txid, vout] = outpoint.split(":");
  if (!txid || txid.length < 16) return outpoint;
  return `${txid.slice(0, 6)}…${txid.slice(-4)}${vout !== undefined ? `:${vout}` : ""}`;
}

/**
 * The coins behind one RGB asset, in plain terms: RGB balances ride on
 * bitcoin outputs, so this lists which outputs carry this asset and how many
 * empty ones are ready for the next receive.
 */
export function RgbAssetUtxos({
  assetId,
  ticker,
  formatAmount,
  formatSats,
  onManage,
}: {
  assetId: string;
  ticker: string;
  formatAmount: (amount: number) => string;
  formatSats: (sats: number) => string;
  onManage: () => void;
}) {
  const [summary, setSummary] = useState<RgbUtxoSummary | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void backgroundApi
      .listRgbUnspents()
      .then(({ unspents }) => {
        if (!cancelled) setSummary(summarizeRgbUtxos(unspents ?? [], assetId));
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [assetId]);

  if (failed) return null;

  return (
    <section className="space-y-2" data-testid="rgb-asset-utxos">
      <div className="flex items-center justify-between px-1">
        <h2 className="text-xs font-bold uppercase tracking-widest text-foreground/80">
          Bitcoin coins
        </h2>
        <button
          type="button"
          onClick={onManage}
          className="flex items-center gap-0.5 text-xs font-semibold text-primary hover:underline"
        >
          Manage
          <Icon name="chevron_right" size="xs" />
        </button>
      </div>
      <p className="px-1 text-xs text-white/50">
        {ticker} lives on bitcoin coins (UTXOs). Coloured coins carry it; empty ones are ready to
        receive.
      </p>

      {!summary ? (
        <div className="h-16 animate-pulse rounded-2xl bg-card/60" aria-busy="true" />
      ) : (
        <div className="space-y-1.5">
          {summary.coins.map((coin) => (
            <div
              key={coin.outpoint}
              className="flex items-center gap-3 rounded-2xl bg-card px-3 py-2.5"
            >
              <span
                aria-hidden
                className={cn(
                  "flex size-8 shrink-0 items-center justify-center rounded-full",
                  "border border-[color:var(--color-network-rgb)] bg-[var(--color-network-rgb-chip)]",
                  !coin.settled && "opacity-60",
                )}
              >
                <RgbNetworkIcon className="size-4" alt="" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold tabular-nums text-white">
                  {formatAmount(coin.amount)} {ticker}
                </span>
                <span className="block truncate font-mono text-xxs text-white/40">
                  {formatSats(coin.sats)} · {shortOutpoint(coin.outpoint)}
                  {coin.otherAssets > 0 &&
                    ` · +${coin.otherAssets} other asset${coin.otherAssets > 1 ? "s" : ""}`}
                </span>
              </span>
              {!coin.settled && (
                <span className="shrink-0 rounded-full bg-warning/15 px-2 py-0.5 text-xxs font-bold text-warning">
                  Pending
                </span>
              )}
            </div>
          ))}
          {summary.coins.length === 0 && (
            <p className="rounded-2xl bg-card px-3 py-3 text-xs text-white/50">
              No coin carries {ticker} yet.
            </p>
          )}
          <div className="grid grid-cols-2 gap-1.5">
            <div className="rounded-2xl bg-card/60 px-3 py-2.5">
              <span className="block text-sm font-semibold tabular-nums text-white">
                {summary.freeSlots}
              </span>
              <span className="block text-xxs text-white/45">empty, ready to receive</span>
            </div>
            <div className="rounded-2xl bg-card/60 px-3 py-2.5">
              <span className="block text-sm font-semibold tabular-nums text-white">
                {summary.plainCoins}
              </span>
              <span className="block truncate text-xxs text-white/45">
                plain bitcoin · {formatSats(summary.plainSats)}
              </span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
