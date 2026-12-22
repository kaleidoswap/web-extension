import { useEffect, useRef, useState } from "react";

import type { ArkadeIntentsSendQuote } from "@/lib/runtime/background-api-protocol";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { log } from "@/lib/log";
import {
  lnurlPayLimitsSat,
  requestLnurlPayInvoice,
  type ResolvedLnurlPay,
} from "@/lib/transfers/lnurl";

/**
 * Why there is no quote, coarse enough for the review to say something true.
 * The raw error still goes to the log; these are what the user can act on.
 */
export type ArkadeIntentsQuoteIssue =
  "amount_out_of_range" | "no_amount" | "invoice_expired" | "solver_paused" | "unavailable";

/**
 * A halted or suspended maker refuses every RFQ with `pricing_unavailable`
 * (and withdraws its card). That is "paused, try later", not a broken
 * wallet, and the user should be told exactly that.
 */
export function isSolverPausedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /pricing_unavailable|halted|corridor_unavailable|venue_suspended/i.test(message);
}

/** Exported for tests. Messages cross the background boundary as strings. */
export function classifyArkadeIntentsQuoteError(error: unknown): ArkadeIntentsQuoteIssue {
  const message = error instanceof Error ? error.message : String(error);
  if (isSolverPausedError(message)) return "solver_paused";
  if (/amount_out_of_range|exposure_cap/.test(message)) return "amount_out_of_range";
  if (/has no amount/.test(message)) return "no_amount";
  if (/invoice_expired|has expired/.test(message)) return "invoice_expired";
  return "unavailable";
}

/**
 * The Intents quote for an Arkade → Lightning payment, fetched for the review
 * step.
 *
 * It is fetched here rather than at execute time because funding a lockup is
 * irreversible: the spread has to be on screen before the user commits. The
 * quote's id is what execution then funds, so the popup never names an address
 * — the background funds the lockup it derived itself.
 *
 * Intents is the only Arkade → Lightning route, so a missing quote blocks the
 * review. `issue` says why, instead of every cause reading as "no solver".
 */
export function useArkadeIntentsRoute(args: {
  enabled: boolean;
  invoice: string | null | undefined;
}): {
  quote: ArkadeIntentsSendQuote | null;
  loading: boolean;
  issue: ArkadeIntentsQuoteIssue | null;
} {
  const { enabled, invoice } = args;
  const [quote, setQuote] = useState<ArkadeIntentsSendQuote | null>(null);
  const [loading, setLoading] = useState(false);
  const [issue, setIssue] = useState<ArkadeIntentsQuoteIssue | null>(null);
  // Guards against a stale answer overwriting a newer one when the user edits
  // the invoice while a quote is in flight.
  const latest = useRef(0);

  useEffect(() => {
    const trimmed = invoice?.trim();
    const ticket = ++latest.current;
    setQuote(null);
    setIssue(null);
    if (!enabled || !trimmed) {
      setLoading(false);
      return;
    }
    setLoading(true);
    backgroundApi
      .quoteArkadeIntentsSend(trimmed)
      .then((next) => {
        if (ticket !== latest.current) return;
        setQuote(next);
      })
      .catch((error) => {
        if (ticket !== latest.current) return;
        log.warn("[ArkadeIntents] No corridor quote for this invoice:", error);
        setIssue(classifyArkadeIntentsQuoteError(error));
      })
      .finally(() => {
        if (ticket === latest.current) setLoading(false);
      });
  }, [enabled, invoice]);

  return { quote, loading, issue };
}

/**
 * The BOLT11 invoice a Lightning address issues for `amountSats`, fetched
 * before the review so Arkade can quote it. The Intents quote is bound to one
 * invoice, so execution must pay this one rather than ask for a fresh one.
 *
 * Debounced: every request makes the recipient issue an invoice.
 */
export function useArkadeLnurlInvoice(args: {
  enabled: boolean;
  lnurlPayData: ResolvedLnurlPay | null;
  amountSats: number;
}): { invoice: string | null; loading: boolean; failed: boolean; outOfRange: boolean } {
  const { enabled, lnurlPayData, amountSats } = args;
  const [invoice, setInvoice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [outOfRange, setOutOfRange] = useState(false);
  const latest = useRef(0);

  useEffect(() => {
    const ticket = ++latest.current;
    setInvoice(null);
    setFailed(false);
    setOutOfRange(false);
    const sats = Math.round(amountSats);
    if (!enabled || !lnurlPayData || !(sats > 0)) {
      setLoading(false);
      return;
    }
    const { minSat, maxSat } = lnurlPayLimitsSat(lnurlPayData.params);
    if (sats < minSat || sats > maxSat) {
      setOutOfRange(true);
      setLoading(false);
      return;
    }
    setLoading(true);
    const timer = window.setTimeout(() => {
      requestLnurlPayInvoice(lnurlPayData, sats)
        .then((result) => {
          if (ticket === latest.current) setInvoice(result.paymentRequest);
        })
        .catch((error) => {
          if (ticket !== latest.current) return;
          log.warn("[ArkadeIntents] Lightning address issued no invoice:", error);
          setFailed(true);
        })
        .finally(() => {
          if (ticket === latest.current) setLoading(false);
        });
    }, LNURL_INVOICE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [enabled, lnurlPayData, amountSats]);

  return { invoice, loading, failed, outOfRange };
}

const LNURL_INVOICE_DEBOUNCE_MS = 600;
