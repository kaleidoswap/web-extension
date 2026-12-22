import type { ReactNode } from "react";
import { cn, Icon } from "kaleido-ui";

/** Labelled card wrapping one RGB receive setting, with an optional help line. */
export function Field({
  label,
  hint,
  children,
  help,
  action,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
  help?: ReactNode;
  /** Rendered next to the label — used for the receive-mode info button. */
  action?: ReactNode;
}) {
  return (
    <div className="space-y-2 rounded-xl bg-white/3 p-3">
      <div className="flex items-baseline justify-between gap-2 px-0.5">
        <span className="flex items-center gap-1">
          <label className="text-sm font-medium text-white/80">{label}</label>
          {action}
        </span>
        {hint && <span className="text-xs text-white/65">{hint}</span>}
      </div>
      {children}
      {help && <p className="px-0.5 text-sm leading-relaxed text-white/65">{help}</p>}
    </div>
  );
}

export function ChipRow({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap gap-1">{children}</div>;
}

export function Chip({
  active,
  onClick,
  children,
  testId,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      data-active={active}
      onClick={onClick}
      className={cn(
        "rounded-full border px-2.5 py-1 text-xxs font-bold transition-all active:scale-[0.97]",
        active
          ? "border-primary/30 bg-primary/15 text-primary"
          : "border-white/8 bg-white/5 text-muted-foreground hover:border-white/20 hover:text-white/80",
      )}
    >
      {children}
    </button>
  );
}

/** Small circular "explain this" trigger, sized to sit beside a field label. */
export function InfoButton({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      data-testid="rgb-info-button"
      onClick={onClick}
      className="flex size-4 items-center justify-center rounded-full bg-white/8 text-white/50 transition-all hover:bg-white/15 hover:text-white active:scale-[0.95]"
    >
      <Icon name="help" className="text-icon-xxs" />
    </button>
  );
}

export { BottomSheet } from "../shared/BottomSheet";
