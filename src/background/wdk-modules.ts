/**
 * Every module the wallet-engine loads through its WDK registry is registered
 * here, once, when the service worker starts, and the registry is then sealed:
 * nothing that runs later can swap a module that key material flows into.
 * The loaders stay lazy, so nothing heavy loads at start-up.
 */

import {
  isWdkModuleRegistrySealed,
  registerWdkModule,
  sealWdkModuleRegistry,
} from "@kaleidoswap/wallet-engine/adapters/wdk";
import { loadRgbLibWasmModule } from "@/protocols/rgb-l1/wasm-loader";

export function registerAndSealWdkModules(): void {
  if (isWdkModuleRegistrySealed()) return;
  // The engine resolves the Arkade Intents venue through this key; the literal
  // import keeps it visible to the bundler.
  registerWdkModule("kaleidoswap/arkade", () => import("kaleidoswap/arkade"));
  registerWdkModule("@utexo/rgb-lib-wasm", loadRgbLibWasmModule);
  sealWdkModuleRegistry();
}
