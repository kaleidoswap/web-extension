import { type LiquidSyncWarning } from "@/lib/liquid-sync-warning";

export interface LiquidConnectionNotice {
  title: string;
  message: string;
}

export function getLiquidConnectionNotice(
  configured: boolean,
  connected: boolean,
  connecting: boolean,
  fallbackWarning: LiquidSyncWarning | null,
): LiquidConnectionNotice | null {
  if (!configured) return null;
  if (connecting) return null;
  if (!connected) {
    return {
      title: "Liquid connection unavailable",
      message: "Liquid is configured but not connected. Open settings to reconnect.",
    };
  }
  if (fallbackWarning) {
    return {
      title: "Liquid connection degraded",
      message: fallbackWarning.message,
    };
  }
  return null;
}
