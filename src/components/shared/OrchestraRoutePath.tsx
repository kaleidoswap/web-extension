/**
 * The hop path of a cross-chain swap, e.g. USDC → USDB → BTC, with artwork.
 *
 * Orchestra routes through intermediate stablecoins, so the path is real
 * information rather than decoration: a USDT deposit for BTC is actually three
 * hops. Each hop carries its asset icon, and the two endpoints also carry the
 * network they live on — the middle hops are internal to the bridge and belong
 * to no chain the user interacts with.
 */
import { assetIconUrl, chainIconUrlIfKnown } from "@/lib/bridge/orchestra-ui";

export interface OrchestraRoutePathProps {
  /** Tickers in order, from `routeHops()`. */
  hops: string[];
  /** Network of the first hop (where the user sends from). */
  sourceChain?: string;
  /** Network of the last hop (where the funds land). */
  destChain?: string;
}

function HopBadge({ ticker, chain }: { ticker: string; chain?: string }) {
  const asset = assetIconUrl(ticker);
  const chainIcon = chain ? chainIconUrlIfKnown(chain) : undefined;
  return (
    <span className="flex shrink-0 items-center gap-1">
      {asset && (
        <span className="relative inline-flex">
          <img src={asset} alt="" className="size-4 rounded-full" />
          {chainIcon && (
            // Endpoint hops show the network as a corner badge, the same
            // asset-on-network pairing the amount rows use.
            <img
              src={chainIcon}
              alt=""
              className="absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full ring-1 ring-card"
            />
          )}
        </span>
      )}
      <span className="text-xs text-white/70">{ticker}</span>
    </span>
  );
}

export function OrchestraRoutePath({ hops, sourceChain, destChain }: OrchestraRoutePathProps) {
  if (hops.length === 0) return null;
  return (
    <span
      className="flex min-w-0 flex-wrap items-center justify-end gap-x-1 gap-y-1"
      title={hops.join(" → ")}
    >
      {hops.map((hop, i) => (
        <span key={`${hop}-${i}`} className="flex items-center gap-1">
          {i > 0 && <span className="text-xxs text-white/25">→</span>}
          <HopBadge
            ticker={hop}
            chain={i === 0 ? sourceChain : i === hops.length - 1 ? destChain : undefined}
          />
        </span>
      ))}
    </span>
  );
}
