/**
 * ArkadeOnboardBanner
 *
 * Shows a prominent CTA when there are confirmed on-chain boarding UTXOs
 * that are ready to be settled into Arkade VTXOs. Displayed inside
 * AssetDetail (for BTC) and optionally on the Dashboard.
 *
 * Also shows expired boarding UTXOs that need sweeping via
 * unilateral exit, and pending UTXOs awaiting confirmation.
 *
 * Uses useArkadeBoardingStatus() — no props needed.
 */

import { cn, Icon } from "kaleido-ui";
import { Spinner } from "@/components/shared/spinner";
import { useArkadeBoardingStatus } from "@/hooks/use-arkade-boarding";

export function ArkadeOnboardBanner({ className }: { className?: string }) {
  const {
    confirmedUtxos,
    pendingUtxos,
    expiredUtxos,
    confirmedSats,
    isOnboarding,
    onboard,
    isSweeping,
    sweepExpired,
  } = useArkadeBoardingStatus();

  // Nothing to show
  if (confirmedUtxos.length === 0 && pendingUtxos.length === 0 && expiredUtxos.length === 0)
    return null;

  return (
    <div className={cn("space-y-2", className)}>
      {/* Confirmed UTXOs — actionable */}
      {confirmedUtxos.length > 0 && (
        <div className="rounded-2xl border border-network-arkade/30 bg-network-arkade/10 p-4">
          <div className="flex items-start gap-3">
            {/* Arkade icon */}
            <div className="size-9 rounded-xl bg-network-arkade/15 flex items-center justify-center flex-shrink-0">
              <img
                src="/icons/arkade/arkade-icon.svg"
                alt=""
                className="size-5 object-contain rounded-sm"
              />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-caption font-bold text-network-arkade mb-0.5">
                {confirmedSats.toLocaleString()} sats ready to onboard
              </p>
              <p className="text-tiny text-network-arkade/70 leading-snug">
                {confirmedUtxos.length} confirmed boarding{" "}
                {confirmedUtxos.length === 1 ? "UTXO" : "UTXOs"} can be settled into Arkade VTXOs
                now.
              </p>
            </div>
          </div>

          <button
            onClick={onboard}
            disabled={isOnboarding}
            className={cn(
              "mt-3 w-full py-2.5 rounded-xl text-icon-xs font-bold transition-all flex items-center justify-center gap-2 border",
              isOnboarding
                ? "bg-network-arkade/10 text-network-arkade/50 border-network-arkade/15 cursor-not-allowed"
                : "bg-network-arkade/20 hover:bg-network-arkade/30 text-network-arkade border-network-arkade/30 active:scale-[0.98]",
            )}
          >
            {isOnboarding ? (
              <>
                <Spinner size="xs" tone="current" />
                Onboarding…
              </>
            ) : (
              <>
                <img
                  src="/icons/arkade/arkade-icon.svg"
                  alt=""
                  className="size-3 object-contain rounded-sm"
                />
                Settle into Arkade
              </>
            )}
          </button>
        </div>
      )}

      {/* Expired boarding UTXOs — sweep required */}
      {expiredUtxos.length > 0 && (
        <div className="rounded-2xl bg-warning/8 p-4">
          <div className="flex items-start gap-3">
            <div className="size-9 rounded-xl bg-warning/15 flex items-center justify-center flex-shrink-0">
              <Icon name="timer_off" className="text-icon-lg text-warning" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-icon-xs font-bold text-warning mb-0.5">
                {expiredUtxos.length} expired boarding{" "}
                {expiredUtxos.length === 1 ? "UTXO" : "UTXOs"}
              </p>
              <p className="text-icon-xxs text-warning/70 leading-snug">
                These can no longer be onboarded cooperatively. Sweep them back to a fresh boarding
                address via unilateral exit.
              </p>
            </div>
          </div>

          <button
            onClick={sweepExpired}
            disabled={isSweeping}
            className={cn(
              "mt-3 w-full py-2.5 rounded-xl text-icon-xs font-bold transition-all flex items-center justify-center gap-2",
              isSweeping
                ? "bg-warning/10 text-warning/50 cursor-not-allowed"
                : "bg-warning/20 hover:bg-warning/30 text-warning active:scale-[0.98]",
            )}
          >
            {isSweeping ? (
              <>
                <Spinner size="xs" tone="current" />
                Sweeping…
              </>
            ) : (
              <>
                <Icon name="delete_sweep" className="text-icon-sm" />
                Sweep Expired UTXOs
              </>
            )}
          </button>
        </div>
      )}

      {/* Pending UTXOs — informational only */}
      {pendingUtxos.length > 0 && confirmedUtxos.length === 0 && (
        <div className="rounded-xl border border-network-arkade/15 bg-network-arkade/5 px-3.5 py-3 flex items-center gap-3">
          <Icon
            name="hourglass_top"
            className="text-icon-md text-network-arkade/60 animate-pulse"
          />
          <p className="text-tiny text-network-arkade/60 leading-snug">
            {pendingUtxos.length} boarding {pendingUtxos.length === 1 ? "UTXO" : "UTXOs"} waiting
            for confirmation before onboarding.
          </p>
        </div>
      )}
    </div>
  );
}
