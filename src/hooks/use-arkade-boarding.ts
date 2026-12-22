/**
 * useArkadeBoardingStatus
 *
 * Polls for pending boarding UTXOs (on-chain UTXOs awaiting onboarding into
 * Arkade VTXOs). When confirmed ones exist, exposes a `onboard()` action
 * that calls Ramps.onboard() via the background service.
 *
 * Also detects expired boarding UTXOs that can no longer be onboarded
 * cooperatively and must be swept via unilateral exit.
 *
 * Also listens to the `ARKADE_BALANCE_CHANGED` push message broadcast by
 * the background SW whenever wallet.notifyIncomingFunds() fires, and triggers
 * a full balance + boarding refetch automatically.
 */

import { useState, useEffect, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { log } from "@/lib/log";
import { useWalletStore } from "@/store/wallet-store";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { useToast } from "kaleido-ui";

export interface BoardingUtxo {
  txid: string;
  vout: number;
  value: number;
  confirmed: boolean;
}

export interface ExpiredBoardingUtxo {
  txid: string;
  vout: number;
  value: number;
}

export interface UseArkadeBoardingResult {
  /** Confirmed boarding UTXOs ready to be onboarded */
  confirmedUtxos: BoardingUtxo[];
  /** Pending (unconfirmed) boarding UTXOs */
  pendingUtxos: BoardingUtxo[];
  /** Expired boarding UTXOs that need sweeping */
  expiredUtxos: ExpiredBoardingUtxo[];
  /** Total sats in confirmed boarding UTXOs */
  confirmedSats: number;
  /** True while fetching */
  isLoading: boolean;
  /** Call to trigger Ramps.onboard() for confirmed UTXOs */
  onboard: () => Promise<void>;
  /** True while onboarding is in progress */
  isOnboarding: boolean;
  /** Call to sweep expired boarding UTXOs via unilateral exit */
  sweepExpired: () => Promise<void>;
  /** True while sweeping is in progress */
  isSweeping: boolean;
  /** Manually re-fetch boarding UTXOs and balance */
  refetch: () => Promise<void>;
}

const POLL_INTERVAL = 30_000;

export function useArkadeBoardingStatus(): UseArkadeBoardingResult {
  const isArkadeConnected = useWalletStore((s) => s.accounts.ARKADE.connected);
  const { toast } = useToast();
  const { t } = useTranslation();

  const [confirmedUtxos, setConfirmedUtxos] = useState<BoardingUtxo[]>([]);
  const [pendingUtxos, setPendingUtxos] = useState<BoardingUtxo[]>([]);
  const [expiredUtxos, setExpiredUtxos] = useState<ExpiredBoardingUtxo[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isOnboarding, setIsOnboarding] = useState(false);
  const [isSweeping, setIsSweeping] = useState(false);

  // Track mounted state to avoid setState after unmount
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchBoardingUtxos = useCallback(async () => {
    if (!isArkadeConnected) return;
    setIsLoading(true);
    try {
      // Fetch both active and expired boarding UTXOs in parallel
      const [raw, expired] = await Promise.all([
        backgroundApi.getArkBoardingUtxos(),
        backgroundApi.getArkExpiredBoardingUtxos().catch(() => []),
      ]);
      if (!mountedRef.current) return;
      const utxos = (raw as unknown as BoardingUtxo[]) ?? [];
      setConfirmedUtxos(utxos.filter((u) => u.confirmed));
      setPendingUtxos(utxos.filter((u) => !u.confirmed));
      setExpiredUtxos(expired ?? []);
    } catch (err) {
      log.warn("[useArkadeBoardingStatus] Could not fetch boarding UTXOs:", err);
    } finally {
      if (mountedRef.current) setIsLoading(false);
    }
  }, [isArkadeConnected]);

  // Poll on mount and at interval
  useEffect(() => {
    if (!isArkadeConnected) return;
    fetchBoardingUtxos();
    const timer = setInterval(fetchBoardingUtxos, POLL_INTERVAL);
    return () => clearInterval(timer);
  }, [isArkadeConnected, fetchBoardingUtxos]);

  // Listen for real-time ARKADE_BALANCE_CHANGED push from background SW
  useEffect(() => {
    if (!isArkadeConnected) return;

    const listener = (message: { action?: string }) => {
      if (message?.action === "ARKADE_BALANCE_CHANGED") {
        log.info("[useArkadeBoardingStatus] Balance changed — refetching boarding UTXOs");
        fetchBoardingUtxos();
      }
    };

    chrome.runtime.onMessage.addListener(listener);
    return () => {
      try {
        chrome.runtime.onMessage.removeListener(listener);
      } catch {
        /* ignore */
      }
    };
  }, [isArkadeConnected, fetchBoardingUtxos]);

  const onboard = useCallback(async () => {
    if (isOnboarding || confirmedUtxos.length === 0) return;
    setIsOnboarding(true);
    try {
      const { txid } = await backgroundApi.arkOnboard();
      const txidShort = `${txid.slice(0, 8)}…${txid.slice(-6)}`;
      toast({
        title: "Onboarding started",
        description: t("toasts.commitmentTx", { txid: txidShort }),
      });
      // Refetch after a short delay to let state propagate
      setTimeout(() => fetchBoardingUtxos(), 3000);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      toast({ title: "Onboard failed", description: msg, variant: "destructive" });
    } finally {
      if (mountedRef.current) setIsOnboarding(false);
    }
  }, [isOnboarding, confirmedUtxos.length, toast, t, fetchBoardingUtxos]);

  const sweepExpired = useCallback(async () => {
    if (isSweeping || expiredUtxos.length === 0) return;
    setIsSweeping(true);
    try {
      const { txid } = await backgroundApi.arkSweepExpiredBoarding();
      const txidShort = `${txid.slice(0, 8)}…${txid.slice(-6)}`;
      toast({
        title: "Expired UTXOs swept",
        description: t("toasts.sweepTx", { txid: txidShort }),
      });
      setTimeout(() => fetchBoardingUtxos(), 3000);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      toast({ title: "Sweep failed", description: msg, variant: "destructive" });
    } finally {
      if (mountedRef.current) setIsSweeping(false);
    }
  }, [isSweeping, expiredUtxos.length, toast, t, fetchBoardingUtxos]);

  const confirmedSats = confirmedUtxos.reduce((s, u) => s + u.value, 0);

  return {
    confirmedUtxos,
    pendingUtxos,
    expiredUtxos,
    confirmedSats,
    isLoading,
    onboard,
    isOnboarding,
    sweepExpired,
    isSweeping,
    refetch: fetchBoardingUtxos,
  };
}
