/**
 * What the Send route picker says about Arkade → Lightning (Intents): either
 * why it cannot pay this request, or its fee and minimum when it can. The
 * picker never auto-prefers it; this only makes the option and its terms visible.
 */

import { formatSats } from "./format-sats";
import { corridorRangeMessage, indicativeCorridorQuote } from "./indicative-quote";

export type ArkadeIntentsSendTerms =
  | { status: "off" }
  | { status: "paused" }
  | { status: "no_send" }
  /** No card to read (solver over Nostr): the binding quote alone prices it. */
  | { status: "unpriced" }
  | { status: "live"; feeBps: number; minSats: number; maxSats: number };

export type ArkadeLightningRouteNote =
  { kind: "blocked"; reason: string } | { kind: "terms"; feeHint: string };

type Translate = (key: string, options?: Record<string, unknown>) => string;

export function formatFeePercent(feeBps: number): string {
  return (feeBps / 100).toFixed(feeBps % 100 === 0 ? 0 : 2);
}

export function arkadeLightningRouteNote(
  args: {
    terms: ArkadeIntentsSendTerms | undefined;
    /** What the Lightning side receives, when known. */
    amountSats?: number;
    amountlessInvoice?: boolean;
  },
  t: Translate,
): ArkadeLightningRouteNote | null {
  const { terms, amountSats, amountlessInvoice } = args;
  if (amountlessInvoice) {
    return { kind: "blocked", reason: t("walletUx.arkadeLightningNeedsAmount") };
  }
  if (!terms || terms.status === "unpriced") return null;
  if (terms.status === "off") return { kind: "blocked", reason: t("arkadeLive.routeIntentsOff") };
  if (terms.status === "paused") return { kind: "blocked", reason: t("arkadeLive.solverPaused") };
  if (terms.status === "no_send") {
    return { kind: "blocked", reason: t("arkadeLive.directionUnavailable") };
  }
  if (amountSats && amountSats > 0) {
    const range = corridorRangeMessage(
      indicativeCorridorQuote("ark_to_ln", amountSats, {
        feeBps: terms.feeBps,
        send: { minSats: terms.minSats, maxSats: terms.maxSats },
      }),
      t,
    );
    if (range) return { kind: "blocked", reason: range };
  }
  return {
    kind: "terms",
    feeHint: t("arkadeLive.routeFeeHint", {
      fee: formatFeePercent(terms.feeBps),
      min: formatSats(terms.minSats),
    }),
  };
}
