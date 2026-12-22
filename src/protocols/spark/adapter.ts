/**
 * Spark Protocol Adapter — sourced from @kaleidoswap/wallet-engine.
 *
 * The full implementation (assets/tokens, Lightning + Spark-native payments,
 * L1 deposit claim/sweep, sendAsset, signPsbt, LN message sign/verify) now lives
 * in the engine's `adapters/spark` entry. `LazySparkAdapter` instantiates this
 * re-exported class.
 */
export {
  SparkAdapter,
  isEmptyBalance,
  invalidateSparkBalanceCache,
} from "@kaleidoswap/wallet-engine/adapters/spark";
