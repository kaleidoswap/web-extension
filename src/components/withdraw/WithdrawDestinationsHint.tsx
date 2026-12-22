/**
 * "What you can send to" panel shown in the Withdraw screen before a
 * destination is entered. Advertises every destination format the wallet
 * accepts — Lightning (invoice / LNURL / Lightning address / BOLT12), on-chain
 * BTC, Spark, Liquid, Arkade, RGB — plus the cross-chain stablecoin routes
 * (EVM + Solana), which also get a route-first entry button.
 *
 * Cross-chain routes are fetched live from Orchestra (Spark-source, curated);
 * if the call fails we fall back to the static curated list.
 */
import { useEffect, useState } from "react";
import {
  ArkadeNetworkIcon,
  LightningNetworkIcon,
  LiquidNetworkIcon,
  RgbNetworkIcon,
  SparkNetworkIcon,
} from "kaleido-ui";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { log } from "@/lib/log";
import { assetIconUrl, chainIconUrl } from "@/lib/bridge/orchestra-ui";
import {
  CURATED_WITHDRAW_CHAINS,
  WITHDRAW_DEST_TOKENS,
  isCuratedWithdrawChain,
} from "@/lib/transfers/crosschain";

interface ChainTokens {
  chain: string;
  label: string;
  tokens: string[];
}

function staticFallback(): ChainTokens[] {
  return CURATED_WITHDRAW_CHAINS.filter((c) => c.family === "evm" || c.family === "solana").map(
    (c) => ({ chain: c.chain, label: c.label, tokens: [...WITHDRAW_DEST_TOKENS] }),
  );
}

const ICON_WRAP = "flex size-7 shrink-0 items-center justify-center";

/** The native destination formats the wallet can pay directly. */
const FORMATS: Array<{ icon: React.ReactNode; name: string; formats: string }> = [
  {
    icon: <LightningNetworkIcon className="size-5" alt="" />,
    name: "Lightning",
    formats: "Invoice · LNURL · Lightning address · BOLT12",
  },
  {
    icon: <img src={assetIconUrl("BTC")} alt="" className="size-5 rounded-full" />,
    name: "Bitcoin",
    formats: "On-chain address",
  },
  {
    icon: <SparkNetworkIcon className="size-5" alt="" />,
    name: "Spark",
    formats: "Spark address",
  },
  {
    icon: <LiquidNetworkIcon className="size-5" alt="" />,
    name: "Liquid",
    formats: "L-BTC + Liquid assets",
  },
  {
    icon: <ArkadeNetworkIcon className="size-5" alt="" />,
    name: "Arkade",
    formats: "Arkade address",
  },
  {
    icon: <RgbNetworkIcon className="size-5" alt="" />,
    name: "RGB",
    formats: "RGB invoice",
  },
];

export function WithdrawDestinationsHint() {
  const [chains, setChains] = useState<ChainTokens[]>(staticFallback);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const routes = await backgroundApi.orchestraGetRoutes();
        if (cancelled) return;
        const byChain = new Map<string, Set<string>>();
        for (const r of routes) {
          if (r.sourceChain?.toLowerCase() !== "spark") continue;
          const chain = r.destinationChain?.toLowerCase();
          const token = r.destinationAsset?.toUpperCase();
          if (!chain || !isCuratedWithdrawChain(chain)) continue;
          if (!token || !(WITHDRAW_DEST_TOKENS as readonly string[]).includes(token)) continue;
          if (!byChain.has(chain)) byChain.set(chain, new Set());
          byChain.get(chain)!.add(token);
        }
        if (byChain.size === 0) return; // keep static fallback
        const next = CURATED_WITHDRAW_CHAINS.filter((c) => byChain.has(c.chain)).map((c) => ({
          chain: c.chain,
          label: c.label,
          tokens: [...WITHDRAW_DEST_TOKENS].filter((t) => byChain.get(c.chain)!.has(t)),
        }));
        setChains(next);
      } catch (err) {
        log.warn("[WithdrawDestinationsHint] failed to load routes; using static list", err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="rounded-2xl bg-card/70 p-4 space-y-3">
      <div>
        <p className="text-sm font-semibold text-foreground">What you can send to</p>
      </div>

      {/* Native formats the wallet pays directly */}
      <div className="space-y-2.5">
        {FORMATS.map((f) => (
          <div key={f.name} className="flex items-center gap-3">
            <span className={ICON_WRAP}>{f.icon}</span>
            <div className="min-w-0">
              <p className="text-sm font-medium text-white leading-tight">{f.name}</p>
              <p className="text-xxs text-white/50 leading-tight">{f.formats}</p>
            </div>
          </div>
        ))}
      </div>

      {/* Cross-chain stablecoins — auto-detected when an EVM/Solana address is
          pasted; this card just advertises the supported chains. */}
      {chains.length > 0 && (
        <div className="rounded-xl border border-white/8 bg-white/[0.03] p-3 space-y-2.5">
          <div className="flex items-center gap-2">
            <span className="flex -space-x-1.5">
              {WITHDRAW_DEST_TOKENS.map(
                (t) =>
                  assetIconUrl(t) && (
                    <img
                      key={t}
                      src={assetIconUrl(t)}
                      alt=""
                      className="size-5 rounded-full ring-2 ring-card"
                    />
                  ),
              )}
            </span>
            <p className="text-sm font-medium text-white leading-tight">
              {WITHDRAW_DEST_TOKENS.join(" / ")} to other chains
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {chains.map((c) => (
              <img
                key={c.chain}
                src={chainIconUrl(c.chain)}
                alt={c.label}
                title={c.label}
                className="size-6 rounded-full"
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
