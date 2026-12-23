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
  // Loading means "no answer yet", not "a poll is in flight": before the first
  // answer an empty list is unknown, and after it a refresh must not make
  // callers flip between their loading and empty states.
  const [hasLoaded, setHasLoaded] = useState(false);

  const refetch = useCallback(async () => {
    if (!enabled) return;

    try {
      const response = await backgroundApi.listChannels("RGB_LN");
      setChannels((response ?? []) as RgbChannel[]);
    } catch (error) {
      log.error("Failed to fetch RGB channels:", error);
    } finally {
      setHasLoaded(true);
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled) {
      setChannels([]);
      setHasLoaded(false);
      return;
    }

    void refetch();
  }, [enabled, refetch]);

  usePolling(refetch, intervalMs, enabled);

  return {
    channels,
    isLoading: enabled && !hasLoaded,
    refetch,
  };
}
