/**
 * Arkade Intents with several solvers: one RFQ transport that asks every
 * configured solver for a quote and hands the venue the best one.
 *
 * Only quoting needs a solver. Once a lockup is funded, claims, refunds and
 * reconcile run on chain evidence and the swap store, and the record carries
 * the quoting solver's key, so one venue keeps serving every swap whoever
 * quoted it.
 */

import {
  httpTransport,
  type RfqQuote,
  type RfqStatus,
  type RfqTransport,
} from "@arkade-os/swap/protocol";
import { nostrRfqTransport } from "@arkade-os/swap/nostr";
import type { ArkadeIntentsSolverSpec } from "@/lib/config";
import { log } from "@/lib/log";

/** After the first quote lands, how long the slower solvers still get. */
const QUOTE_GRACE_MS = 2_500;

export interface SolverEntry {
  spec: ArkadeIntentsSolverSpec;
  transport: RfqTransport;
}

export function transportForSolver(spec: ArkadeIntentsSolverSpec): RfqTransport {
  return spec.transport.kind === "http"
    ? httpTransport(spec.transport.url)
    : nostrRfqTransport({
        relays: [...spec.transport.relays],
        solverPubkey: spec.transport.solverPubkey,
      });
}

const sats = (value: number | string): number => {
  const n = typeof value === "string" ? Number(value) : value;
  return Number.isFinite(n) ? n : NaN;
};

/**
 * Exported for tests. With the received side fixed (`amount_side: "to"`, both
 * Lightning corridors) the best quote asks the user for the least; with the
 * paid side fixed it delivers the most. Ties go to the earlier solver in the
 * configured order.
 */
export function pickBestQuote<T extends { quote: RfqQuote }>(
  candidates: readonly T[],
  amountSide: unknown,
): T | undefined {
  let best: T | undefined;
  for (const candidate of candidates) {
    if (!best) {
      best = candidate;
      continue;
    }
    const better =
      amountSide === "from"
        ? sats(candidate.quote.to_amount) > sats(best.quote.to_amount)
        : sats(candidate.quote.from_amount) < sats(best.quote.from_amount);
    if (better) best = candidate;
  }
  return best;
}

export class MultiSolverTransport implements RfqTransport {
  private readonly served = new Map<string, SolverEntry>();
  private readonly excluded = new Set<string>();
  private lastPick: SolverEntry | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly entries: readonly SolverEntry[],
    private readonly graceMs = QUOTE_GRACE_MS,
  ) {}

  get solvers(): readonly ArkadeIntentsSolverSpec[] {
    return this.entries.map((entry) => entry.spec);
  }

  /** The solver that quoted `rfqId` in this worker's lifetime. */
  servedBy(rfqId: string): ArkadeIntentsSolverSpec | undefined {
    return this.served.get(rfqId)?.spec;
  }

  async requestQuote(payload: Record<string, unknown>): Promise<RfqQuote> {
    this.lastPick = undefined;
    const candidates = this.entries.filter((entry) => !this.excluded.has(entry.spec.id));
    if (candidates.length === 0) throw new Error("No solver left to quote this swap");

    const quotes: { entry: SolverEntry; quote: RfqQuote }[] = [];
    const errors: unknown[] = new Array(candidates.length);
    await new Promise<void>((resolve) => {
      let pending = candidates.length;
      let grace: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        if (grace) clearTimeout(grace);
        resolve();
      };
      candidates.forEach((entry, index) => {
        entry.transport
          .requestQuote(payload)
          .then((quote) => {
            // A reply to some other request is no quote for this one.
            if (quote.rfq_id !== payload.rfq_id || quote.pair !== payload.pair) {
              errors[index] = new Error(`${entry.spec.name} answered a different request`);
              return;
            }
            quotes.push({ entry, quote });
            if (quotes.length === 1 && pending > 1) grace = setTimeout(finish, this.graceMs);
          })
          .catch((error: unknown) => {
            errors[index] = error;
            log.info(`[ArkadeIntents] ${entry.spec.name} did not quote:`, error);
          })
          .finally(() => {
            pending -= 1;
            if (pending === 0) finish();
          });
      });
    });

    // Restore the configured order so ties go to the earlier solver.
    quotes.sort((a, b) => candidates.indexOf(a.entry) - candidates.indexOf(b.entry));
    const best = pickBestQuote(quotes, payload.amount_side);
    if (!best) {
      // The first solver's refusal, as a single-solver wallet would see it,
      // so a paused maker still reads as paused.
      throw errors.find((error) => error !== undefined) ?? new Error("No solver quoted");
    }
    this.served.set(best.quote.rfq_id, best.entry);
    this.lastPick = best.entry;
    return best.quote;
  }

  async status(rfqId: string): Promise<RfqStatus | null> {
    const entry = this.served.get(rfqId);
    if (entry) return entry.transport.status(rfqId);
    let lastError: unknown;
    for (const candidate of this.entries) {
      try {
        const status = await candidate.transport.status(rfqId);
        if (status) return status;
      } catch (error) {
        lastError = error;
      }
    }
    if (lastError) throw lastError;
    return null;
  }

  async close(): Promise<void> {
    await Promise.allSettled(this.entries.map((entry) => entry.transport.close()));
  }

  /**
   * Run one prepare (quote + the venue's checks on it). If the winning quote
   * fails those checks, try again without that solver: the best price is no
   * use if it is not a quote the wallet can fund. Errors raised before any
   * solver quoted (wallet, Ark server, every solver refusing) are not the
   * winner's fault and are thrown as they are. Prepares run one at a time so
   * the exclusions of one never leak into another.
   */
  withFallback<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(async () => {
      try {
        for (;;) {
          try {
            return await run();
          } catch (error) {
            const loser = this.lastPick;
            if (!loser || this.excluded.size + 1 >= this.entries.length) throw error;
            log.warn(`[ArkadeIntents] ${loser.spec.name}'s quote was unusable, retrying:`, error);
            this.excluded.add(loser.spec.id);
          }
        }
      } finally {
        this.excluded.clear();
        this.lastPick = undefined;
      }
    });
    this.queue = next.catch(() => undefined);
    return next;
  }
}
