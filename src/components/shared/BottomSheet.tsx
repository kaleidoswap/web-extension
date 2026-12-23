import { useEffect, type ReactNode } from "react";
import { Icon } from "kaleido-ui";

/**
 * Bottom sheet matching CreateRgbUtxosModal's treatment (backdrop dismiss, drag
 * handle, slide-in), so every sheet in the send/receive flows behaves the same.
 */
export function BottomSheet({
  open,
  onClose,
  title,
  children,
  testId,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  testId?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-[var(--z-modal)] flex items-end justify-center bg-black/60 backdrop-blur-sm"
      data-testid={testId}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="max-h-[90vh] w-full space-y-3 overflow-y-auto rounded-t-2xl bg-background px-4 pb-6 pt-5 animate-in slide-in-from-bottom-4 duration-200">
        <div className="-mt-1 flex justify-center">
          <div className="h-1 w-10 rounded-full bg-white/15" />
        </div>
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-bold text-white">{title}</p>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="flex size-6 items-center justify-center rounded-full bg-white/5 text-white/50 transition-all hover:bg-white/10 hover:text-white"
          >
            <Icon name="close" className="text-icon-sm" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
