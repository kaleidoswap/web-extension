import type { DashboardConnectionStatus } from "./dashboard-network-summary";
import type { WalletAccountNetwork } from "./wallet/networks";

/**
 * Dashboard header network-status layout helpers.
 *
 * The header indicators carry status by exception. At most four ever render
 * (the RGB slot is RLN *or* on-chain, never both) and at 24px inside a 32px
 * target they fit the narrowest supported header — so no width measurement or
 * stacking is needed.
 */

/** How a header network indicator should be tinted. */
export interface HeaderStatusTone {
  /** Chip background + glyph colour. */
  chipClassName: string;
  /** Corner dot colour, or null when the network needs no dot. */
  dotClassName: string | null;
  /** Still connecting: render the loading ring instead of any colour. */
  pending: boolean;
  /** What the corner dot is pointing at, so it can be explained in words. */
  attention: HeaderStatusAttention | null;
}

export type HeaderStatusAttention = "test-network" | "not-connected";

/**
 * Tint a header network indicator by exception.
 *
 * In steady state every network is connected, so colouring all of them would
 * spend the header's entire visual budget saying "nothing is wrong" — and
 * leave a genuine failure no louder than the successes around it. A healthy
 * network is therefore neutral: its glyph already identifies it. Colour is
 * reserved for states worth interrupting someone for.
 *
 * A connected test network still gets a dot — being on signet is not a fault,
 * but it is worth not forgetting.
 *
 * Connecting is not a fault either: every network passes through it each time
 * the popup opens, so it reads as loading (dimmed, no colour) rather than red.
 */
export function getHeaderStatusTone(
  status: DashboardConnectionStatus,
  network: WalletAccountNetwork,
): HeaderStatusTone {
  if (status === "connecting") {
    return {
      chipClassName: "bg-white/6 text-white/55 opacity-50",
      dotClassName: null,
      pending: true,
      attention: null,
    };
  }
  if (status !== "connected") {
    return {
      chipClassName: "bg-destructive/12 text-destructive",
      dotClassName: "bg-destructive",
      pending: false,
      attention: "not-connected",
    };
  }
  if (network !== "mainnet") {
    return {
      chipClassName: "bg-white/6 text-white/55",
      dotClassName: "bg-warning",
      pending: false,
      attention: "test-network",
    };
  }
  return {
    chipClassName: "bg-white/6 text-white/55",
    dotClassName: null,
    pending: false,
    attention: null,
  };
}

/** kaleido-ui FilterDropdown cluster geometry (compact trigger). */
export const CLUSTER_ICON_SIZE_PX = 24;
/** Icons overlap by 8px (-space-x-2), so each extra icon costs 16px. */
export const CLUSTER_ICON_STEP_PX = 16;
/** Room reserved for the "+N" overflow badge (margin + two digits). */
export const CLUSTER_OVERFLOW_BADGE_PX = 22;
/**
 * Fixed trigger chrome from the kaleido-ui compact trigger: px-2 (8+8), gap-1
 * between the three sections (4+4), plus a small rounding buffer.
 */
export const FILTER_TRIGGER_CHROME_PX = 26;

function iconsThatFit(space: number): number {
  if (space < CLUSTER_ICON_SIZE_PX) return 0;
  return 1 + Math.floor((space - CLUSTER_ICON_SIZE_PX) / CLUSTER_ICON_STEP_PX);
}

/**
 * Maximum number of preview icons a FilterDropdown trigger can render
 * between its (translated) label and the chevron. When not every option
 * fits, room for the "+N" overflow badge is reserved first. All options
 * remain available in the opened selector regardless of the preview count.
 */
export function fitClusterIconCount({
  space,
  optionCount,
}: {
  space: number;
  optionCount: number;
}): number {
  if (optionCount <= 0) return 0;
  const direct = iconsThatFit(space);
  if (direct >= optionCount) return optionCount;
  return iconsThatFit(space - CLUSTER_OVERFLOW_BADGE_PX);
}
