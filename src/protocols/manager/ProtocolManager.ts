/**
 * Protocol Manager.
 *
 * The canonical implementation now lives in @kaleidoswap/wallet-engine
 * (migration Phase C / A6). This file is a thin re-export so existing
 * `@/protocols/manager/ProtocolManager` imports keep working — do NOT add
 * logic here; extend the manager in the shared engine instead.
 *
 * The background entry injects `verifyMessageFallback` (our recoverable-ECDSA
 * verifier) when constructing it; see src/background-protocol.ts.
 */
export { ProtocolManager, type ProtocolManagerConfig } from "@kaleidoswap/wallet-engine";
