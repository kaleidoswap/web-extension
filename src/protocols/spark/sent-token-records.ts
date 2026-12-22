/**
 * Spark token send-outbox — sourced from @kaleidoswap/wallet-engine.
 *
 * Shared with the engine's SparkAdapter so write sites (message routes, flashnet
 * client) and the adapter's read path use ONE store, persisted via the engine's
 * ports storage (the extension injects a chrome.storage.local-backed provider in
 * `src/lib/runtime/engine-platform.ts`).
 */
export {
  loadSentTokenRecords,
  saveSentTokenRecord,
  normalizeTxHash,
  MAX_SENT_TOKEN_TX_HISTORY,
  type SentTokenTxRecord,
} from "@kaleidoswap/wallet-engine/adapters/spark";
