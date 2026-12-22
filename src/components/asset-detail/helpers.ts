/**
 * Pure presentation helpers for the AssetDetail screen.
 *
 * Extracted from src/components/AssetDetail.tsx so the component file can
 * stay focused on data fetching + JSX. Covered by
 * tests/unit/asset-detail-helpers.test.ts.
 *
 * `renderActivityFilterIcon` (JSX-returning) is intentionally kept inline
 * in the component — it's tightly coupled to its SVG icon imports and would
 * not benefit from extraction.
 */

import type { StatusType } from "kaleido-ui";
import type {
  AssetActivityFilter,
  BtcActivityFilter,
  BtcActivityItem,
  RgbActivityItem,
} from "./types";

export {
  getRgbBalanceBreakdown,
  type RgbBalanceBreakdown,
  type RgbBalanceLike,
} from "@/lib/assets/rgb-balance";

export function mapStatusToBadge(status: string): StatusType {
  switch (status) {
    case "confirmed":
      return "completed";
    case "failed":
      return "failed";
    default:
      return "pending";
  }
}

/**
 * Render a "5m ago" / "3h ago" / "2d ago" relative date for recent
 * timestamps, falling back to "Mar 15" once older than a week. Returns an
 * em-dash for falsy timestamps (loading / not-yet-confirmed).
 *
 * Note: this function depends on `Date.now()`. Callers that need stable
 * output (snapshot tests, etc.) should mock the system clock with
 * `vi.useFakeTimers()`.
 */
export function formatDate(ts?: number): string {
  if (!ts) return "—";
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  if (hours < 24) return `${hours}h ago`;
  if (days < 7) return `${days}d ago`;
  return new Date(ts).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function matchesBtcActivityFilter(
  layer: BtcActivityItem["layer"],
  filter: BtcActivityFilter,
): boolean {
  switch (filter) {
    case "all":
      return true;
    case "onchain":
      return layer === "L1";
    case "lightning":
      return layer === "LN";
    case "spark":
      return layer === "Spark";
    case "arkade":
      return layer === "Arkade";
    case "liquid":
      return layer === "Liquid";
    default:
      return true;
  }
}

export function matchesAssetActivityFilter(
  layer: RgbActivityItem["layer"],
  filter: AssetActivityFilter,
): boolean {
  switch (filter) {
    case "all":
      return true;
    case "onchain":
      return layer === "RGB-L1";
    case "lightning":
      return layer === "RGB-LN";
    default:
      return true;
  }
}

export function getActivityFilterLabel(filter: BtcActivityFilter | AssetActivityFilter): string {
  switch (filter) {
    case "onchain":
      return "On-chain";
    case "lightning":
      return "Lightning";
    case "spark":
      return "Spark";
    case "arkade":
      return "Arkade";
    case "liquid":
      return "Liquid";
    default:
      return "All";
  }
}
