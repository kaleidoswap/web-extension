/**
 * Wallet-engine backend selector.
 *
 * `wdk`    — the WDK-backed adapters (@kaleidoswap/wallet-engine/adapters/wdk).
 *            WDK derivation is the go-forward standard (Spark m/44'/998', Arkade
 *            m/86'/{coin}/…). All wallet logic lives in the engine.
 * `legacy` — the extension's native adapters (spark/rgb/arkade), kept for A/B
 *            comparison during the cutover. NOTE: legacy derivation differs from
 *            WDK, so a wallet funded under one backend looks empty under the other.
 *
 * Read only in the background service worker (LazyProtocolAdapters), so both build
 * pipelines see a plain constant with no build-time env dependency. RGB-L1 (WASM)
 * is always WDK-backed regardless of this flag.
 */
export type WalletEngineBackend = "wdk" | "legacy";

export const WALLET_ENGINE_BACKEND: WalletEngineBackend = "wdk";
