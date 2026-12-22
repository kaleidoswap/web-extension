import { useCallback, useEffect, useRef, useState } from "react";

import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type { NodeInfoResponse, OnchainBalance } from "@/lib/runtime/background-api-protocol";
import { fetchAndCache, readCache } from "@/lib/runtime/query-cache";
import { getRgbBalanceCacheKey } from "@/lib/dashboard-network-summary";
import { getLightningSpendableBalanceSat } from "@/lib/wallet/node-info";
import type { WalletAccountId } from "@/lib/wallet/accounts";
import type { ProtocolType } from "@/protocols/types/base";
import type { UnifiedAssetView } from "@/types/wallet";
import {
  detectIncoming,
  type BalanceSnapshot,
  type IncomingEvent,
  type IncomingTracker,
} from "@/lib/notifications/incoming-detector";
import { getKnownAsset } from "@/lib/assets/known-assets";
import { useWalletStore } from "@/store/wallet-store";

import { ARKADE_BALANCE_CACHE_KEY } from "./use-arkade-spendable-sats";

const POLL_MS = 30_000;
const VISIBLE_MS = 5_000;
const MAX_VISIBLE = 3;

const ACCOUNT_LOCATION: Record<WalletAccountId, string> = {
  RGB: "RGB",
  RGB_L1: "RGB",
  SPARK: "Spark",
  ARKADE: "Arkade",
  LIQUID: "Liquid",
  BARK: "Ark",
};

interface BtcSource {
  accountId: WalletAccountId;
  protocol: ProtocolType;
  cacheKey: string;
  location: string;
}

const BTC_SOURCES: BtcSource[] = [
  {
    accountId: "RGB",
    protocol: "RGB_LN",
    cacheKey: getRgbBalanceCacheKey("RGB"),
    location: "On-chain",
  },
  {
    accountId: "RGB_L1",
    protocol: "RGB_L1",
    cacheKey: getRgbBalanceCacheKey("RGB_L1"),
    location: "On-chain",
  },
  {
    accountId: "SPARK",
    protocol: "SPARK",
    cacheKey: "balance:onchain:SPARK",
    location: "Spark",
  },
  {
    accountId: "ARKADE",
    protocol: "ARKADE",
    cacheKey: ARKADE_BALANCE_CACHE_KEY,
    location: "Arkade",
  },
  {
    accountId: "LIQUID",
    protocol: "LIQUID",
    cacheKey: "balance:onchain:LIQUID",
    location: "Liquid",
  },
];

/** Reuse a reading another screen just took; fetch only when it has gone stale. */
async function readOrFetch<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
  const cached = readCache<T>(key, POLL_MS - 5_000);
  if (cached && !cached.isStale) return cached.data;
  return fetchAndCache<T>(key, fetcher);
}

function btcSnapshot(
  key: string,
  location: string,
  total: number,
  settled: number,
): BalanceSnapshot {
  return {
    key,
    ticker: "BTC",
    location,
    precision: 8,
    isBtc: true,
    total,
    settled,
    recognized: true,
  };
}

/** Tokens whose id the wallet knows; anything else may carry a borrowed ticker. */
export function isRecognizedAsset(asset: UnifiedAssetView): boolean {
  return Boolean(getKnownAsset(asset.accountId, asset.accountNetwork, asset.asset_id));
}

export function assetSnapshot(asset: UnifiedAssetView): BalanceSnapshot {
  const b = asset.balance;
  const isRgb = asset.accountId === "RGB" || asset.accountId === "RGB_L1";
  // Only differences matter, so each family just needs one consistent reading:
  // RGB counts incoming transfers in `future` and Lightning holdings in
  // `offchain_outbound`; the account-native assets report `total`/`pending`.
  const total = isRgb ? b.future + b.offchain_outbound : b.total;
  const settled = isRgb ? b.settled + b.offchain_outbound : Math.max(b.total - b.pending, 0);
  return {
    key: `asset:${asset.key}:${asset.accountNetwork ?? ""}`,
    ticker: asset.ticker,
    location: ACCOUNT_LOCATION[asset.accountId] ?? asset.accountId,
    precision: asset.precision,
    isBtc: false,
    total,
    settled,
    assetKey: asset.key,
    assetId: asset.asset_id,
    recognized: isRecognizedAsset(asset),
  };
}

/**
 * Watches balances while the wallet is open and surfaces each arrival once.
 * The first reading of every balance is only a baseline, so opening the popup
 * never replays old deposits.
 */
export function useIncomingNotifications({ suppress }: { suppress: boolean }) {
  const accounts = useWalletStore((state) => state.accounts);
  const assetInventory = useWalletStore((state) => state.assetInventory);
  const loadAssets = useWalletStore((state) => state.loadAssets);
  const hiddenAssetIds = useWalletStore((state) => state.hiddenAssetIds);
  const tracker = useRef<IncomingTracker>(new Map());
  const suppressRef = useRef(suppress);
  suppressRef.current = suppress;
  const [events, setEvents] = useState<IncomingEvent[]>([]);

  const publish = useCallback((found: IncomingEvent[]) => {
    if (found.length === 0 || suppressRef.current) return;
    setEvents((current) => [...current, ...found].slice(-MAX_VISIBLE));
    for (const event of found) {
      window.setTimeout(() => {
        setEvents((current) => current.filter((item) => item.id !== event.id));
      }, VISIBLE_MS);
    }
  }, []);

  const dismiss = useCallback((id: string) => {
    setEvents((current) => current.filter((item) => item.id !== id));
  }, []);

  // Native BTC per account, plus Lightning held by the RGB node.
  const accountsKey = BTC_SOURCES.map(
    ({ accountId }) =>
      `${accountId}:${accounts[accountId].connected}:${accounts[accountId].network}`,
  ).join("|");
  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      const current = useWalletStore.getState().accounts;
      const readings = await Promise.all(
        BTC_SOURCES.filter(({ accountId }) => current[accountId].connected).map(async (source) => {
          try {
            const balance = await readOrFetch<OnchainBalance>(source.cacheKey, () =>
              backgroundApi.getOnchainBalance(source.protocol),
            );
            const network = current[source.accountId].network;
            return btcSnapshot(
              `btc:${source.accountId}:${network}`,
              source.location,
              balance.total ?? balance.confirmed ?? 0,
              balance.confirmed ?? 0,
            );
          } catch {
            return null;
          }
        }),
      );
      if (current.RGB.connected) {
        try {
          const info = await readOrFetch<NodeInfoResponse>("node-info:RGB", () =>
            backgroundApi.getNodeInfo("RGB_LN"),
          );
          const sats = getLightningSpendableBalanceSat(info);
          readings.push(btcSnapshot(`btc:RGB-LN:${current.RGB.network}`, "Lightning", sats, sats));
        } catch {
          // Lightning stays out of this round.
        }
      }
      if (cancelled) return;
      publish(
        detectIncoming(
          tracker.current,
          readings.filter((r) => r !== null),
        ),
      );
      void loadAssets();
    };
    void poll();
    const timer = window.setInterval(() => void poll(), POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [accountsKey, loadAssets, publish]);

  // Tokens ride the store's asset pipeline, which every screen keeps fresh.
  // Hidden assets still update their baseline but never announce themselves.
  useEffect(() => {
    const hidden = new Set(hiddenAssetIds);
    const snapshots = assetInventory
      .filter((asset) => !asset.isNativeBtc && accounts[asset.accountId]?.connected)
      .map(assetSnapshot);
    const found = detectIncoming(tracker.current, snapshots);
    publish(
      found.filter((event) => !event.snapshot.assetId || !hidden.has(event.snapshot.assetId)),
    );
  }, [accounts, assetInventory, hiddenAssetIds, publish]);

  return { events, dismiss };
}
