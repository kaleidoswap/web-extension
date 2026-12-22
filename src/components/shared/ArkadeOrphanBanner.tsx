/**
 * ArkadeOrphanBanner
 *
 * Shows a banner when recoverable (orphan) VTXOs are detected —
 * swept or expired VTXOs that can be reclaimed to the wallet.
 *
 * Data comes from chrome.storage.local (written by the VTXO lifecycle alarm)
 * and can be refreshed via the background API.
 */

import { useState, useEffect, useCallback, useRef } from "react";
import { Spinner } from "@/components/shared/spinner";
import { useTranslation } from "react-i18next";
import { cn, Icon, useToast } from "kaleido-ui";
import { log } from "@/lib/log";
import { getArkRecoverableBalance, arkRecoverVtxos } from "@/lib/runtime/background-api-protocol";

export function ArkadeOrphanBanner({ className }: { className?: string }) {
  const { t } = useTranslation();
  const [recoverable, setRecoverable] = useState(0n);
  const [vtxoCount, setVtxoCount] = useState(0);
  const [isRecovering, setIsRecovering] = useState(false);
  const isRecoveringRef = useRef(false);
  const { toast } = useToast();

  const fetchRecoverable = useCallback(async () => {
    try {
      const balance = await getArkRecoverableBalance();
      setRecoverable(BigInt(balance.recoverable));
      setVtxoCount(balance.vtxoCount);
    } catch {
      // Wallet may not be connected
    }
  }, []);

  useEffect(() => {
    fetchRecoverable();

    // Also listen for balance changes
    const listener = (message: { action?: string }) => {
      if (message?.action === "ARKADE_BALANCE_CHANGED") {
        fetchRecoverable();
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, [fetchRecoverable]);

  if (recoverable <= 0n || vtxoCount === 0) return null;

  const handleRecover = async () => {
    if (isRecoveringRef.current) return;
    isRecoveringRef.current = true;
    setIsRecovering(true);
    try {
      const result = await arkRecoverVtxos();
      log.info("[ArkadeOrphanBanner] Recovery txid:", result.txid);
      toast({
        title: "Recovery submitted",
        description: t("toasts.recoveryTxid", { txid: result.txid }),
      });
      setTimeout(fetchRecoverable, 3000);
    } catch (err) {
      log.error("[ArkadeOrphanBanner] Recovery failed:", err);
      toast({
        title: "Recovery failed",
        description: err instanceof Error ? err.message : "Unknown error",
        variant: "destructive",
      });
    } finally {
      isRecoveringRef.current = false;
      setIsRecovering(false);
    }
  };

  return (
    <div className={cn("space-y-2", className)}>
      <div className="rounded-2xl bg-warning/8 p-4">
        <div className="flex items-start gap-3">
          <div className="size-9 rounded-xl bg-warning/15 flex items-center justify-center flex-shrink-0">
            <Icon name="restore" className="text-icon-lg text-warning" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-icon-xs font-bold text-warning mb-0.5">
              {recoverable.toLocaleString()} sats recoverable
            </p>
            <p className="text-icon-xxs text-warning/70 leading-snug">
              {vtxoCount} orphan {vtxoCount === 1 ? "VTXO has" : "VTXOs have"} expired or been
              swept. Recover them back to your wallet.
            </p>
          </div>
        </div>

        <button
          onClick={handleRecover}
          disabled={isRecovering}
          className={cn(
            "mt-3 w-full py-2.5 rounded-xl text-icon-xs font-bold transition-all flex items-center justify-center gap-2 border",
            isRecovering
              ? "bg-warning/10 text-warning/50 border-warning/15 cursor-not-allowed"
              : "bg-warning/20 hover:bg-warning/30 text-warning border-warning/30 active:scale-[0.98]",
          )}
        >
          {isRecovering ? (
            <>
              <Spinner size="xs" tone="current" />
              Recovering…
            </>
          ) : (
            <>
              <Icon name="restore" className="text-icon-sm" />
              Recover Funds
            </>
          )}
        </button>
      </div>
    </div>
  );
}
