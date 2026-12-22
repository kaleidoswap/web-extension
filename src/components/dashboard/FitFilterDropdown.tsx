import { cn, FilterDropdown, Icon, type FilterDropdownProps } from "kaleido-ui";

import { useElementWidth } from "@/hooks/use-element-width";
import { FILTER_TRIGGER_CHROME_PX, fitClusterIconCount } from "@/lib/dashboard-header-status";

/**
 * kaleido-ui FilterDropdown with a measurement-driven preview cluster.
 *
 * Instead of a hardcoded `clusterMax`, the number of option icons previewed
 * between the label and the chevron is computed from the trigger's real
 * available width: the label text is translated at runtime (and fonts load
 * late), so both the label and the chevron are measured via hidden replicas
 * and everything is kept up to date with ResizeObservers. Icons are added or
 * removed as space allows; options that no longer fit collapse into the
 * FilterDropdown's own "+N" badge, and the opened selector always lists every
 * option regardless of the preview count.
 */
export function FitFilterDropdown({
  label,
  options,
  compact = false,
  ...rest
}: Omit<FilterDropdownProps, "clusterMax">) {
  const [rootRef, width] = useElementWidth<HTMLDivElement>();
  const [labelRef, labelWidth] = useElementWidth<HTMLSpanElement>();
  const [chevronRef, chevronWidth] = useElementWidth<HTMLSpanElement>();

  const optionCount = options.filter((option) => option.id !== "all").length;
  const space = width - FILTER_TRIGGER_CHROME_PX - labelWidth - chevronWidth;
  const clusterMax = fitClusterIconCount({ space, optionCount });

  return (
    <div
      ref={rootRef}
      className="relative min-w-0 flex-1"
      data-cluster-max={clusterMax}
      data-cluster-space={Math.round(space)}
    >
      {/* Hidden measuring replicas — must mirror the trigger's label and
          chevron classes exactly so their widths match what is rendered. */}
      <span
        aria-hidden
        ref={labelRef}
        className={cn(
          "pointer-events-none absolute invisible whitespace-nowrap font-bold uppercase tracking-wider",
          compact ? "text-xxs" : "text-mini",
        )}
      >
        {label}
      </span>
      <span aria-hidden ref={chevronRef} className="pointer-events-none absolute invisible">
        <Icon name="expand_more" className="text-icon-xs" />
      </span>
      <FilterDropdown
        label={label}
        options={options}
        compact={compact}
        clusterMax={clusterMax}
        {...rest}
      />
    </div>
  );
}
