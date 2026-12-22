/**
 * Indicative Arkade↔Lightning quote from the solver card, before there is an
 * invoice to price. Both corridor directions quote `amount_side: "to"`: the
 * entered amount is what lands (on Lightning for a send, on Arkade for a
 * receive) and the solver's fee is added on top of what the user locks/pays.
 * The binding quote still comes from the RFQ at pay/receive time.
 */

import type { IntentsDirection } from "@/components/intents/IntentsQuoteCard";
import { formatSats } from "./format-sats";

export interface CorridorLimits {
  feeBps: number;
  send?: { minSats: number; maxSats: number };
  receive?: { minSats: number; maxSats: number };
}

export type IndicativeQuote =
  | {
      ok: true;
      amountSats: number;
      feeSats: number;
      netSats: number;
      minSats: number;
      maxSats: number;
    }
  | {
      ok: false;
      reason: "no_amount" | "direction_unavailable" | "below_min" | "above_max";
      minSats?: number;
      maxSats?: number;
    };

export function indicativeCorridorQuote(
  direction: IntentsDirection,
  amountSats: number,
  limits: CorridorLimits,
): IndicativeQuote {
  const bounds = direction === "ark_to_ln" ? limits.send : limits.receive;
  if (!bounds) return { ok: false, reason: "direction_unavailable" };
  if (!Number.isFinite(amountSats) || amountSats <= 0) {
    return { ok: false, reason: "no_amount", minSats: bounds.minSats, maxSats: bounds.maxSats };
  }
  const amount = Math.trunc(amountSats);
  if (amount < bounds.minSats) {
    return { ok: false, reason: "below_min", minSats: bounds.minSats, maxSats: bounds.maxSats };
  }
  if (amount > bounds.maxSats) {
    return { ok: false, reason: "above_max", minSats: bounds.minSats, maxSats: bounds.maxSats };
  }
  const feeSats = Math.ceil((amount * Math.max(0, limits.feeBps)) / 10_000);
  return {
    ok: true,
    amountSats: amount + feeSats,
    feeSats,
    netSats: amount,
    minSats: bounds.minSats,
    maxSats: bounds.maxSats,
  };
}

/** "Below the 10,000-sat minimum" / "Above the …-sat maximum", or null when the amount is not the problem. */
export function corridorRangeMessage(
  quote: IndicativeQuote,
  t: (key: string, options?: Record<string, unknown>) => string,
): string | null {
  if (quote.ok) return null;
  if (quote.reason === "below_min") {
    return t("arkadeLive.belowMinimum", { min: formatSats(quote.minSats ?? 0) });
  }
  if (quote.reason === "above_max") {
    return t("arkadeLive.aboveMaximum", { max: formatSats(quote.maxSats ?? 0) });
  }
  return null;
}
