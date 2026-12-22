import {
  ArkadeNetworkIcon,
  cn,
  Icon,
  LightningNetworkIcon,
  LiquidNetworkIcon,
  SparkNetworkIcon,
} from "kaleido-ui";
import { OnchainIcon } from "../shared/OnchainIcon";
import { getActivityFilterLabel } from "./helpers";
import type { AssetActivityFilter, BtcActivityFilter } from "./types";

type ActivityFilter = BtcActivityFilter | AssetActivityFilter;

function renderActivityFilterIcon(filter: ActivityFilter) {
  switch (filter) {
    case "onchain":
      return <OnchainIcon className="size-3" />;
    case "lightning":
      return <LightningNetworkIcon className="size-3" alt="" />;
    case "spark":
      return <SparkNetworkIcon className="size-3" alt="" />;
    case "arkade":
      return <ArkadeNetworkIcon className="size-3 rounded" alt="" />;
    case "liquid":
      return <LiquidNetworkIcon className="size-3" alt="" />;
    default:
      return <Icon name="apps" className="text-icon-xs" />;
  }
}

interface AssetActivityFiltersProps {
  filters: ActivityFilter[];
  activeFilter: ActivityFilter;
  onSelect: (filter: ActivityFilter) => void;
}

/** Scrollable row of network filter chips above the activity list. */
export function AssetActivityFilters({
  filters,
  activeFilter,
  onSelect,
}: AssetActivityFiltersProps) {
  return (
    <div className="mb-4 flex gap-2 overflow-x-auto no-scrollbar pb-0.5">
      {filters.map((filter) => {
        const isActive = activeFilter === filter;
        return (
          <button
            key={filter}
            onClick={() => onSelect(filter)}
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xxs font-bold transition-all active:scale-95",
              isActive
                ? "bg-primary/15 text-primary shadow-inner"
                : "bg-white/5 text-white/55 hover:bg-white/[0.08] hover:text-white/80",
            )}
          >
            <span
              className={cn(
                "flex items-center justify-center",
                isActive ? "opacity-100" : "opacity-70",
              )}
            >
              {renderActivityFilterIcon(filter)}
            </span>
            <span>{getActivityFilterLabel(filter)}</span>
          </button>
        );
      })}
    </div>
  );
}
