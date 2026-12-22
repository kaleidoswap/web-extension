import { useSyncExternalStore } from "react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "kaleido-ui";
import { getPendingConfirm, settleConfirm, subscribeConfirm } from "@/lib/confirm-action";

export function ConfirmHost() {
  const current = useSyncExternalStore(subscribeConfirm, getPendingConfirm);

  return (
    <Dialog open={current !== null} onOpenChange={(open) => !open && settleConfirm(false)}>
      <DialogContent className="w-[calc(100%-2rem)] max-w-sm">
        <DialogHeader className="text-center">
          <DialogTitle>{current?.title ?? "Are you sure?"}</DialogTitle>
          <DialogDescription>{current?.message}</DialogDescription>
        </DialogHeader>
        {current?.keepLabel ? (
          <DialogFooter className="grid grid-cols-2 gap-2 sm:grid-cols-2">
            <Button
              type="button"
              variant="destructive"
              size="lg"
              onClick={() => settleConfirm(true)}
            >
              {current.confirmLabel ?? "Continue"}
            </Button>
            <Button
              type="button"
              variant="h1"
              size="lg"
              autoFocus
              onClick={() => settleConfirm(false)}
            >
              {current.keepLabel}
            </Button>
          </DialogFooter>
        ) : (
          <DialogFooter className="grid grid-cols-2 gap-2 sm:grid-cols-2">
            <Button type="button" variant="h2" size="lg" onClick={() => settleConfirm(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="h1"
              size="lg"
              autoFocus
              onClick={() => settleConfirm(true)}
            >
              {current?.confirmLabel ?? "Continue"}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
