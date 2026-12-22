/**
 * Operation-level protocol capability manifest.
 *
 * The canonical definition lives in @kaleidoswap/wallet-engine. This file only
 * aliases it to the names rate-extension imports — do NOT add entries here;
 * edit the manifest in the shared engine.
 */
export type { ProtocolCapability } from "@kaleidoswap/wallet-engine";
export {
  PROTOCOL_OPERATIONS as PROTOCOL_CAPABILITIES,
  getProtocolOperations as getProtocolCapabilities,
  protocolSupportsOperation as protocolSupports,
} from "@kaleidoswap/wallet-engine";
