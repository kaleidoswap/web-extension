import { useEffect, useMemo, useState } from "react";

import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type { MakerV2Pairs } from "@/lib/runtime/background-api-protocol";
import { log } from "@/lib/log";
import { readBtcLightningTerms } from "@/components/swap/btc-lightning-model";
import { submarineLockupFor } from "@/components/swap/maker-routes";

const sendLog = log.scope("MakerSubmarineSend");

/**
 * Seconds an invoice must still be valid for, beyond now, to be paid through
 * a submarine swap: the maker pays only once the lockup confirms, and a
 * Bitcoin block can take a while.
 */
export const MIN_INVOICE_VALIDITY_SECONDS = 30 * 60;

export type MakerSubmarineIssue =
  "unavailable" | "no_amount" | "below_minimum" | "above_maximum" | "expires_too_soon";

export interface MakerSubmarineEstimate {
  readonly invoiceSat: number;
  /** What the maker is expected to ask this wallet to lock: the most it will lock. */
  readonly lockupSat: number;
  readonly feeSat: number;
  /** The partner's part of `feeSat`, when the maker declares one. */
  readonly partnerFeeSat?: number;
}

/**
 * Whether the Bitcoin account can pay this Lightning invoice through a maker
 * submarine swap, and roughly what it costs.
 *
 * Priced from the maker's published terms rather than by creating the swap:
 * a swap exists on the maker from the moment it is created, so it is created
 * only on the review's confirm, where the maker's real ask is checked against
 * the lockup shown here.
 */
export function useMakerSubmarineSend(args: {
  enabled: boolean;
  invoiceAmountSat: number | null;
  invoiceExpiresAt: number | null;
}): {
  /** The maker venue is configured and offers on-chain BTC → Lightning. */
  available: boolean;
  estimate: MakerSubmarineEstimate | null;
  issue: MakerSubmarineIssue | null;
  limits: { minSat: number; maxSat: number } | null;
} {
  const { enabled, invoiceAmountSat, invoiceExpiresAt } = args;
  const [pairs, setPairs] = useState<MakerV2Pairs | null>(null);
  const [configured, setConfigured] = useState(false);
  // The clock the expiry check reads, ticking while an invoice is on screen.
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    if (!enabled || !invoiceExpiresAt) return;
    const timer = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 30_000);
    return () => clearInterval(timer);
  }, [enabled, invoiceExpiresAt]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void (async () => {
      try {
        const state = await backgroundApi.getMakerV2State();
        if (cancelled) return;
        setConfigured(state.configured);
        if (!state.configured) return;
        const next = await backgroundApi.listMakerV2Pairs();
        if (!cancelled) setPairs(next);
      } catch (err) {
        sendLog.warn("maker terms unavailable", err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return useMemo(() => {
    const terms = configured ? readBtcLightningTerms(pairs, "toLightning") : null;
    if (!terms) return { available: false, estimate: null, issue: "unavailable", limits: null };
    const limits = { minSat: terms.minSat, maxSat: terms.maxSat };
    if (!invoiceAmountSat || invoiceAmountSat <= 0) {
      return { available: true, estimate: null, issue: "no_amount", limits };
    }
    const lockupSat = submarineLockupFor(invoiceAmountSat, terms);
    const estimate = {
      invoiceSat: invoiceAmountSat,
      lockupSat,
      feeSat: lockupSat - invoiceAmountSat,
      ...(terms.partnerPercent
        ? { partnerFeeSat: Math.round((invoiceAmountSat * terms.partnerPercent) / 100) }
        : {}),
    };
    const issue: MakerSubmarineIssue | null =
      invoiceAmountSat < terms.minSat
        ? "below_minimum"
        : invoiceAmountSat > terms.maxSat
          ? "above_maximum"
          : invoiceExpiresAt && invoiceExpiresAt - nowSec < MIN_INVOICE_VALIDITY_SECONDS
            ? "expires_too_soon"
            : null;
    return { available: true, estimate, issue, limits };
  }, [configured, invoiceAmountSat, invoiceExpiresAt, nowSec, pairs]);
}
