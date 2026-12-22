import { log } from "@/lib/log";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import {
  isCanonicalRgbAssetId,
  isRgbAssetView,
  mapAssetViewToWalletAsset,
  getAccountIdForProtocol,
  mapUnifiedToAssetView,
} from "@/lib/assets/utils";
import type { StoreSlice, AssetsSlice } from "./types";
import type { UnifiedAssetView } from "@/types/wallet";
import type { ProtocolType } from "@/protocols/types/base";

const ASSET_INVENTORY_TTL_MS = 30_000;
/**
 * Shorter TTL applied when the previous load returned an empty Spark/Arkade/Liquid
 * balance (BTC sats 0 AND no token balances) even though the account is
 * connected. This is almost always the SDK still warming up; a 30 s pin would
 * strand the swap UI on "0 sats" for half a minute. Capped retries so a user
 * who genuinely has 0 balance doesn't trigger a refetch loop.
 */
const ASSET_INVENTORY_EMPTY_SDK_TTL_MS = 1_500;
const MAX_EMPTY_SDK_REFRESHES = 6; // ~9 s of trying before accepting "really empty"

let inFlightLoad: Promise<void> | null = null;
let inFlightConnectedKey = "";
let lastLoadedAt = 0;
// Which protocols the last load covered. Protocols connect progressively
// during unlock; when the set grows, the TTL must not pin the partial
// inventory of an earlier load.
let lastLoadedConnectedKey = "";
let consecutiveEmptySparkLoads = 0;
let consecutiveEmptyArkadeLoads = 0;
let consecutiveEmptyLiquidLoads = 0;

export const createAssetsSlice: StoreSlice<AssetsSlice> = (set, get) => ({
  assets: [],
  assetInventory: [],
  assetInventoryLoading: false,
  assetInventoryLoadedProtocols: [],
  assetInventoryError: null,
  selectedAssetId: null,
  selectedAsset: null,

  balance: 0,
  address: "",
  network: "Bitcoin",
  payments: [],

  setAssets: (assets) => set({ assets }),
  setAssetInventory: (assetInventory) => set({ assetInventory }),
  setSelectedAssetId: (id) => set({ selectedAssetId: id }),
  setSelectedAsset: (asset) => set({ selectedAsset: asset }),

  setBalance: (balance) => set({ balance }),
  setAddress: (address) => set({ address }),
  setNetwork: (network) => set({ network }),
  setPayments: (payments) => set({ payments }),

  loadAssets: async (options) => {
    const force = options?.force === true;
    const { accounts } = get();
    const anyConnected =
      !!accounts?.RGB?.connected ||
      !!accounts?.RGB_L1?.connected ||
      !!accounts?.SPARK?.connected ||
      !!accounts?.ARKADE?.connected ||
      !!accounts?.LIQUID?.connected;

    if (!anyConnected) {
      lastLoadedAt = 0;
      lastLoadedConnectedKey = "";
      consecutiveEmptySparkLoads = 0;
      consecutiveEmptyArkadeLoads = 0;
      consecutiveEmptyLiquidLoads = 0;
      inFlightLoad = null;
      set({
        assets: [],
        assetInventory: [],
        assetInventoryLoading: false,
        assetInventoryLoadedProtocols: [],
        assetInventoryError: null,
      });
      return;
    }

    const connected: ProtocolType[] = [];
    if (accounts?.RGB?.connected) connected.push("RGB_LN");
    if (accounts?.RGB_L1?.connected) connected.push("RGB_L1");
    if (accounts?.SPARK?.connected) connected.push("SPARK");
    if (accounts?.ARKADE?.connected) connected.push("ARKADE");
    if (accounts?.LIQUID?.connected) connected.push("LIQUID");
    const connectedKey = connected
      .map((protocol) => {
        const account =
          accounts[protocol === "RGB_LN" ? "RGB" : (protocol as keyof typeof accounts)];
        return `${protocol}:${account?.network}:${account?.networkChangedAt}`;
      })
      .join("|");
    const current = (view: UnifiedAssetView) => {
      const account = get().accounts[view.accountId];
      return (
        account.connected &&
        view.accountNetwork === account.network &&
        view.accountNetworkChangedAt === account.networkChangedAt
      );
    };

    // Dedupe: a concurrent caller waits on the same promise. A caller that sees
    // more connected accounts than the running load (one connected mid-load
    // during unlock) runs again afterwards, or that account's assets would
    // wait for the next unrelated refresh.
    if (inFlightLoad) {
      if (connectedKey === inFlightConnectedKey) return inFlightLoad;
      return inFlightLoad.then(() => get().loadAssets(options));
    }

    // Pick the effective TTL. When the previous load reported an empty
    // SDK/WASM-backed account while connected, treat the result as transient
    // (probably warming up) and use a short TTL. Cap the consecutive
    // empty-retries so a real 0-balance wallet doesn't loop.
    const sparkConnected = !!accounts?.SPARK?.connected;
    const arkadeConnected = !!accounts?.ARKADE?.connected;
    const liquidConnected = !!accounts?.LIQUID?.connected;
    const inEmptySparkRetry =
      sparkConnected &&
      consecutiveEmptySparkLoads > 0 &&
      consecutiveEmptySparkLoads <= MAX_EMPTY_SDK_REFRESHES;
    const inEmptyArkadeRetry =
      arkadeConnected &&
      consecutiveEmptyArkadeLoads > 0 &&
      consecutiveEmptyArkadeLoads <= MAX_EMPTY_SDK_REFRESHES;
    const inEmptyLiquidRetry =
      liquidConnected &&
      consecutiveEmptyLiquidLoads > 0 &&
      consecutiveEmptyLiquidLoads <= MAX_EMPTY_SDK_REFRESHES;
    const effectiveTtl =
      inEmptySparkRetry || inEmptyArkadeRetry || inEmptyLiquidRetry
        ? ASSET_INVENTORY_EMPTY_SDK_TTL_MS
        : ASSET_INVENTORY_TTL_MS;

    // Fresh enough — skip the network round-trip. Only when the connected set
    // is unchanged: a newly connected protocol has no assets in the inventory yet.
    if (
      !force &&
      lastLoadedAt &&
      connectedKey === lastLoadedConnectedKey &&
      Date.now() - lastLoadedAt < effectiveTtl
    ) {
      return;
    }

    // A forced reload starts the empty-retry budgets over.
    if (force) {
      consecutiveEmptySparkLoads = 0;
      consecutiveEmptyArkadeLoads = 0;
      consecutiveEmptyLiquidLoads = 0;
    }

    set((state) => ({
      assetInventoryLoading: true,
      assetInventoryError: null,
      // Drop no-longer-connected protocols from the loaded set so their pills
      // pend again if they reconnect later.
      assetInventoryLoadedProtocols: state.assetInventoryLoadedProtocols.filter((protocol) =>
        connected.includes(protocol),
      ),
    }));

    // Enrich RGB assets through the adapter that produced them. RGB_L1 and
    // RGB_LN are separate accounts; querying every asset through RGB_LN can
    // leak a stale Lightning split into on-chain-only mode.
    const canLoadRgbBalances = !!accounts?.RGB?.connected || !!accounts?.RGB_L1?.connected;
    const zeroRgbBalance = (asset: UnifiedAssetView): UnifiedAssetView => ({
      ...asset,
      balance: {
        ...asset.balance,
        settled: 0,
        future: 0,
        spendable: 0,
        offchain_outbound: 0,
        offchain_inbound: 0,
      },
    });
    const enrichRgbView = async (asset: UnifiedAssetView): Promise<UnifiedAssetView> => {
      if (!isRgbAssetView(asset) || !isCanonicalRgbAssetId(asset.asset_id)) return asset;
      if (!canLoadRgbBalances) return zeroRgbBalance(asset);
      try {
        const b = await backgroundApi.getAssetBalance(
          asset.asset_id,
          asset.protocol === "RGB_L1" ? "RGB_L1" : "RGB_LN",
        );
        return {
          ...asset,
          balance: {
            ...asset.balance,
            settled: b.settled ?? b.total ?? 0,
            future: b.future ?? b.pending ?? 0,
            spendable: b.spendable ?? b.available ?? 0,
            offchain_outbound: b.offchain_outbound ?? b.locked ?? 0,
            offchain_inbound: b.offchain_inbound ?? 0,
          },
        };
      } catch (err) {
        log.warn(`Failed to load balance for asset ${asset.asset_id}:`, err);
        return zeroRgbBalance(asset);
      }
    };

    inFlightConnectedKey = connectedKey;
    inFlightLoad = (async () => {
      try {
        // Load each connected layer independently and render it as soon as it
        // resolves, rather than blocking on the slowest protocol. Seed from the
        // current inventory (keeping only still-connected layers) so existing
        // balances stay on screen and each layer replaces just its own slice.
        const acc = new Map<string, UnifiedAssetView>();
        for (const v of get().assetInventory) {
          if (connected.includes(v.protocol) && current(v)) acc.set(v.key, v);
        }
        const publish = () => {
          const inventory = Array.from(acc.values()).filter(current);
          set({
            assets: inventory.filter(isRgbAssetView).map(mapAssetViewToWalletAsset),
            assetInventory: inventory,
          });
        };

        await Promise.all(
          connected.map(async (protocol) => {
            try {
              const list = await backgroundApi.listAssets(protocol);
              let views: UnifiedAssetView[] = list.map((asset) => {
                const account = accounts[getAccountIdForProtocol(asset.protocol)];
                return {
                  ...mapUnifiedToAssetView(asset, account.network),
                  accountNetworkChangedAt: account.networkChangedAt,
                };
              });
              if (protocol === "RGB_LN" || protocol === "RGB_L1") {
                views = await Promise.all(views.map(enrichRgbView));
              }
              // Replace this layer's slice, then publish so it shows immediately.
              for (const [key, v] of Array.from(acc)) {
                if (v.protocol === protocol) acc.delete(key);
              }
              for (const v of views) acc.set(v.key, v);
              publish();
            } catch (err) {
              log.warn(`Failed to load ${protocol} assets:`, err);
            }
            // Marked on failure too, so an unreachable indexer can't pin the
            // account pill's loading pulse forever.
            set((state) => ({
              assetInventoryLoadedProtocols: state.assetInventoryLoadedProtocols.includes(protocol)
                ? state.assetInventoryLoadedProtocols
                : [...state.assetInventoryLoadedProtocols, protocol],
            }));
          }),
        );

        const assetInventory = Array.from(acc.values()).filter(current);
        const rgbAssets = assetInventory.filter(isRgbAssetView).map(mapAssetViewToWalletAsset);

        // Track whether this load looks like a warming-up Spark response.
        // The SDK's first `getBalance()` call after connect can return
        // empty before the wallet has synced; without this counter the
        // assets-slice 30 s TTL would pin that empty result and strand
        // the swap UI on "0 sats" until the user manually refreshes.
        if (sparkConnected) {
          const sparkAssets = assetInventory.filter((asset) => asset.accountId === "SPARK");
          const sparkLooksEmpty =
            sparkAssets.length === 0 ||
            sparkAssets.every(
              (asset) => !(asset.balance.settled ?? 0) && !(asset.balance.spendable ?? 0),
            );
          consecutiveEmptySparkLoads = sparkLooksEmpty ? consecutiveEmptySparkLoads + 1 : 0;
        } else {
          consecutiveEmptySparkLoads = 0;
        }

        if (arkadeConnected) {
          const arkadeAssets = assetInventory.filter((asset) => asset.accountId === "ARKADE");
          const arkadeLooksEmpty =
            arkadeAssets.length === 0 ||
            arkadeAssets.every(
              (asset) => !(asset.balance.settled ?? 0) && !(asset.balance.spendable ?? 0),
            );
          consecutiveEmptyArkadeLoads = arkadeLooksEmpty ? consecutiveEmptyArkadeLoads + 1 : 0;
        } else {
          consecutiveEmptyArkadeLoads = 0;
        }

        if (liquidConnected) {
          const liquidAssets = assetInventory.filter((asset) => asset.accountId === "LIQUID");
          const liquidLooksEmpty =
            liquidAssets.length === 0 ||
            liquidAssets.every(
              (asset) =>
                !(asset.balance.total ?? 0) &&
                !(asset.balance.available ?? 0) &&
                !(asset.balance.settled ?? 0) &&
                !(asset.balance.spendable ?? 0),
            );
          consecutiveEmptyLiquidLoads = liquidLooksEmpty ? consecutiveEmptyLiquidLoads + 1 : 0;
        } else {
          consecutiveEmptyLiquidLoads = 0;
        }
        lastLoadedAt = Date.now();
        lastLoadedConnectedKey = connectedKey;

        set({
          assets: rgbAssets,
          assetInventory,
          assetInventoryLoading: false,
          assetInventoryError: null,
        });
      } catch (error) {
        log.error("Failed to load assets:", error);
        set({
          assets: [],
          assetInventory: [],
          assetInventoryLoading: false,
          assetInventoryError: error instanceof Error ? error.message : "Failed to load assets",
        });
      } finally {
        inFlightLoad = null;
      }
    })();

    return inFlightLoad;
  },
});

/** Reset the load latch — invoked from cache-invalidation paths. */
export function resetAssetsCacheLatch(): void {
  inFlightLoad = null;
  lastLoadedAt = 0;
  consecutiveEmptySparkLoads = 0;
  consecutiveEmptyArkadeLoads = 0;
  consecutiveEmptyLiquidLoads = 0;
}
