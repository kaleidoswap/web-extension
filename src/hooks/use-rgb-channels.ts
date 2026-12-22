import { useCallback, useEffect, useState } from "react";

import { log } from "@/lib/log";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { usePolling } from "@/hooks/use-polling";

export interface RgbChannel {
  channel_id: string;
  ready?: boolean;
  is_usable?: boolean;
  asset_id?: string;
  asset_local_amount?: number;
  asset_remote_amount?: number;
  next_outbound_htlc_limit_msat?: number;
  local_balance_msat?: number;
  outbound_balance_msat?: number;
  inbound_balance_msat?: number;
  next_outbound_htlc_minimum_msat?: number;
  max_htlc_msat?: number;
  max_htlc?: number;
}

interface UseRgbChannelsArgs {
  enabled: boolean;
  intervalMs: number;
}

interface UseRgbChannelsResult {
  channels: RgbChannel[];
  isLoading: boolean;
  refetch: () => Promise<void>;
}

export function useRgbChannels(args: UseRgbChannelsArgs): UseRgbChannelsResult {
  const { enabled, intervalMs } = args;
  const [channels, setChannels] = useState<RgbChannel[]>([]);
  const [isLoading, setIsLoading] = useState(false);

  const refetch = useCallback(async () => {
    if (!enabled) return;

    setIsLoading(true);
    try {
      const response = await backgroundApi.listChannels("RGB_LN");
      setChannels((response ?? []) as RgbChannel[]);
    } catch (error) {
      log.error("Failed to fetch RGB channels:", error);
    } finally {
      setIsLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled) {
      setChannels([]);
      setIsLoading(false);
      return;
    }

    void refetch();
  }, [enabled, refetch]);

  usePolling(refetch, intervalMs, enabled);

  return {
    channels,
    isLoading,
    refetch,
  };
}
