import { useEffect, useMemo, useState } from "react";
import { trustedAssetLogo } from "@/lib/assets/known-assets";

import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { useRgbChannels } from "@/hooks/use-rgb-channels";
import type { WithdrawAssetOption } from "@/lib/transfers/withdraw-execution";
import type { WalletAccountId } from "@/lib/wallet/accounts";
import type { ProtocolType } from "@/protocols/types/base";
import { BTC_ASSET_ID } from "@/types/wallet";
import type { UnifiedAssetView } from "@/types/wallet";

interface UseWithdrawAssetDataArgs {
  assetInventory: UnifiedAssetView[];
  selectedAssetId: string;
  isRgbConnected: boolean;
}

interface UseWithdrawAssetDataResult {
  allAssets: WithdrawAssetOption[];
  selectedAsset: WithdrawAssetOption | undefined;
  selectedAssetAccount: WalletAccountId | null;
  selectedAssetProtocol: ProtocolType | undefined;
  feeRates: { slow: number; normal: number; fast: number };
  maxLightningCapacity: number;
  maxAssetCapacities: Record<string, number>;
}

export function useWithdrawAssetData(args: UseWithdrawAssetDataArgs): UseWithdrawAssetDataResult {
  const { assetInventory, selectedAssetId, isRgbConnected } = args;
  const [feeRates, setFeeRates] = useState({ slow: 1, normal: 3, fast: 6 });
  const { channels } = useRgbChannels({
    enabled: isRgbConnected,
    intervalMs: 5000,
  });

  const allAssets = useMemo<WithdrawAssetOption[]>(
    () => [
      {
        asset_id: BTC_ASSET_ID,
        ticker: "BTC",
        name: "Bitcoin",
        precision: 0,
      },
      ...assetInventory
        .filter((asset) => !asset.isNativeBtc)
        // RGB assets need an active RGB backing to be sendable — either
        // node-backed RGB_LN or node-less RGB_L1 (on-chain). `isRgbConnected`
        // here means "any RGB backing connected"; hide RGB assets only when
        // none is, so the user can't pick an unsendable asset.
        .filter((asset) => isRgbConnected || asset.accountId !== "RGB")
        .map((asset) => ({
          asset_id: asset.asset_id,
          ticker: asset.ticker,
          name: asset.name,
          precision: asset.precision ?? 0,
          accountId: asset.accountId,
          protocol: asset.protocol,
          balance: asset.balance,
          layer: asset.layer,
          icon: trustedAssetLogo(asset.accountId, asset.accountNetwork, asset.asset_id),
          ...(asset.collectible && { collectibleSchema: asset.collectible.schema }),
        })),
    ],
    [assetInventory, isRgbConnected],
  );

  const selectedAsset = allAssets.find((asset) => asset.asset_id === selectedAssetId);
  const selectedAssetAccount = selectedAsset?.accountId ?? null;
  const selectedAssetProtocol = selectedAsset?.protocol;

  useEffect(() => {
    const fetchFees = async () => {
      try {
        const estimates = await backgroundApi.estimateFee();
        if (estimates && estimates.slow && estimates.normal && estimates.fast) {
          setFeeRates(estimates);
        }
      } catch {
        // keep defaults
      }
    };

    void fetchFees();
  }, []);

  const readyChannels = useMemo(
    () => channels.filter((channel) => channel.ready !== false && channel.is_usable !== false),
    [channels],
  );

  const maxLightningCapacity = useMemo(() => {
    if (readyChannels.length === 0) return 0;
    return Math.max(...readyChannels.map((channel) => channel.next_outbound_htlc_limit_msat ?? 0));
  }, [readyChannels]);

  const maxAssetCapacities = useMemo(() => {
    const capacities: Record<string, number> = {};
    readyChannels.forEach((channel) => {
      if (
        channel.asset_id &&
        (channel.asset_local_amount ?? 0) > 0 &&
        (!capacities[channel.asset_id] ||
          (channel.asset_local_amount ?? 0) > capacities[channel.asset_id])
      ) {
        capacities[channel.asset_id] = channel.asset_local_amount ?? 0;
      }
    });
    return capacities;
  }, [readyChannels]);

  return {
    allAssets,
    selectedAsset,
    selectedAssetAccount,
    selectedAssetProtocol,
    feeRates,
    maxLightningCapacity,
    maxAssetCapacities,
  };
}
