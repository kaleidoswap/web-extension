import { useEffect, useState } from "react";
import { getArkadeIntentsCard, getArkadeIntentsState } from "@/lib/runtime/background-api-protocol";

export type ArkadeIntentsReceiveAvailability = "available" | "unavailable";

/**
 * Whether Lightning → Arkade over Intents can be offered right now: the
 * feature is on and the pinned solver is live (or reached over Nostr, where
 * there is no card and the invoice request itself is the probe). Undefined
 * until both reads answer.
 */
export function useArkadeIntentsReceiveAvailability(
  enabled = true,
): ArkadeIntentsReceiveAvailability | undefined {
  const [value, setValue] = useState<ArkadeIntentsReceiveAvailability>();
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void (async () => {
      try {
        const state = await getArkadeIntentsState();
        if (!state.config.enabled || state.effectiveProvider === "none") {
          if (!cancelled) setValue("unavailable");
          return;
        }
        const card = await getArkadeIntentsCard();
        const ok =
          (card.status === "live" && card.receive !== undefined) || card.status === "unknown";
        if (!cancelled) setValue(ok ? "available" : "unavailable");
      } catch {
        if (!cancelled) setValue(undefined);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled]);
  return value;
}
