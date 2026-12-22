import type { TransactionFilter } from "@/protocols/types/base";

export const DEFAULT_SPARK_ACTIVITY_LIMIT = 50;

/**
 * Default filter for Spark activity queries.
 *
 * Deliberately NO fromTimestamp: passing one flips the wallet-engine's
 * SparkAdapter from a single `wallet.getTransfers(limit, offset)` call onto
 * its slow path — a readonly client plus one `wallet.getTransfer(id)` RPC per
 * transfer (up to `limit` round-trips). The query is newest-first and capped
 * at {@link DEFAULT_SPARK_ACTIVITY_LIMIT}, so a lookback window adds nothing
 * except hiding older history on quiet wallets.
 */
export function buildSparkActivityFilter(
  overrides: Partial<TransactionFilter> = {},
): TransactionFilter {
  return {
    limit: DEFAULT_SPARK_ACTIVITY_LIMIT,
    ...overrides,
  };
}
