import { useId, useState } from "react";
import { AssetIcon, Icon, cn } from "kaleido-ui";
import { RgbAssetIdentity } from "@/components/rgb/RgbAssetIdentity";
import { useNodeQuery } from "@/hooks/use-node-query";
import { formatSmallUnits } from "@/lib/assets/amounts";
import {
  getRgbContractMetadata,
  listConnectedRgbAssets,
} from "@/lib/runtime/background-api-protocol";
import { getAccountNetworkLabel } from "@/lib/wallet/networks";
import type { UnifiedAsset } from "@/protocols/types/base";
import { useWalletStore } from "@/store/wallet-store";
import { BTC_ASSET_ID } from "@/types/wallet";

type RgbProtocol = "RGB_L1" | "RGB_LN";

function AssetDatum({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-all text-right font-medium text-foreground tabular-nums">
        {value}
      </dd>
    </div>
  );
}

const assetAmount = (raw: number | string, precision: number) =>
  (typeof raw === "number" && !Number.isSafeInteger(raw)) || precision > 255
    ? "Amount unavailable"
    : formatSmallUnits(String(raw), precision);

function ContractDetails({ asset, protocol }: { asset: UnifiedAsset; protocol: RgbProtocol }) {
  const {
    data: contract,
    isLoading,
    error,
    refetch,
  } = useNodeQuery(() => getRgbContractMetadata(asset.id, protocol));
  const data = {
    ...contract,
    assetId: asset.id,
    name: contract?.name ?? asset.name,
    ticker: contract?.ticker ?? asset.ticker,
    precision: contract?.precision ?? asset.precision,
  };
  const genesis = data.timestamp == null ? null : new Date(Number(data.timestamp) * 1000);
  const precision = data.precision;
  return (
    <div className="space-y-2 border-t border-white/[0.06] pt-2">
      {error && (
        <p role="status" className="text-muted-foreground">
          Could not read contract metadata.{" "}
          <button className="text-primary underline" type="button" onClick={() => void refetch()}>
            Retry
          </button>
        </p>
      )}
      {isLoading && (
        <p role="status" className="text-muted-foreground">
          Loading contract metadata…
        </p>
      )}
      {!contract && !error && !isLoading && (
        <p className="text-muted-foreground">
          This connection does not expose additional contract metadata.
        </p>
      )}
      <dl className="divide-y divide-white/[0.04]">
        {data.schema && <AssetDatum label="Contract schema" value={data.schema.toUpperCase()} />}
        {genesis && Number.isFinite(genesis.valueOf()) && (
          <AssetDatum label="Genesis date" value={genesis.toLocaleDateString()} />
        )}
        {data.initialSupply != null && (
          <AssetDatum label="Initial supply" value={assetAmount(data.initialSupply, precision)} />
        )}
        {data.issuedSupply != null && (
          <AssetDatum label="Issued supply" value={assetAmount(data.issuedSupply, precision)} />
        )}
        {data.maxSupply != null && (
          <AssetDatum label="Maximum supply" value={assetAmount(data.maxSupply, precision)} />
        )}
        {data.knownCirculatingSupply != null && (
          <AssetDatum
            label="Known circulating supply"
            value={assetAmount(data.knownCirculatingSupply, precision)}
          />
        )}
      </dl>
      {data.details && <p className="break-words text-muted-foreground">{data.details}</p>}
      <details className="rounded-xl border border-white/[0.06] bg-background/60 px-2.5 py-2">
        <summary className="cursor-pointer font-medium text-foreground">
          Contract metadata (JSON)
        </summary>
        <pre className="mt-2 max-h-64 select-text overflow-auto whitespace-pre-wrap break-all font-mono text-xxs text-muted-foreground">
          {JSON.stringify(data, null, 2)}
        </pre>
      </details>
    </div>
  );
}

function AssetRow({
  asset,
  protocol,
  network,
  balanceVisible,
}: {
  asset: UnifiedAsset;
  protocol: RgbProtocol;
  network: string;
  balanceVisible: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const amount = (value: number) =>
    balanceVisible ? assetAmount(value, asset.precision) : "••••••";
  const shortId =
    asset.id.length > 25 ? `${asset.id.slice(0, 11)}…${asset.id.slice(-9)}` : asset.id;

  return (
    <div className="overflow-hidden rounded-xl border border-white/[0.06] bg-background/40 transition-colors">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={detailsId}
        onClick={() => setExpanded(!expanded)}
        className="flex min-h-12 w-full items-center gap-2.5 px-2.5 py-2 text-left transition-colors hover:bg-white/[0.04] focus-visible:outline-primary"
      >
        <div className="shrink-0">
          <AssetIcon ticker={asset.ticker || "RGB"} size={30} />
        </div>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-semibold leading-tight text-foreground">
            {asset.name || asset.ticker || asset.id}
          </span>
          <span className="mt-0.5 block truncate font-mono text-xxs text-muted-foreground">
            {shortId}
          </span>
        </span>
        <span className="max-w-[40%] shrink-0 text-right leading-tight">
          <span className="block truncate text-xs font-bold text-foreground tabular-nums">
            {amount(asset.balance.total)}
          </span>
          {asset.ticker && (
            <>
              {" "}
              <span className="block text-xxs font-medium text-muted-foreground">
                {asset.ticker}
              </span>
            </>
          )}
        </span>
        <Icon
          name="expand_more"
          size="xs"
          aria-hidden="true"
          className={cn(
            "shrink-0 text-muted-foreground transition-transform",
            expanded && "rotate-180",
          )}
        />
      </button>
      <div
        id={detailsId}
        hidden={!expanded}
        className="space-y-2.5 border-t border-white/[0.06] bg-background/50 px-3 py-2.5 text-xs"
      >
        {expanded && (
          <>
            <dl className="grid grid-cols-2 gap-2">
              <div className="rounded-lg border border-white/[0.06] bg-card/60 px-2.5 py-1.5">
                <dt className="text-xxs text-muted-foreground">Spendable</dt>
                <dd className="mt-0.5 truncate text-xs font-bold text-foreground tabular-nums">
                  {amount(asset.balance.available)}
                </dd>
              </div>
              <div className="rounded-lg border border-white/[0.06] bg-card/60 px-2.5 py-1.5">
                <dt className="text-xxs text-muted-foreground">Pending</dt>
                <dd className="mt-0.5 truncate text-xs font-bold text-foreground tabular-nums">
                  {amount(asset.balance.pending)}
                </dd>
              </div>
            </dl>
            <RgbAssetIdentity assetId={asset.id} network={network} />
            <dl className="divide-y divide-white/[0.04]">
              <AssetDatum label="Precision" value={String(asset.precision)} />
            </dl>
            <ContractDetails asset={asset} protocol={protocol} />
          </>
        )}
      </div>
    </div>
  );
}

function Inventory({ protocol, network }: { protocol: RgbProtocol; network: string }) {
  const { data, error, isLoading, isRefreshing, refetch } = useNodeQuery(() =>
    listConnectedRgbAssets(protocol),
  );
  const balanceVisible = useWalletStore((state) => state.balanceVisible);
  const assets = data?.filter(
    (asset) => asset.protocol === protocol && asset.id && asset.id !== BTC_ASSET_ID,
  );
  return (
    <section className="space-y-2 pt-1">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <div className="flex items-center gap-1.5">
          <h3 className="text-xs font-semibold text-foreground">Wallet assets</h3>
          {assets && assets.length > 0 && (
            <span className="rounded-full bg-white/[0.08] px-1.5 py-0.5 text-xxs font-bold text-muted-foreground tabular-nums">
              {assets.length}
            </span>
          )}
        </div>
        <button
          type="button"
          aria-label="Reload wallet assets"
          title="Reload wallet assets"
          className="flex size-7 shrink-0 items-center justify-center rounded-full border border-white/[0.08] bg-background/50 text-muted-foreground transition-colors hover:bg-white/[0.08] hover:text-foreground disabled:opacity-50"
          disabled={isLoading || isRefreshing}
          onClick={() => void refetch()}
        >
          <Icon
            name="refresh"
            size="xs"
            className={isRefreshing ? "motion-safe:animate-spin" : ""}
          />
        </button>
      </div>
      {error && (
        <p
          role="status"
          className="rounded-xl border border-danger/20 bg-danger/10 px-3 py-2 text-xs text-danger"
        >
          Could not load the wallet assets. Reload to try again.
        </p>
      )}
      {isLoading && (
        <p
          role="status"
          className="rounded-xl border border-white/[0.06] bg-background/40 px-3 py-2.5 text-xs text-muted-foreground"
        >
          Loading wallet assets…
        </p>
      )}
      {!error && assets?.length === 0 && (
        <p className="rounded-xl border border-white/[0.06] bg-background/40 px-3 py-2.5 text-center text-xs text-muted-foreground">
          No RGB assets found
        </p>
      )}
      {assets && assets.length > 0 && (
        <div className="space-y-1.5">
          {assets.map((asset) => (
            <AssetRow
              key={asset.id}
              asset={asset}
              protocol={protocol}
              network={network}
              balanceVisible={balanceVisible}
            />
          ))}
        </div>
      )}
    </section>
  );
}

export function RgbWalletAssets({ protocol }: { protocol: "RGB_L1" | "RGB" }) {
  const account = useWalletStore((state) => state.accounts[protocol]);
  if (!account.connected) return null;
  return (
    <Inventory
      key={`${protocol}:${account.network}:${account.networkChangedAt}`}
      protocol={protocol === "RGB" ? "RGB_LN" : "RGB_L1"}
      network={getAccountNetworkLabel(account.network, protocol)}
    />
  );
}
