/**
 * Spark Client Manager — sourced from @kaleidoswap/wallet-engine.
 *
 * The SparkWallet lifecycle manager now lives in the engine's `adapters/spark`
 * entry (browser default: static @buildonspark/spark-sdk import; RN can inject
 * via setSdkFactory).
 */
export { sparkClientManager } from "@kaleidoswap/wallet-engine/adapters/spark";
