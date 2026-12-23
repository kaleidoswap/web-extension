import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn, Icon, useToast } from "kaleido-ui";
import { useNodeQuery } from "@/hooks/use-node-query";
import { useArkadeBoardingStatus } from "@/hooks/use-arkade-boarding";
import { formatSmallUnits } from "@/lib/assets/amounts";
import { useWalletStore } from "@/store/wallet-store";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { getRgbBalanceCacheKey } from "@/lib/dashboard-network-summary";
import { formatBitcoin } from "@/lib/assets/bitcoin-units";
import { formatDisplayAssetAmount } from "@/lib/assets/amounts";
import { normalizeVtxos } from "@/protocols/arkade/vtxos";
import type { WalletAccountId } from "@/lib/wallet/accounts";
import {
  shortOutpoint,
  summarizeRgbUnspents,
  summarizeVtxos,
  type RgbUtxoKind,
} from "./network-dashboard-model";

/**
 * Per-network mini dashboard shown in the header chip's details dialog:
 * balances, assets and the protocol's own primitives (RGB UTXOs, Arkade
 * VTXOs, Liquid transactions). Read-only: actions live in the network's
 * settings, which the dialog links to. Queries run only while it is open.
 */
export function NetworkMiniDashboard({ accountId }: { accountId: string }) {
  const connected = useWalletStore((s) =>
    accountId in s.accounts ? s.accounts[accountId as WalletAccountId].connected : false,
  );
  if (!connected) return null;
  switch (accountId) {
    case "RGB":
    case "RGB_L1":
      return <RgbDashboard accountId={accountId} />;
    case "SPARK":
      return <SparkDashboard />;
    case "ARKADE":
      return <ArkadeDashboard />;
    case "LIQUID":
      return <LiquidDashboard />;
    default:
      return null;
  }
}

const QUERY_OPTS = { refreshInterval: 0, staleTimeMs: 15_000 } as const;

function useSats() {
  const balanceVisible = useWalletStore((s) => s.balanceVisible);
  return (sats: number) => (balanceVisible ? formatBitcoin(sats, "sats") : "••••");
}

function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="mt-5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-icon-xxs font-black uppercase tracking-[0.18em] text-white/45">
          {title}
        </h3>
        {action}
      </div>
      <div className="mt-2">{children}</div>
    </section>
  );
}

function Stat({ label, value, tone }: { label: string; value: ReactNode; tone?: string }) {
  return (
    <div className="min-w-0 rounded-2xl bg-muted/40 px-3 py-2.5">
      <div className="truncate text-xxs font-medium text-white/45">{label}</div>
      <div className={cn("mt-0.5 truncate text-sm font-semibold text-white/90", tone)}>{value}</div>
    </div>
  );
}

function Muted({ children }: { children: ReactNode }) {
  return <p className="text-xs leading-relaxed text-white/45">{children}</p>;
}

function LoadState({ isLoading, error }: { isLoading: boolean; error: Error | null }) {
  const { t } = useTranslation();
  if (isLoading) return <div className="h-10 animate-pulse rounded-2xl bg-muted/30" />;
  if (error) return <Muted>{t("networkDashboard.loadFailed")}</Muted>;
  return null;
}

function RefreshButton({ onClick, busy }: { onClick: () => void; busy?: boolean }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      aria-label={t("networkDashboard.refresh")}
      className="inline-flex size-6 items-center justify-center rounded-full text-white/45 hover:bg-white/8 hover:text-white/80 disabled:opacity-40"
    >
      <Icon name="refresh" size="xs" className={cn(busy && "ks-refresh-spin animate-spin")} />
    </button>
  );
}

function AssetList({ accountId }: { accountId: WalletAccountId }) {
  const { t } = useTranslation();
  const balanceVisible = useWalletStore((s) => s.balanceVisible);
  const inventory = useWalletStore((s) => s.assetInventory);
  const assets = useMemo(
    () => inventory.filter((a) => a.accountId === accountId && !a.isNativeBtc),
    [inventory, accountId],
  );

  return (
    <Section title={t("networkDashboard.assets")}>
      {assets.length === 0 ? (
        <Muted>{t("networkDashboard.noAssets")}</Muted>
      ) : (
        <ul className="divide-y divide-white/5 rounded-2xl bg-muted/25">
          {assets.map((asset) => (
            <li key={asset.key} className="flex items-center justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold text-white/90">{asset.ticker}</div>
                <div className="truncate text-xxs text-white/40">{asset.name}</div>
              </div>
              <div className="shrink-0 text-right text-sm font-medium text-white/80">
                {balanceVisible
                  ? formatDisplayAssetAmount(asset.balance.total, asset.precision)
                  : "••••"}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

// ── RGB ────────────────────────────────────────────────────────────────────

const UTXO_KIND_TONE: Record<RgbUtxoKind, string> = {
  colored: "bg-primary/15 text-primary",
  colorable: "bg-success/10 text-success",
  vanilla: "bg-white/8 text-white/55",
};

function RgbDashboard({ accountId }: { accountId: "RGB" | "RGB_L1" }) {
  const { t } = useTranslation();
  const sats = useSats();
  const isLightning = accountId === "RGB";
  const setCurrentView = useWalletStore((s) => s.setCurrentView);
  const walletAssets = useWalletStore((s) => s.assets);
  const assetInventory = useWalletStore((s) => s.assetInventory);
  const assetMap = useMemo(() => {
    const map = new Map<string, { ticker: string; precision: number }>();
    for (const a of walletAssets) {
      if (a.asset_id) map.set(a.asset_id, { ticker: a.ticker, precision: a.precision });
    }
    for (const a of assetInventory) {
      if (a.asset_id) map.set(a.asset_id, { ticker: a.ticker, precision: a.precision });
    }
    return map;
  }, [walletAssets, assetInventory]);

  const unspents = useNodeQuery(
    () => backgroundApi.listRgbUnspents(),
    useMemo(() => ({ ...QUERY_OPTS, cacheKey: `rgb-unspents:${accountId}` }), [accountId]),
  );
  const detailed = useNodeQuery(
    () => backgroundApi.getRgbDetailedBalance(),
    useMemo(() => ({ ...QUERY_OPTS, cacheKey: `rgb-detailed-balance:${accountId}` }), [accountId]),
  );
  const fallbackBalance = useNodeQuery(
    () => backgroundApi.getOnchainBalance(isLightning ? "RGB_LN" : "RGB_L1"),
    useMemo(() => ({ ...QUERY_OPTS, cacheKey: getRgbBalanceCacheKey(accountId) }), [accountId]),
  );
  const nodeInfo = useNodeQuery(
    () => backgroundApi.getNodeInfo("RGB_LN"),
    useMemo(
      () => ({ ...QUERY_OPTS, enabled: isLightning, cacheKey: "node-info:RGB" }),
      [isLightning],
    ),
  );

  const summary = useMemo(
    () => summarizeRgbUnspents(unspents.data?.unspents ?? []),
    [unspents.data],
  );
  const [showAllUtxos, setShowAllUtxos] = useState(false);

  const visibleRows = showAllUtxos ? summary.rows : summary.rows.slice(0, 5);

  return (
    <div data-testid={`network-dashboard-${accountId}`}>
      <Section title={t("networkDashboard.overview")}>
        <div className="grid grid-cols-2 gap-2">
          <Stat
            label={t("networkDashboard.rgb.spendableBtc")}
            value={sats(detailed.data?.vanilla.spendable ?? fallbackBalance.data?.confirmed ?? 0)}
          />
          <Stat
            label={t("networkDashboard.rgb.coloredBtc")}
            value={sats(detailed.data?.colored.settled ?? summary.sats.colored)}
          />
          {isLightning && nodeInfo.data && (
            <>
              <Stat
                label={t("networkDashboard.rgb.channels")}
                value={nodeInfo.data.num_channels ?? 0}
              />
              <Stat label={t("networkDashboard.rgb.peers")} value={nodeInfo.data.num_peers ?? 0} />
            </>
          )}
        </div>
      </Section>

      <AssetList accountId={accountId} />

      <Section
        title={t("networkDashboard.rgb.utxos")}
        action={
          <RefreshButton onClick={() => void unspents.refetch()} busy={unspents.isRefreshing} />
        }
      >
        {unspents.data ? (
          <>
            <div className="grid grid-cols-3 gap-2">
              {(["colored", "colorable", "vanilla"] as const).map((kind) => (
                <Stat
                  key={kind}
                  label={t(`networkDashboard.rgb.${kind}`)}
                  value={summary.counts[kind]}
                />
              ))}
            </div>
            {summary.counts.colorable === 0 && (
              <div className="mt-2 flex items-center justify-between gap-2 rounded-xl bg-warning/10 px-3 py-2 text-xs text-warning">
                <span>{t("networkDashboard.rgb.noFreeColorable")}</span>
                <button
                  type="button"
                  onClick={() => setCurrentView("settings-rgb-utxos")}
                  className="shrink-0 font-bold underline hover:text-white"
                >
                  UTXOs →
                </button>
              </div>
            )}
            {summary.rows.length === 0 ? (
              <div className="mt-2">
                <Muted>{t("networkDashboard.rgb.noUtxos")}</Muted>
              </div>
            ) : (
              <ul className="mt-2 divide-y divide-white/5 rounded-2xl bg-muted/25">
                {visibleRows.map((row) => (
                  <li key={row.outpoint} className="px-3 py-2" title={row.outpoint}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-xxs text-white/60">
                        {shortOutpoint(row.outpoint)}
                      </span>
                      <span
                        className={cn(
                          "shrink-0 rounded-full px-2 py-0.5 text-xxs font-semibold",
                          UTXO_KIND_TONE[row.kind],
                        )}
                      >
                        {t(`networkDashboard.rgb.${row.kind}`)}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-2 text-xxs text-white/45">
                      <span className="shrink-0">{sats(row.sats)}</span>
                      {row.allocations.length > 0 && (
                        <span className="truncate font-mono">
                          {row.allocations
                            .map((a) => {
                              const meta = assetMap.get(a.assetId);
                              if (meta && /^\d+$/.test(String(a.amount))) {
                                return `${formatSmallUnits(String(a.amount), meta.precision)} ${meta.ticker}`;
                              }
                              return `${a.amount} ${shortOutpoint(a.assetId, 10, 4)}`;
                            })
                            .join(", ")}
                        </span>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {summary.rows.length > 5 && (
              <button
                type="button"
                onClick={() => setShowAllUtxos((v) => !v)}
                className="mt-1 text-xxs font-medium text-primary hover:underline"
              >
                {showAllUtxos ? "−" : `+${summary.rows.length - 5}`}
              </button>
            )}
          </>
        ) : (
          <LoadState isLoading={unspents.isLoading} error={unspents.error} />
        )}
      </Section>
    </div>
  );
}

// ── Spark ──────────────────────────────────────────────────────────────────

function SparkDashboard() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const sats = useSats();
  const balance = useNodeQuery(
    () => backgroundApi.getOnchainBalance("SPARK"),
    useMemo(() => ({ ...QUERY_OPTS, cacheKey: "balance:onchain:SPARK" }), []),
  );
  const nodeInfo = useNodeQuery(
    () => backgroundApi.getNodeInfo("SPARK"),
    useMemo(() => ({ ...QUERY_OPTS, cacheKey: "node-info:SPARK" }), []),
  );
  const identity = nodeInfo.data?.pubkey ?? nodeInfo.data?.id;

  return (
    <div data-testid="network-dashboard-SPARK">
      <Section
        title={t("networkDashboard.overview")}
        action={
          <RefreshButton onClick={() => void balance.refetch()} busy={balance.isRefreshing} />
        }
      >
        {balance.data ? (
          <div className="grid grid-cols-2 gap-2">
            <Stat label={t("networkDashboard.balance")} value={sats(balance.data.total)} />
            <Stat label={t("walletUx.pending")} value={sats(balance.data.unconfirmed)} />
          </div>
        ) : (
          <LoadState isLoading={balance.isLoading} error={balance.error} />
        )}
        {identity && (
          <button
            type="button"
            onClick={() =>
              void navigator.clipboard
                ?.writeText(identity)
                .then(() => toast({ title: t("common.copied") }))
                .catch(() => undefined)
            }
            title={identity}
            className="mt-2 flex w-full items-center justify-between gap-2 rounded-2xl bg-muted/25 px-3 py-2 text-left hover:bg-muted/40"
          >
            <span className="min-w-0">
              <span className="block text-xxs text-white/45">
                {t("networkDashboard.spark.identity")}
              </span>
              <span className="block truncate font-mono text-xxs text-white/75">
                {shortOutpoint(identity, 12, 8)}
              </span>
            </span>
            <Icon name="content_copy" size="xs" className="shrink-0 text-white/45" />
          </button>
        )}
      </Section>

      <AssetList accountId="SPARK" />
    </div>
  );
}

// ── Arkade ─────────────────────────────────────────────────────────────────

function ArkadeDashboard() {
  const { t, i18n } = useTranslation();
  const sats = useSats();
  const balance = useNodeQuery(
    () => backgroundApi.getOnchainBalance("ARKADE"),
    useMemo(() => ({ ...QUERY_OPTS, cacheKey: "balance:onchain:ARKADE" }), []),
  );
  const vtxos = useNodeQuery(
    async () => normalizeVtxos(await backgroundApi.getArkVtxos()),
    useMemo(() => ({ ...QUERY_OPTS, cacheKey: "ark-vtxos" }), []),
  );
  const recoverable = useNodeQuery(
    () => backgroundApi.getArkRecoverableBalance(),
    useMemo(() => ({ ...QUERY_OPTS, cacheKey: "ark-recoverable" }), []),
  );
  const boarding = useArkadeBoardingStatus();
  const summary = useMemo(() => summarizeVtxos(vtxos.data ?? []), [vtxos.data]);
  const recoverableSats = Number(recoverable.data?.recoverable ?? 0);
  const boardingRows = [
    {
      label: t("networkDashboard.arkade.boardingConfirmed"),
      value: boarding.confirmedSats,
      count: boarding.confirmedUtxos.length,
    },
    {
      label: t("networkDashboard.arkade.boardingPending"),
      value: boarding.pendingUtxos.reduce((sum, u) => sum + u.value, 0),
      count: boarding.pendingUtxos.length,
    },
    {
      label: t("networkDashboard.arkade.boardingExpired"),
      value: boarding.expiredUtxos.reduce((sum, u) => sum + u.value, 0),
      count: boarding.expiredUtxos.length,
    },
  ].filter((row) => row.count > 0);

  return (
    <div data-testid="network-dashboard-ARKADE">
      <Section title={t("networkDashboard.overview")}>
        <div className="grid grid-cols-2 gap-2">
          <Stat
            label={t("networkDashboard.balance")}
            value={sats(balance.data?.total ?? summary.totalSats)}
          />
          <Stat
            label={t("networkDashboard.arkade.nextExpiry")}
            value={
              summary.nextExpiryMs
                ? new Date(summary.nextExpiryMs).toLocaleDateString(i18n.language, {
                    day: "numeric",
                    month: "short",
                  })
                : "—"
            }
          />
          {recoverableSats > 0 && (
            <Stat
              label={t("networkDashboard.arkade.recoverable")}
              value={sats(recoverableSats)}
              tone="text-warning"
            />
          )}
          {(balance.data?.locked ?? 0) > 0 && (
            <Stat
              label={t("networkDashboard.arkade.lockedInSwaps")}
              value={sats(balance.data?.locked ?? 0)}
              tone="text-warning"
            />
          )}
        </div>
      </Section>

      <AssetList accountId="ARKADE" />

      <Section
        title={t("networkDashboard.arkade.vtxos")}
        action={<RefreshButton onClick={() => void vtxos.refetch()} busy={vtxos.isRefreshing} />}
      >
        {vtxos.data ? (
          summary.rows.length === 0 ? (
            <Muted>{t("networkDashboard.arkade.noVtxos")}</Muted>
          ) : (
            <>
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(summary.byState).map(([state, count]) => (
                  <span
                    key={state}
                    className="rounded-full bg-white/8 px-2 py-1 text-xxs font-medium text-white/60"
                  >
                    {count} ·{" "}
                    {["settled", "preconfirmed", "swept"].includes(state)
                      ? t(
                          `networkDashboard.arkade.${state as "settled" | "preconfirmed" | "swept"}`,
                        )
                      : state}
                  </span>
                ))}
              </div>
              <ul className="mt-2 divide-y divide-white/5 rounded-2xl bg-muted/25">
                {summary.rows.slice(0, 5).map((vtxo) => (
                  <li
                    key={`${vtxo.txid}:${vtxo.vout}`}
                    className="flex items-center justify-between gap-2 px-3 py-2"
                  >
                    <span className="truncate font-mono text-xxs text-white/60">
                      {shortOutpoint(`${vtxo.txid}:${vtxo.vout}`)}
                    </span>
                    <span className="shrink-0 text-xxs font-medium text-white/75">
                      {sats(vtxo.value)}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )
        ) : (
          <LoadState isLoading={vtxos.isLoading} error={vtxos.error} />
        )}
      </Section>

      {boardingRows.length > 0 && (
        <Section title={t("networkDashboard.arkade.boarding")}>
          <ul className="divide-y divide-white/5 rounded-2xl bg-muted/25">
            {boardingRows.map((row) => (
              <li
                key={row.label}
                className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
              >
                <span className="text-white/60">
                  {row.label} ({row.count})
                </span>
                <span className="font-medium text-white/85">{sats(row.value)}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

// ── Liquid ─────────────────────────────────────────────────────────────────

function LiquidDashboard() {
  const { t, i18n } = useTranslation();
  const sats = useSats();
  const balanceVisible = useWalletStore((s) => s.balanceVisible);
  const balance = useNodeQuery(
    () => backgroundApi.getOnchainBalance("LIQUID"),
    useMemo(() => ({ ...QUERY_OPTS, cacheKey: "balance:onchain:LIQUID" }), []),
  );
  const transactions = useNodeQuery(
    () => backgroundApi.listTransactions({ limit: 5 }, "LIQUID"),
    useMemo(() => ({ ...QUERY_OPTS, cacheKey: "liquid-recent-transactions" }), []),
  );
  const recent = useMemo(
    () => [...(transactions.data ?? [])].sort((a, b) => b.timestamp - a.timestamp).slice(0, 5),
    [transactions.data],
  );

  return (
    <div data-testid="network-dashboard-LIQUID">
      <Section title={t("networkDashboard.overview")}>
        {balance.data ? (
          <div className="grid grid-cols-2 gap-2">
            <Stat label={t("networkDashboard.balance")} value={sats(balance.data.total)} />
            <Stat label={t("walletUx.pending")} value={sats(balance.data.unconfirmed)} />
          </div>
        ) : (
          <LoadState isLoading={balance.isLoading} error={balance.error} />
        )}
        <p className="mt-2 flex items-start gap-1.5 text-xxs leading-relaxed text-white/45">
          <Icon name="lock" size="xs" className="mt-px shrink-0" />
          {t("networkDashboard.liquid.confidential")}
        </p>
      </Section>

      <AssetList accountId="LIQUID" />

      <Section
        title={t("networkDashboard.liquid.recentTransactions")}
        action={
          <RefreshButton
            onClick={() => void transactions.refetch()}
            busy={transactions.isRefreshing}
          />
        }
      >
        {transactions.data ? (
          recent.length === 0 ? (
            <Muted>{t("networkDashboard.liquid.noTransactions")}</Muted>
          ) : (
            <ul className="divide-y divide-white/5 rounded-2xl bg-muted/25">
              {recent.map((tx) => (
                <li key={tx.id} className="flex items-center justify-between gap-2 px-3 py-2">
                  <span className="min-w-0">
                    <span className="block text-xs font-medium capitalize text-white/80">
                      {tx.type.replace("_", " ")} · {tx.asset?.ticker ?? ""}
                    </span>
                    <span className="block text-xxs text-white/40">
                      {tx.timestamp
                        ? new Date(
                            tx.timestamp < 1e12 ? tx.timestamp * 1000 : tx.timestamp,
                          ).toLocaleDateString(i18n.language, { day: "numeric", month: "short" })
                        : tx.status}
                    </span>
                  </span>
                  <span
                    className={cn(
                      "shrink-0 text-xs font-semibold",
                      tx.type === "receive" ? "text-success" : "text-white/80",
                    )}
                  >
                    {balanceVisible ? tx.amountDisplay : "••••"}
                  </span>
                </li>
              ))}
            </ul>
          )
        ) : (
          <LoadState isLoading={transactions.isLoading} error={transactions.error} />
        )}
      </Section>
    </div>
  );
}
