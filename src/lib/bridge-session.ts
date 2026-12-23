/**
 * Persisted Bridge (Flashnet / Orchestra Cross-Chain) session.
 *
 * The popup is destroyed every time the user closes it. Without a persisted
 * snapshot, an in-flight cross-chain order disappears from the UI even though
 * the order itself is still alive on the Flashnet server. We stash a small
 * blob in `chrome.storage.local` so the user can re-open the popup and pick
 * up exactly where they left off — same deposit address, same tracking view.
 *
 * Only UI state is persisted; the server is the source of truth for order
 * status. On restore the popup will refetch the latest status from Orchestra.
 */
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import type {
  OrchestraQuote,
  OrchestraOrder,
  OrchestraOrderStatus,
  OrchestraRoute,
} from "@/protocols/spark/orchestra-client";

export type BridgeStep = "select" | "quote" | "deposit" | "tracking";

export interface BridgeSession {
  step: BridgeStep;
  selectedChain: string;
  selectedAsset: string;
  destAsset: "BTC" | "USDB";
  amount: string;
  quote: OrchestraQuote | null;
  order: OrchestraOrder | null;
  /** Source decimals captured from the selected route when the quote was saved. */
  sourceDecimals?: number;
  /** Destination decimals captured from the selected route when the quote was saved. */
  destDecimals?: number;
  /** ms epoch — used to garbage-collect very old sessions. */
  savedAt: number;
}

const LEGACY_ASSET_DECIMALS: Readonly<Record<string, number>> = {
  BTC: 8,
  ETH: 18,
  SOL: 9,
  USDB: 6,
  USDC: 6,
  USDT: 6,
};

const MAX_BRIDGE_DECIMALS = 30;

function validDecimals(value: number | undefined): number | undefined {
  return value !== undefined &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_BRIDGE_DECIMALS
    ? value
    : undefined;
}

function legacyAssetDecimals(ticker: string): number | undefined {
  return LEGACY_ASSET_DECIMALS[ticker.trim().toUpperCase()];
}

/**
 * Resolve the decimal scale for a current or restored Bridge flow.
 *
 * Persisted quote metadata is authoritative because a live route may change or
 * disappear while the popup is closed. Old sessions predate those snapshots,
 * so they may use a matching current route and, finally, a small trusted ticker
 * table. Fresh flows never infer decimals from a ticker alone.
 */
export function resolveBridgeSessionDecimals(
  restoredSession: BridgeSession | null,
  matchingRoute: OrchestraRoute | undefined,
  sourceAsset: string,
  destAsset: string,
): Pick<BridgeSession, "sourceDecimals" | "destDecimals"> {
  const sourceSnapshot = validDecimals(restoredSession?.sourceDecimals);
  const destSnapshot = validDecimals(restoredSession?.destDecimals);
  const sourceRouteDecimals = validDecimals(matchingRoute?.source?.decimals);
  const destRouteDecimals = validDecimals(matchingRoute?.destination?.decimals);
  // Ticker inference is restore-only; a fresh session without a route stays unknown.
  const sourceRestoredFallback = restoredSession ? legacyAssetDecimals(sourceAsset) : undefined;
  const destRestoredFallback = restoredSession ? legacyAssetDecimals(destAsset) : undefined;

  return {
    sourceDecimals: sourceSnapshot ?? sourceRouteDecimals ?? sourceRestoredFallback,
    destDecimals: destSnapshot ?? destRouteDecimals ?? destRestoredFallback,
  };
}

const TERMINAL_STATUSES = new Set<OrchestraOrderStatus>([
  "completed",
  "failed",
  "refunded",
  "expired",
]);

/** Sessions older than this are considered abandoned and dropped on restore. */
const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export async function loadBridgeSession(): Promise<BridgeSession | null> {
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEYS.BRIDGE_SESSION);
    const value = stored[STORAGE_KEYS.BRIDGE_SESSION] as BridgeSession | undefined;
    if (!value || typeof value !== "object") return null;

    if (Date.now() - (value.savedAt ?? 0) > SESSION_MAX_AGE_MS) {
      await clearBridgeSession();
      return null;
    }

    // A terminal order isn't worth restoring — the user already saw the result.
    if (value.order && TERMINAL_STATUSES.has(value.order.status)) {
      await clearBridgeSession();
      return null;
    }

    // An expired quote with no order also isn't useful.
    if (value.step === "deposit" && value.quote && !value.order) {
      const expiresAt = Date.parse(value.quote.expiresAt);
      if (Number.isFinite(expiresAt) && expiresAt < Date.now()) {
        await clearBridgeSession();
        return null;
      }
    }

    return value;
  } catch {
    return null;
  }
}

export async function saveBridgeSession(session: BridgeSession): Promise<void> {
  try {
    await chrome.storage.local.set({
      [STORAGE_KEYS.BRIDGE_SESSION]: { ...session, savedAt: Date.now() },
    });
  } catch {
    // Storage is best-effort — the user will just lose the resume affordance.
  }
}

export async function clearBridgeSession(): Promise<void> {
  try {
    await chrome.storage.local.remove(STORAGE_KEYS.BRIDGE_SESSION);
  } catch {
    /* ignore */
  }
}

export function isTerminalOrderStatus(s: OrchestraOrderStatus): boolean {
  return TERMINAL_STATUSES.has(s);
}
