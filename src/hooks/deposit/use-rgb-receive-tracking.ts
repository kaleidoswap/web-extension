import type { useToast } from "kaleido-ui";
import { usePolling } from "@/hooks/use-polling";
import { readRgbReceiveState } from "@/lib/transfers/rgb-receive-tracking";
import type { ConnectionMap } from "@/lib/wallet/accounts";
import type { NetworkType } from "./types";

/**
 * While an RGB on-chain invoice is on screen, follow that invoice's transfer
 * and flip the screen to "detected" as soon as the payer's payment lands.
 *
 * The balance-diff poll in useDepositDetection cannot see this for RGB-L1: an
 * invoice for an unspecified asset has no asset balance to watch, and the
 * payment shows up as a transfer state change before any balance moves.
 * Polling stops when the screen leaves the invoice, so nothing runs while the
 * user is not waiting for a payment.
 */
export function useRgbReceiveTracking(args: {
  step: "asset-selection" | "generate-invoice";
  network: NetworkType;
  recipientId: string;
  effectiveAssetId: string;
  isConnected: ConnectionMap;
  depositDetected: boolean;
  setDepositDetected: (value: boolean) => void;
  setDetectedNetwork: (value: NetworkType | null) => void;
  scheduleBalanceRefresh: (delayMs: number) => void;
  toast: ReturnType<typeof useToast>["toast"];
}) {
  const {
    step,
    network,
    recipientId,
    effectiveAssetId,
    isConnected,
    depositDetected,
    setDepositDetected,
    setDetectedNetwork,
    scheduleBalanceRefresh,
    toast,
  } = args;

  const protocol = isConnected.RGB_L1 ? "RGB_L1" : "RGB_LN";
  const enabled =
    step === "generate-invoice" &&
    network === "onchain" &&
    !!recipientId &&
    (isConnected.RGB_L1 || isConnected.RGB) &&
    !depositDetected &&
    !isConnected.RGB_L1;

  usePolling(
    async () => {
      const state = await readRgbReceiveState({
        recipientId,
        assetId: effectiveAssetId.startsWith("rgb:") ? effectiveAssetId : null,
        protocol,
      });
      if (state !== "received") return;
      toast({
        title: "Payment received!",
        description: "RGB deposit confirmed and available.",
      });
      setDetectedNetwork("onchain");
      setDepositDetected(true);
      scheduleBalanceRefresh(500);
    },
    5000,
    enabled,
  );
}
