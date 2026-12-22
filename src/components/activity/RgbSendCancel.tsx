import { useState } from "react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  useToast,
} from "kaleido-ui";
import { Spinner } from "@/components/shared/spinner";
import { cancelRgbSend, refreshBalances } from "@/lib/runtime/background-api-protocol";
import { useTranslateCaughtError } from "@/lib/errors/translate-caught-error";
import type { ActivityItem } from "./types";

/**
 * What a pending RGB send is waiting for, and the way out while nothing has
 * been broadcast: the recipient holds the consignment but has not accepted it,
 * so the send can still be discarded and its assets spent again.
 */
export function RgbSendCancel({ item, onChanged }: { item: ActivityItem; onChanged: () => void }) {
  const { toast } = useToast();
  const translateError = useTranslateCaughtError();
  const [open, setOpen] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);

  const checkStatus = async () => {
    if (checking || busy) return;
    setChecking(true);
    try {
      await refreshBalances();
      onChanged();
    } catch (error) {
      toast({
        title: "Refresh failed",
        description: translateError(error, "Please try again."),
        variant: "destructive",
      });
    } finally {
      setChecking(false);
    }
  };

  const close = () => {
    if (busy) return;
    setOpen(false);
    setUnderstood(false);
  };

  const cancel = async () => {
    if (busy || !understood || typeof item.batchTransferIdx !== "number") return;
    setBusy(true);
    try {
      const result = await cancelRgbSend(item.batchTransferIdx);
      if (result.outcome === "cancelled") {
        toast({
          title: "Transfer cancelled",
          description: "Nothing was sent. The assets are available again.",
        });
      } else if (result.outcome === "accepted") {
        toast({
          title: "Already accepted",
          description: "The recipient accepted this transfer, so it went ahead.",
        });
      } else {
        toast({
          title: "Can't cancel this transfer",
          description: "It is no longer waiting for the recipient.",
          variant: "destructive",
        });
      }
      setOpen(false);
      setUnderstood(false);
      onChanged();
    } catch (error) {
      toast({
        title: "Can't cancel this transfer",
        description: translateError(error, "Please try again."),
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-3 space-y-2" data-testid="rgb-send-pending">
      <div className="grid grid-cols-2 gap-2">
        <Button
          variant="secondary"
          size="sm"
          className="w-full"
          disabled={checking || busy}
          data-testid="rgb-send-check-status"
          onClick={() => void checkStatus()}
        >
          {checking && <Spinner size="sm" tone="current" />}
          {checking ? "Checking…" : "Check status"}
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="w-full"
          disabled={checking || busy}
          data-testid="rgb-send-cancel"
          onClick={() => setOpen(true)}
        >
          Cancel transfer
        </Button>
      </div>

      <Dialog open={open} onOpenChange={(next) => !next && close()}>
        <DialogContent className="w-[calc(100%-2rem)] max-w-sm">
          <DialogHeader className="text-center">
            <DialogTitle>Cancel this transfer?</DialogTitle>
            <DialogDescription>
              Nothing has been broadcast yet. Cancelling discards this send and the assets become
              spendable again. If the recipient accepts it first, it goes ahead.
            </DialogDescription>
          </DialogHeader>
          <label className="flex cursor-pointer items-start gap-3 text-sm text-white/80">
            <input
              type="checkbox"
              checked={understood}
              onChange={(event) => setUnderstood(event.target.checked)}
              data-testid="rgb-send-cancel-understood"
              className="mt-0.5 size-4 shrink-0 accent-primary"
            />
            I understand that cancelling discards this transfer.
          </label>
          <DialogFooter className="grid grid-cols-2 gap-2 sm:grid-cols-2">
            <Button
              type="button"
              variant="destructive"
              size="lg"
              disabled={!understood || busy}
              onClick={() => void cancel()}
              data-testid="rgb-send-cancel-confirm"
            >
              {busy && <Spinner size="sm" tone="current" />}
              Cancel transfer
            </Button>
            <Button type="button" variant="h1" size="lg" autoFocus disabled={busy} onClick={close}>
              Keep transfer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
