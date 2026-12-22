import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type { AccountReceiveResult } from "@/lib/transfers/execution";
import type { AccountId } from "@/lib/wallet/routing";
import { BTC_ASSET_ID } from "@/types/wallet";

type DepositDetectionNetwork = "onchain" | "lightning" | "spark" | "arkade" | "liquid";

interface ReadDepositDetectionMetricArgs {
  selectedAssetId: string;
  effectiveAssetId: string;
  network: DepositDetectionNetwork;
  btcSelectedAccount: AccountId;
  accountReceiveResult: AccountReceiveResult | null;
  isRgbConnected: boolean;
  newSparkAssetId: string;
}

function toMetricAmount(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function getArkadeBalanceMetric(
  vtxos: Record<string, unknown>[],
  effectiveAssetId: string,
): number {
  if (effectiveAssetId === BTC_ASSET_ID) {
    return vtxos.reduce((total, vtxo) => total + toMetricAmount(vtxo.value ?? vtxo.amount), 0);
  }

  const watchEveryAsset = effectiveAssetId.startsWith("new:");
  return vtxos.reduce((total, vtxo) => {
    if (!Array.isArray(vtxo.assets)) return total;
    return (
      total +
      vtxo.assets.reduce((assetTotal, asset) => {
        if (!asset || typeof asset !== "object") return assetTotal;
        const entry = asset as Record<string, unknown>;
        if (!watchEveryAsset && entry.assetId !== effectiveAssetId) return assetTotal;
        return assetTotal + toMetricAmount(entry.amount);
      }, 0)
    );
  }, 0);
}

function isAssetNotFoundError(error: unknown): boolean {
  return (
    !!error && typeof error === "object" && (error as { code?: unknown }).code === "ASSET_NOT_FOUND"
  );
}

export interface SparkTokenArrival {
  id: string;
  ticker: string;
  name: string;
}

export interface SparkTokenSnapshotEntry extends SparkTokenArrival {
  amount: bigint;
}

export type SparkTokenSnapshot = Map<string, SparkTokenSnapshotEntry>;

function toBaseUnits(value: string): bigint {
  try {
    return BigInt(value);
  } catch {
    return 0n;
  }
}

/**
 * Only the explicit "new Spark asset" receive accepts an unspecified token.
 * A token balance change must never complete a BTC or Lightning receive.
 */
export function shouldWatchSparkTokens(
  args: Pick<
    ReadDepositDetectionMetricArgs,
    | "selectedAssetId"
    | "effectiveAssetId"
    | "network"
    | "btcSelectedAccount"
    | "accountReceiveResult"
    | "newSparkAssetId"
  >,
): boolean {
  return (
    args.network === "spark" &&
    args.selectedAssetId === args.newSparkAssetId &&
    args.effectiveAssetId === args.newSparkAssetId &&
    !!args.newSparkAssetId
  );
}

export async function readSparkTokenSnapshot(): Promise<SparkTokenSnapshot> {
  const balances = await backgroundApi.getSparkTokenBalances();
  const snapshot: SparkTokenSnapshot = new Map();
  for (const balance of balances) {
    if (snapshot.has(balance.id)) continue;
    snapshot.set(balance.id, {
      id: balance.id,
      ticker: balance.ticker,
      name: balance.name,
      amount: toBaseUnits(balance.amount),
    });
  }
  return snapshot;
}

/** First token that is new or whose balance grew since the baseline. */
export function findSparkTokenArrival(
  baseline: SparkTokenSnapshot,
  current: SparkTokenSnapshot,
): SparkTokenArrival | null {
  for (const entry of current.values()) {
    if (entry.amount > (baseline.get(entry.id)?.amount ?? 0n)) {
      return { id: entry.id, ticker: entry.ticker, name: entry.name };
    }
  }
  return null;
}

export async function readDepositDetectionMetric(
  args: ReadDepositDetectionMetricArgs,
): Promise<number | null> {
  // Guard: when the user is creating a brand-new RGB asset and hasn't
  // entered an asset ID yet, `effectiveAssetId` is the empty string. The
  // SDK rejects empty IDs with "Invalid asset ID:" — bail out instead of
  // poll-spamming an error every cycle.
  if (!args.effectiveAssetId.trim() && args.selectedAssetId !== BTC_ASSET_ID) {
    return null;
  }

  const {
    selectedAssetId,
    effectiveAssetId,
    network,
    btcSelectedAccount,
    accountReceiveResult,
    isRgbConnected,
    newSparkAssetId,
  } = args;

  if (selectedAssetId === BTC_ASSET_ID && accountReceiveResult) {
    if (btcSelectedAccount === "SPARK") {
      const balance = await backgroundApi.getOnchainBalance("SPARK");
      return (balance.confirmed ?? 0) + (balance.unconfirmed ?? 0);
    }

    if (btcSelectedAccount === "ARKADE") {
      // The Arkade receive also shows an on-chain boarding address; count its
      // UTXOs (mempool included) so an on-chain deposit is detected before it
      // is boarded into a VTXO.
      const [vtxos, boarding] = await Promise.all([
        backgroundApi.getArkVtxos(),
        backgroundApi.getArkBoardingUtxos().catch(() => []),
      ]);
      return (
        getArkadeBalanceMetric(vtxos, BTC_ASSET_ID) +
        boarding.reduce((total, utxo) => total + toMetricAmount(utxo.value), 0)
      );
    }

    if (btcSelectedAccount === "LIQUID") {
      // Bounded force-rescan first — Liquid reads are otherwise coalesced for
      // 20-30s, which made deposit detection lag by up to a minute.
      await backgroundApi.refreshLiquidSnapshot().catch(() => undefined);
      const balance = await backgroundApi.getOnchainBalance("LIQUID");
      return (balance.confirmed ?? 0) + (balance.unconfirmed ?? 0);
    }

    const balance = await backgroundApi.getOnchainBalance(isRgbConnected ? "RGB_LN" : undefined);
    return (balance.confirmed ?? 0) + (balance.unconfirmed ?? 0);
  }

  if (network === "spark") {
    // This flow watches token snapshots; BTC arriving is not a token deposit.
    if (effectiveAssetId === newSparkAssetId) return null;
    if (effectiveAssetId !== BTC_ASSET_ID && effectiveAssetId !== newSparkAssetId) {
      try {
        const balance = await backgroundApi.getAssetBalance(effectiveAssetId, "SPARK");
        return balance.available ?? balance.total ?? 0;
      } catch (error) {
        // A missing listing is not proof of zero holdings (restore/indexer lag).
        // Wait for a successful baseline instead of reporting existing funds as new.
        if (isAssetNotFoundError(error)) return null;
        throw error;
      }
    }

    const balance = await backgroundApi.getOnchainBalance("SPARK");
    return (balance.confirmed ?? 0) + (balance.unconfirmed ?? 0);
  }

  if (network === "arkade") {
    // VTXO lifecycle renewal can merge/split entries without receiving funds,
    // so count changes are not a deposit signal. Watch the spendable BTC or
    // Arkade-asset total instead; lifecycle reshaping preserves that value.
    const vtxos = await backgroundApi.getArkVtxos();
    return getArkadeBalanceMetric(vtxos, effectiveAssetId);
  }

  if (network === "liquid") {
    // Bounded force-rescan first (see the BTC branch above).
    await backgroundApi.refreshLiquidSnapshot().catch(() => undefined);
    // A brand-new Liquid asset has no id to watch yet ("new:LIQUID") — one
    // confidential address receives anything, so watch the count of Liquid
    // assets instead: any incoming asset creates a new entry.
    if (effectiveAssetId.startsWith("new:")) {
      const assets = await backgroundApi.listAllAssets();
      return assets.filter((a) => a.protocol === "LIQUID").length;
    }
    // A known Liquid asset (USDt…) watches that asset's balance; L-BTC via the
    // Liquid rail watches the confirmed+unconfirmed on-chain balance.
    if (effectiveAssetId !== BTC_ASSET_ID) {
      const balance = await backgroundApi.getAssetBalance(effectiveAssetId, "LIQUID");
      return balance.available ?? balance.total ?? 0;
    }
    const balance = await backgroundApi.getOnchainBalance("LIQUID");
    return (balance.confirmed ?? 0) + (balance.unconfirmed ?? 0);
  }

  if (network === "onchain") {
    // RGB on-chain assets must be queried on the RGB adapter — the active
    // adapter may be SPARK/ARKADE which doesn't know about RGB asset IDs.
    const balance = await backgroundApi.getAssetBalance(effectiveAssetId, "RGB_LN");
    return balance.future ?? balance.total ?? 0;
  }

  if (network === "lightning") {
    // RGB asset received over Lightning lands in the channel balance, which the
    // node reports as `offchain_outbound` (the amount you can now spend over
    // LN) — the on-chain `total`/`settled` fields do NOT move on an LN receive,
    // so watching `total` alone would never detect it. Watch both so any
    // increase (LN settle or an on-chain fallback) is caught. Without this
    // branch the function returned null and the 5s balance poll was a no-op for
    // RGB-LN deposits, leaving only the invoice-status poll. BTC-over-LN
    // deposits are handled by the BTC branch above via accountReceiveResult.
    if (effectiveAssetId && effectiveAssetId !== BTC_ASSET_ID) {
      const balance = await backgroundApi.getAssetBalance(effectiveAssetId, "RGB_LN");
      return (balance.total ?? 0) + (balance.offchain_outbound ?? 0);
    }
    return null;
  }

  return null;
}
