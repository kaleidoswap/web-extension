/**
 * Protocol adapter contract.
 *
 * The canonical definition now lives in @kaleidoswap/wallet-engine (migration
 * Phase C). This file is a thin re-export so existing
 * `@/protocols/base/IProtocolAdapter` imports keep working — do NOT add
 * definitions here; extend the contract in the shared engine instead.
 */
export {
  type IProtocolAdapter,
  type IProtocolAdapterFactory,
  type BaseProtocolConfig,
  type ProtocolConfig,
  ProtocolAdapterRegistry,
} from "@kaleidoswap/wallet-engine";
