import { useTranslation } from "react-i18next";
import { Skeleton, SkeletonListRows } from "@/components/shared/skeleton";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useWalletStore } from "@/store/wallet-store";
import { useConnection } from "@/hooks/use-connection";
import { useBitcoinFormat } from "@/hooks/use-bitcoin-format";
import { isFiatValuedNetwork } from "@/lib/portfolio/fiat-valuation";
import {
  ActionTile,
  AssetIcon,
  cn,
  Icon,
  PageHeader,
  ScrollArea,
  StatusBadge,
  type StatusType,
} from "kaleido-ui";
import { mapAssetViewToWalletAsset } from "@/lib/assets/utils";
import { getKnownAsset } from "@/lib/assets/known-assets";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type {
  FlashnetRewardsPayoutsWire,
  FlashnetRewardsPayoutWire,
  FlashnetRewardsWire,
} from "@/lib/runtime/background-api-protocol";
import type { UnifiedTransaction } from "@/protocols/types/base";
import {
  USDB_DECIMALS,
  getFlashnetNetworkForSpark,
  FLASHNET_USDB_REWARDS_DOC_URL,
  getFlashnetUsdbTokenAddress,
} from "@/protocols/types/flashnet";
import { buildSparkActivityFilter } from "@/protocols/spark/activity";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type Tab = "activity" | "rewards";

interface UsdbActivityItem {
  id: string;
  type: "send" | "receive";
  amount: string;
  status: "confirmed" | "pending" | "failed";
  timestamp?: number;
  txid: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatUsdb(amount: bigint): string {
  const divisor = BigInt(10 ** USDB_DECIMALS);
  const whole = amount / divisor;
  const frac = amount % divisor;
  if (frac === 0n) return whole.toLocaleString();
  return `${whole.toLocaleString()}.${frac.toString().padStart(USDB_DECIMALS, "0").replace(/0+$/, "")}`;
}

function parseBigInt(value: string | number | bigint | null | undefined): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.trunc(value));
  if (typeof value === "string" && value.trim().length > 0) {
    try {
      return BigInt(value);
    } catch {
      return 0n;
    }
  }
  return 0n;
}

function formatSats(value: bigint): string {
  return `${value.toLocaleString()} sats`;
}

function formatRewardDate(value: string): string {
  if (!value) return "Pending";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

function formatRelativeDate(ts?: number): string {
  if (!ts) return "—";
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  if (hours < 24) return `${hours}h ago`;
  if (days < 7) return `${days}d ago`;
  return new Date(ts).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function normalizeUnifiedStatus(status?: string): "confirmed" | "pending" | "failed" {
  switch (status) {
    case "confirmed":
      return "confirmed";
    case "failed":
    case "cancelled":
      return "failed";
    default:
      return "pending";
  }
}

function mapStatusToBadge(status: string): StatusType {
  switch (status) {
    case "confirmed":
      return "completed";
    case "failed":
      return "failed";
    default:
      return "pending";
  }
}

function formatUsdbAmount(raw: number, precision: number): string {
  if (precision === 0) return raw.toLocaleString();
  return (raw / Math.pow(10, precision)).toFixed(Math.min(precision, 4)).replace(/\.?0+$/u, "");
}

function StatSkeleton() {
  return (
    <>
      <Skeleton className="mt-2 h-7 w-20" />
      <Skeleton className="mt-1 h-4 w-24" tone="secondary" />
    </>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function Usdb() {
  const { t } = useTranslation();
  const setCurrentView = useWalletStore((s) => s.setCurrentView);
  const goBack = useWalletStore((s) => s.goBack);
  const assetInventory = useWalletStore((s) => s.assetInventory);
  const setSelectedAsset = useWalletStore((s) => s.setSelectedAsset);
  const setDepositPreSelectedAssetId = useWalletStore((s) => s.setDepositPreSelectedAssetId);
  const setWithdrawPreSelectedAssetId = useWalletStore((s) => s.setWithdrawPreSelectedAssetId);
  const sparkNetwork = useWalletStore((s) => s.accounts.SPARK.network);
  const loadAssets = useWalletStore((s) => s.loadAssets);
  const { isConnected } = useConnection();
  const { format: formatBtcAmount, formatFiatValue } = useBitcoinFormat({
    fiat: isFiatValuedNetwork(sparkNetwork),
  });

  const flashnetNetwork = getFlashnetNetworkForSpark(sparkNetwork);
  const usdbTokenAddress = flashnetNetwork ? getFlashnetUsdbTokenAddress(flashnetNetwork) : null;

  // ---- State ----
  const [tab, setTab] = useState<Tab>("activity");
  const [usdbBalanceFallback, setUsdbBalanceFallback] = useState<bigint | null>(null);
  const [rewardsSummary, setRewardsSummary] = useState<FlashnetRewardsWire | null>(null);
  const [rewardsPayouts, setRewardsPayouts] = useState<FlashnetRewardsPayoutsWire | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rewardsError, setRewardsError] = useState<string | null>(null);

  // ---- Activity ----
  const [activity, setActivity] = useState<UsdbActivityItem[] | null>(null);
  const [activityLoading, setActivityLoading] = useState(true);

  // ---- Data fetching ----
  const refreshBalances = useCallback(async () => {
    if (!isConnected.SPARK) {
      setLoading(false);
      setError("Spark must be connected to use USDB.");
      return;
    }
    if (!flashnetNetwork) {
      setLoading(false);
      setError("Flashnet is only available when Spark is on mainnet or regtest.");
      return;
    }

    setLoading(true);
    setError(null);
    setRewardsError(null);

    let nextRewardsError: string | null = null;
    const rewardsSummaryP = backgroundApi.flashnetGetRewards().catch((err) => {
      nextRewardsError = err instanceof Error ? err.message : "Failed to load rewards summary.";
      return null;
    });
    const rewardsPayoutsP = backgroundApi.flashnetGetRewardsPayouts({ limit: 10 }).catch((err) => {
      nextRewardsError ??= err instanceof Error ? err.message : "Failed to load rewards history.";
      return null;
    });

    try {
      const [flashnet] = await Promise.all([
        backgroundApi.flashnetGetBalance(),
        loadAssets(),
      ] as const);
      setUsdbBalanceFallback(BigInt(flashnet.usdbBalance));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load USDB balances.");
    }

    const [rewardsSummaryWire, rewardsPayoutsWire] = await Promise.all([
      rewardsSummaryP,
      rewardsPayoutsP,
    ]);
    setRewardsSummary(rewardsSummaryWire);
    setRewardsPayouts(rewardsPayoutsWire);
    setRewardsError(nextRewardsError);
    setLoading(false);
  }, [flashnetNetwork, isConnected.SPARK, loadAssets]);

  const loadActivity = useCallback(async () => {
    if (!isConnected.SPARK || !usdbTokenAddress) {
      setActivityLoading(false);
      return;
    }
    setActivityLoading(true);
    try {
      const txs = await backgroundApi.listTransactions(buildSparkActivityFilter(), "SPARK");
      const items: UsdbActivityItem[] = txs
        .filter(
          (tx): tx is UnifiedTransaction & { type: "send" | "receive" } =>
            (tx.type === "send" || tx.type === "receive") &&
            getKnownAsset("SPARK", sparkNetwork, tx.asset?.id)?.ticker === "USDB",
        )
        .map((tx) => ({
          id: tx.id,
          type: tx.type,
          amount: formatUsdbAmount(tx.amount, tx.asset?.precision ?? USDB_DECIMALS),
          status: normalizeUnifiedStatus(tx.status),
          timestamp: tx.timestamp,
          txid: tx.id,
        }))
        .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));

      setActivity(items);
    } catch {
      // A failed refresh keeps the last known list.
    } finally {
      setActivityLoading(false);
    }
  }, [isConnected.SPARK, sparkNetwork, usdbTokenAddress]);

  useEffect(() => {
    void refreshBalances();
    void loadActivity();
  }, [refreshBalances, loadActivity]);

  // ---- Derived ----
  const usdbAssetView = useMemo(() => {
    return (
      assetInventory.find(
        (asset) =>
          asset.accountId === "SPARK" &&
          asset.accountNetwork === sparkNetwork &&
          getKnownAsset("SPARK", sparkNetwork, asset.asset_id)?.ticker === "USDB",
      ) ?? null
    );
  }, [assetInventory, sparkNetwork]);

  const usdbBalance = useMemo(() => {
    if (!usdbAssetView) return usdbBalanceFallback;
    return BigInt(
      usdbAssetView.balance.spendable ||
        usdbAssetView.balance.available ||
        usdbAssetView.balance.total ||
        0,
    );
  }, [usdbAssetView, usdbBalanceFallback]);

  const usdbBalanceDisplay = useMemo(
    () => (usdbBalance === null ? null : Number(usdbBalance) / 10 ** USDB_DECIMALS),
    [usdbBalance],
  );

  // Only Flashnet knows the rate: it depends on the account's 24h trading volume.
  const currentRewardRatePct = rewardsSummary?.rewardsPercent ?? null;
  const estimatedSatsToday = rewardsSummary ? parseBigInt(rewardsSummary.estimatedSatsToday) : 0n;
  const rewardsReason =
    rewardsSummary?.excludedReason ||
    rewardsSummary?.unavailableReason ||
    rewardsPayouts?.excludedReason ||
    rewardsPayouts?.unavailableReason ||
    rewardsError;
  const rewardsVolumeToday = rewardsSummary
    ? parseBigInt(rewardsSummary.volumeUtcTodaySwapSats)
    : 0n;
  const recentPayouts = rewardsPayouts?.payouts ?? [];
  const latestPaidPayout =
    recentPayouts.find((p) => p.status === "paid") ?? recentPayouts[0] ?? null;
  const summaryLoading = loading && !rewardsSummary;
  const payoutsLoading = loading && !rewardsPayouts;

  // ---- Handlers ----
  const handleBack = () => goBack("dashboard");

  const handleDeposit = () => {
    if (!usdbAssetView) return;
    setDepositPreSelectedAssetId(usdbAssetView.asset_id);
    setCurrentView("deposit");
  };

  const handleSwap = () => setCurrentView("swap");

  const handleWithdraw = () => {
    if (!usdbAssetView) return;
    setSelectedAsset(mapAssetViewToWalletAsset(usdbAssetView));
    setWithdrawPreSelectedAssetId(usdbAssetView.asset_id);
    setCurrentView("withdraw");
  };

  const renderPayoutAmount = (payout: FlashnetRewardsPayoutWire) => {
    const total = parseBigInt(payout.payoutSats);
    return total > 0n ? formatBtcAmount(Number(total)) : "—";
  };

  // ---- Render ----
  return (
    <div className="h-screen bg-background text-foreground font-display flex flex-col overflow-hidden">
      <PageHeader
        title="USDB"
        onBack={handleBack}
        right={
          <button
            onClick={() => {
              void refreshBalances();
              void loadActivity();
            }}
            className="flex size-10 items-center justify-center rounded-full bg-surface-card text-muted-foreground transition-all hover:bg-accent hover:text-foreground active:scale-95"
          >
            <Icon
              name="refresh"
              className={cn("text-icon-lg", loading && "ks-refresh-spin animate-spin")}
            />
          </button>
        }
      />

      <ScrollArea className="flex-1" viewportClassName="px-5 pb-6">
        <main className="space-y-6">
          {/* ── Hero Balance ──────────────────────────────────── */}
          <div className="flex flex-col items-center justify-center pt-4">
            <div className="mb-4 shadow-lg relative">
              <AssetIcon ticker="USDB" size={64} />
              <div className="absolute -bottom-1 -right-1 size-icon-lg bg-card  rounded-full flex items-center justify-center overflow-hidden shadow-sm">
                <img
                  src="/icons/spark/Asterisk/Spark Asterisk White.svg"
                  alt="Spark"
                  className="size-3 object-contain"
                />
              </div>
            </div>

            <h1 className="text-xl font-bold text-white mb-1">USDB</h1>

            {loading && usdbBalance === null ? (
              <Skeleton className="mt-1 h-10 w-32 rounded-lg" />
            ) : (
              <>
                <div className="flex items-baseline gap-1.5">
                  <span className="text-4xl font-bold bg-gradient-headline bg-clip-text text-transparent tabular-nums">
                    {usdbBalance === null ? "—" : formatUsdb(usdbBalance)}
                  </span>
                  <span className="text-sm font-medium text-muted-foreground">USDB</span>
                </div>
                {currentRewardRatePct !== null && currentRewardRatePct > 0 && (
                  <div className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-3 py-1">
                    <Icon name="trending_up" className="text-primary text-icon-sm" />
                    <span className="text-xs font-bold text-primary">
                      {currentRewardRatePct.toFixed(1)}% variable
                    </span>
                  </div>
                )}
              </>
            )}
          </div>

          {/* ── Error ─────────────────────────────────────────── */}
          {error && (
            <div className="rounded-2xl bg-danger/10 px-4 py-3 text-sm text-danger">{error}</div>
          )}

          {/* ── Actions ─────────────────────────────────────── */}
          <div className="grid grid-cols-3 gap-2.5 mt-4">
            <ActionTile
              icon={<Icon name="arrow_downward" className="text-icon-xl" />}
              label={t("walletUx.receive")}
              onClick={handleDeposit}
              disabled={!usdbAssetView}
            />
            <ActionTile
              icon={<Icon name="sync_alt" className="text-icon-xl" />}
              label="Swap"
              onClick={handleSwap}
            />
            <ActionTile
              icon={<Icon name="arrow_upward" className="text-icon-xl" />}
              label={t("walletUx.send")}
              onClick={handleWithdraw}
              disabled={!usdbAssetView}
            />
          </div>

          {/* ── Tabs ──────────────────────────────────────────── */}
          <div className="flex gap-2">
            {(["activity", "rewards"] as const).map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={cn(
                  "flex-1 rounded-full border px-4 py-2.5 text-sm font-bold transition-all active:scale-95",
                  tab === t
                    ? "border-white/20 bg-white/12 text-white shadow-inner"
                    : "border-white/8 bg-white/5 text-white/55 hover:border-white/14 hover:bg-white/[0.08] hover:text-white/80",
                )}
              >
                {t === "activity" ? "Activity" : "Rewards"}
              </button>
            ))}
          </div>

          {/* ── Activity Tab ─────────────────────────────────── */}
          {tab === "activity" && (
            <div className="space-y-3">
              {activity === null ? (
                activityLoading ? (
                  <SkeletonListRows />
                ) : (
                  <div className="text-center py-10 text-muted-foreground">
                    <Icon
                      name="history_toggle_off"
                      className="text-icon-4xl mb-2 opacity-50 block"
                    />
                    <p>Unavailable</p>
                  </div>
                )
              ) : activity.length === 0 ? (
                <div className="text-center py-10 text-muted-foreground">
                  <Icon name="history_toggle_off" className="text-icon-4xl mb-2 opacity-50 block" />
                  <p>No USDB transactions yet</p>
                </div>
              ) : (
                activity.slice(0, 20).map((item) => {
                  const isReceive = item.type === "receive";
                  return (
                    <div
                      key={item.id}
                      className="p-4 rounded-2xl bg-card  flex items-center justify-between shadow-inner hover:bg-accent transition-colors"
                    >
                      <div className="flex items-center gap-3">
                        <div
                          className={cn(
                            "size-10 rounded-xl flex items-center justify-center shadow-inner ",
                            isReceive
                              ? "bg-primary/20 text-primary"
                              : "bg-white/10 text-muted-foreground",
                          )}
                        >
                          <Icon
                            name={isReceive ? "south_west" : "north_east"}
                            className="text-icon-xl"
                          />
                        </div>
                        <div className="flex flex-col">
                          <span className="font-bold text-sm text-white tracking-wide">
                            {isReceive ? "Received USDB" : "Sent USDB"}
                          </span>
                          <div className="flex items-center gap-2 mt-1">
                            <StatusBadge
                              status={mapStatusToBadge(item.status)}
                              className="px-1.5 py-0.5"
                            />
                            <span className="text-xxs text-muted-foreground">
                              {formatRelativeDate(item.timestamp)}
                            </span>
                          </div>
                        </div>
                      </div>
                      <div className="text-right">
                        <p
                          className={cn(
                            "font-bold text-sm tracking-wide",
                            isReceive ? "text-primary" : "text-white",
                          )}
                        >
                          {isReceive ? "+" : "-"}
                          {item.amount}
                        </p>
                        <p className="text-xxs font-bold text-muted-foreground uppercase tracking-wider mt-0.5">
                          USDB
                        </p>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* ── Rewards Tab ──────────────────────────────────── */}
          {tab === "rewards" && (
            <div className="space-y-4">
              {/* Current Rate */}
              <div className="rounded-2xl bg-primary/5 p-5">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-xs font-bold text-white/40 uppercase tracking-wider">
                      Current Rate
                    </p>
                    {summaryLoading ? (
                      <Skeleton className="mt-2 h-9 w-20" />
                    ) : (
                      <p className="mt-2 text-3xl font-bold text-white">
                        {currentRewardRatePct !== null
                          ? `${currentRewardRatePct.toFixed(1)}%`
                          : "—"}
                      </p>
                    )}
                  </div>
                  <div className="size-12 rounded-2xl bg-primary/10 flex items-center justify-center">
                    <Icon name="trending_up" className="text-primary text-icon-2xl" />
                  </div>
                </div>
                {summaryLoading ? (
                  <Skeleton className="mt-3 h-4 w-48" tone="secondary" />
                ) : (
                  <p className="mt-3 text-xs text-muted-foreground">
                    {rewardsReason
                      ? rewardsReason
                      : rewardsSummary
                        ? `Tracked for ${rewardsSummary.usdbBalanceDisplay} USDB on your Spark account.`
                        : usdbBalanceDisplay === null
                          ? "—"
                          : usdbBalanceDisplay >= 10
                            ? "Flashnet has not reported a rate for this account yet."
                            : "Rewards begin once you hold at least 10 USDB."}
                  </p>
                )}
                <p className="mt-2 text-xs text-muted-foreground">
                  Flashnet pays these rewards in BTC, not KaleidoSwap. The rate depends on your
                  24-hour trading volume, can change at any time and is not guaranteed. USDB is
                  issued by Brale.{" "}
                  <a
                    href={FLASHNET_USDB_REWARDS_DOC_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline underline-offset-4 hover:text-foreground"
                  >
                    How rewards work
                  </a>
                </p>
              </div>

              {/* Stats Grid */}
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-2xl  bg-white/[0.04] p-4">
                  <p className="text-xxs font-bold text-white/35 uppercase tracking-wider">
                    Est. today
                  </p>
                  {summaryLoading ? (
                    <StatSkeleton />
                  ) : (
                    <>
                      <p className="mt-2 text-lg font-bold text-white">
                        {estimatedSatsToday > 0n
                          ? formatBtcAmount(Number(estimatedSatsToday))
                          : "—"}
                      </p>
                      <p className="mt-1 text-xs text-white/30">
                        {estimatedSatsToday > 0n
                          ? formatFiatValue(Number(estimatedSatsToday))
                          : "Updates from Flashnet"}
                      </p>
                    </>
                  )}
                </div>

                <div className="rounded-2xl  bg-white/[0.04] p-4">
                  <p className="text-xxs font-bold text-white/35 uppercase tracking-wider">
                    Latest payout
                  </p>
                  {payoutsLoading ? (
                    <StatSkeleton />
                  ) : (
                    <>
                      <p className="mt-2 text-lg font-bold text-white">
                        {latestPaidPayout ? renderPayoutAmount(latestPaidPayout) : "—"}
                      </p>
                      <p className="mt-1 text-xs text-white/30">
                        {latestPaidPayout
                          ? formatRewardDate(latestPaidPayout.paidAt || latestPaidPayout.day)
                          : "Paid daily at 01:00 UTC"}
                      </p>
                    </>
                  )}
                </div>

                <div className="rounded-2xl  bg-white/[0.04] p-4">
                  <p className="text-xxs font-bold text-white/35 uppercase tracking-wider">
                    24h volume
                  </p>
                  {summaryLoading ? (
                    <StatSkeleton />
                  ) : (
                    <>
                      <p className="mt-2 text-lg font-bold text-white">
                        {rewardsSummary ? formatSats(rewardsVolumeToday) : "—"}
                      </p>
                      <p className="mt-1 text-xs text-white/30">
                        {rewardsSummary
                          ? `${rewardsSummary.volumeUtcTodaySwapCount} swaps today`
                          : "—"}
                      </p>
                    </>
                  )}
                </div>

                <div className="rounded-2xl  bg-white/[0.04] p-4">
                  <p className="text-xxs font-bold text-white/35 uppercase tracking-wider">
                    Total loaded
                  </p>
                  {payoutsLoading ? (
                    <StatSkeleton />
                  ) : (
                    <>
                      <p className="mt-2 text-lg font-bold text-white">
                        {recentPayouts.length > 0
                          ? formatBtcAmount(
                              Number(
                                recentPayouts.reduce((s, p) => s + parseBigInt(p.payoutSats), 0n),
                              ),
                            )
                          : "—"}
                      </p>
                      <p className="mt-1 text-xs text-white/30">
                        {recentPayouts.length > 0
                          ? `${recentPayouts.length} payouts`
                          : rewardsPayouts
                            ? "No payouts yet"
                            : "—"}
                      </p>
                    </>
                  )}
                </div>
              </div>

              {/* Recent Payouts */}
              <div>
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-bold text-muted-foreground uppercase tracking-wider">
                    Recent Payouts
                  </h3>
                  {rewardsPayouts?.pagination?.total ? (
                    <span className="rounded-full  px-2.5 py-1 text-xxs font-semibold text-muted-foreground">
                      {rewardsPayouts.pagination.total} total
                    </span>
                  ) : null}
                </div>

                {payoutsLoading ? (
                  <SkeletonListRows />
                ) : recentPayouts.length > 0 ? (
                  <div className="space-y-2">
                    {recentPayouts.map((payout) => {
                      const delegated = parseBigInt(payout.endorsementsPayoutSats);
                      return (
                        <div
                          key={`${payout.day}-${payout.txId || payout.createdAt}`}
                          className="p-4 rounded-2xl bg-card  flex items-center justify-between shadow-inner"
                        >
                          <div className="flex items-center gap-3">
                            <div
                              className={cn(
                                "size-10 rounded-xl flex items-center justify-center shadow-inner ",
                                payout.status === "paid"
                                  ? "bg-primary/20 text-primary"
                                  : "bg-white/10 text-muted-foreground",
                              )}
                            >
                              <Icon
                                name={payout.status === "paid" ? "check_circle" : "schedule"}
                                className="text-icon-xl"
                              />
                            </div>
                            <div className="flex flex-col">
                              <span className="font-bold text-sm text-white">
                                {formatRewardDate(payout.day)}
                              </span>
                              <div className="flex items-center gap-2 mt-0.5">
                                <span
                                  className={cn(
                                    "text-xxs font-bold uppercase tracking-wider",
                                    payout.status === "paid" ? "text-primary/70" : "text-white/35",
                                  )}
                                >
                                  {payout.status === "paid" ? "Paid" : payout.status || "Pending"}
                                </span>
                                {delegated > 0n && (
                                  <span className="text-xxs text-white/30">+ delegated</span>
                                )}
                              </div>
                            </div>
                          </div>
                          <div className="text-right">
                            <p className="font-bold text-sm text-white">
                              {renderPayoutAmount(payout)}
                            </p>
                            <p className="text-xxs text-white/35 mt-0.5">
                              {payout.usdbBalanceDisplay || "0"} USDB
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="text-center py-8 text-muted-foreground">
                    <Icon name="payments" className="mx-auto mb-2 block text-icon-3xl opacity-40" />
                    {rewardsPayouts ? (
                      <p className="text-sm">
                        No payouts yet. Flashnet pays rewards daily at 01:00 UTC.
                      </p>
                    ) : (
                      <p className="text-sm">Unavailable</p>
                    )}
                  </div>
                )}
              </div>

              {/* Rewards Rules */}
              <div className="rounded-2xl  bg-white/[0.04] p-4">
                <p className="text-xxs font-bold text-white/35 uppercase tracking-wider mb-3">
                  Rewards Rules
                </p>
                <div className="space-y-2 text-sm text-muted-foreground">
                  <div className="flex justify-between">
                    <span>Min balance</span>
                    <span className="font-bold text-white">10 USDB</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Max rewarded</span>
                    <span className="font-bold text-white">500,000 USDB</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Payout timing</span>
                    <span className="font-bold text-white">Daily 01:00 UTC</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Payout asset</span>
                    <span className="font-bold text-white">BTC on Spark</span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </main>
      </ScrollArea>
    </div>
  );
}
