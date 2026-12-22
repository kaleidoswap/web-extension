/**
 * Arkade Client Manager — sourced from @kaleidoswap/wallet-engine.
 *
 * The implementation now lives in the engine (`adapters/arkade`); it is a
 * faithful superset of the former local manager (VtxoManager access, delegator
 * provider, incoming-funds listener, nsec/hex/BIP39 derivation). Browser hosts
 * get IndexedDB repos + RestDelegatorProvider by default, so the extension
 * injects no platform providers.
 */
export {
  arkadeClientManager,
  type ArkadePlatformProviders,
} from "@kaleidoswap/wallet-engine/adapters/arkade";
