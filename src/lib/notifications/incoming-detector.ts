/**
 * Turns successive balance snapshots into "money arrived" events.
 *
 * `total` includes amounts still settling (unconfirmed / pending RGB
 * transfers); `settled` is what is final. A rise in `total` is an incoming
 * transfer; a later rise in `settled` only counts as "received" while an
 * announced incoming amount is still outstanding, so a confirming change
 * output from the user's own send never reads as a deposit.
 */
export interface BalanceSnapshot {
  key: string;
  ticker: string;
  /** Where the funds landed, e.g. "Spark" or "RGB". */
  location: string;
  precision: number;
  isBtc: boolean;
  total: number;
  settled: number;
  /** Navigation target for the asset this snapshot belongs to. */
  assetKey?: string;
  /** Contract / token id, shown in place of the ticker for unrecognised assets. */
  assetId?: string;
  /**
   * Whether the ticker can be trusted. Issuers choose tickers freely, so only
   * BTC and assets whose id the wallet recognises may be named by them.
   */
  recognized: boolean;
}

export interface IncomingEvent {
  id: string;
  kind: "incoming" | "received";
  snapshot: BalanceSnapshot;
  /** Raw base units (sats for BTC). */
  amount: number;
}

interface TrackedBalance {
  total: number;
  settled: number;
  outstanding: number;
}

export type IncomingTracker = Map<string, TrackedBalance>;

let nextEventId = 0;

export function detectIncoming(
  tracker: IncomingTracker,
  snapshots: readonly BalanceSnapshot[],
): IncomingEvent[] {
  const events: IncomingEvent[] = [];
  for (const snapshot of snapshots) {
    const previous = tracker.get(snapshot.key);
    if (!previous) {
      tracker.set(snapshot.key, {
        total: snapshot.total,
        settled: snapshot.settled,
        outstanding: 0,
      });
      continue;
    }
    const totalGain = snapshot.total - previous.total;
    const settledGain = snapshot.settled - previous.settled;
    let outstanding = previous.outstanding;

    if (totalGain > 0) {
      const settledNow = Math.min(Math.max(settledGain, 0), totalGain);
      events.push({
        id: `incoming-${++nextEventId}`,
        kind: settledNow >= totalGain ? "received" : "incoming",
        snapshot,
        amount: totalGain,
      });
      outstanding += totalGain - settledNow;
    } else if (settledGain > 0 && outstanding > 0) {
      const confirmed = Math.min(settledGain, outstanding);
      events.push({
        id: `incoming-${++nextEventId}`,
        kind: "received",
        snapshot,
        amount: confirmed,
      });
      outstanding -= confirmed;
    }
    if (totalGain < 0) outstanding = Math.min(outstanding, Math.max(snapshot.total, 0));

    tracker.set(snapshot.key, {
      total: snapshot.total,
      settled: snapshot.settled,
      outstanding,
    });
  }
  return events;
}
