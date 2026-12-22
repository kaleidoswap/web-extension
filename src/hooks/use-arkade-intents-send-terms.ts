import { useEffect, useState } from "react";

import { getArkadeIntentsCard, getArkadeIntentsState } from "@/lib/runtime/background-api-protocol";
import type { ArkadeIntentsSendTerms } from "@/lib/intents/arkade-send-route";

/**
 * Whether, and on what terms, Arkade can pay Lightning over Intents: the
 * feature flag, then the solver card's send limits and fee. Undefined while
 * reading or when the read failed (the route then shows without terms).
 */
export function useArkadeIntentsSendTerms(enabled: boolean): ArkadeIntentsSendTerms | undefined {
  const [terms, setTerms] = useState<ArkadeIntentsSendTerms>();
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void (async () => {
      try {
        const state = await getArkadeIntentsState();
        if (!state.config.enabled || state.effectiveProvider === "none") {
          if (!cancelled) setTerms({ status: "off" });
          return;
        }
        const card = await getArkadeIntentsCard();
        if (cancelled) return;
        if (card.status === "live") {
          setTerms(
            card.send
              ? { status: "live", feeBps: card.feeBps, ...card.send }
              : { status: "no_send" },
          );
        } else if (card.status === "paused" || card.status === "unreachable") {
          setTerms({ status: "paused" });
        } else if (card.status === "none") {
          setTerms({ status: "off" });
        } else {
          setTerms({ status: "unpriced" });
        }
      } catch {
        if (!cancelled) setTerms(undefined);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled]);
  return terms;
}
