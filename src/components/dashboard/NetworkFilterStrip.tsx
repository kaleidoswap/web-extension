import type { ReactNode } from "react";
import { cn } from "kaleido-ui";

export interface NetworkFilterPillOption {
  id: string;
  label: string;
  icon?: ReactNode;
}

interface NetworkFilterStripProps {
  options: NetworkFilterPillOption[];
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
}

/**
 * Compact 1-tap horizontal network filter strip shown below the Dashboard
 * assets heading when the expanded filter dropdowns are closed.
 */
export function NetworkFilterStrip({
  options,
  value,
  onChange,
  ariaLabel,
}: NetworkFilterStripProps) {
  // Only render when there are at least 2 concrete layers besides "All".
  if (options.length <= 2) return null;

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      data-testid="dashboard-network-pills"
      className="flex items-center gap-1.5 overflow-x-auto px-5 pb-3 scrollbar-none"
    >
      {options.map((option) => {
        const selected = option.id === value;
        return (
          <button
            key={option.id}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onChange(option.id)}
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xxs font-semibold transition-colors",
              selected
                ? "border-primary/40 bg-primary/15 text-foreground"
                : "border-white/[0.08] bg-card/70 text-muted-foreground hover:border-white/[0.16] hover:text-foreground",
            )}
          >
            {option.icon && (
              <span className="flex shrink-0 items-center justify-center">{option.icon}</span>
            )}
            <span>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
