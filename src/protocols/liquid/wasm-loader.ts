/**
 * Loads + instantiates `lwk_wasm` (host-specific half of the engine's
 * `LiquidWdkAdapter`) and returns the adapter. The wasm binary is a packaged
 * extension asset loaded by `chrome.runtime.getURL`; the ~9.7 MB download/parse
 * is lazy (first Liquid use only, never on SW cold start).
 *
 * `lwk_wasm` is a wasm-bindgen *bundler*-target build: its entry does a static
 * `import * as wasm from "./lwk_wasm_bg.wasm"` that esbuild can't instantiate.
 * The extension build (build-scripts.js) resolves the bare `lwk_wasm` specifier
 * to the pure-JS glue (`lwk_wasm_bg.js`) instead, and we hand-instantiate the
 * packaged `.wasm` here — wiring the instance back into the glue via
 * `__wbg_set_wasm`. The wasm module imports everything from "./lwk_wasm_bg.js",
 * so the glue namespace IS the import object.
 *
 * Because esbuild dedupes `lwk_wasm` to a single glue module, the instance we
 * set here is the same one `@kaleidoswap/wdk-wallet-liquid`'s `#lwk` browser
 * binding uses — so the engine adapter (which dynamic-imports that package in
 * `connect()`) sees an already-initialized lwk. This mirrors
 * `src/protocols/rgb-l1/wasm-loader.ts`.
 */

import { LiquidWdkAdapter } from "@kaleidoswap/wallet-engine/adapters/wdk/wasm-liquid";
import type { IProtocolAdapter } from "../base/IProtocolAdapter";
import { log } from "@/lib/log";

const WASM_ASSET = "lwk_wasm_bg.wasm";
/** The wasm module imports its JS glue under this exact module specifier. */
const GLUE_MODULE = "./lwk_wasm_bg.js";

let wasmReady: Promise<void> | null = null;

/** Resolve the packaged wasm URL when running inside the extension SW. */
function packagedWasmUrl(): string | undefined {
  try {
    return globalThis.chrome?.runtime?.getURL?.(WASM_ASSET);
  } catch {
    return undefined;
  }
}

/**
 * lwk's async sleep (used between Esplora retries and in broadcast paths) calls
 * `web_sys::window()`, which resolves the global via an `instanceof Window`
 * check (`__wbg_instanceof_Window_*` in the glue). An MV3 service worker has no
 * `Window` class at all, so the check throws → lwk fails with "Cannot access
 * browser window for async sleep". The SW global DOES implement `setTimeout`,
 * so aliasing the `Window` constructor name to the global's own constructor
 * (ServiceWorkerGlobalScope) makes the instanceof pass and the sleep run on
 * `self.setTimeout`. Only the `Window` class name is defined — never `window` —
 * so `typeof window` feature-detection elsewhere is unaffected.
 */
function shimWindowClassForLwkSleep(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  if (typeof g.Window === "undefined") {
    g.Window = (globalThis as { constructor: unknown }).constructor;
    log.info("[Liquid] Window class shimmed to the SW global scope for lwk async sleep");
  }
}

/** Instantiate the lwk wasm once and wire it into the glue (memoized). */
function ensureLwkWasm(): Promise<void> {
  if (!wasmReady) {
    wasmReady = (async () => {
      shimWindowClassForLwkSleep();
      // Resolves to lwk_wasm_bg.js (the glue) via the esbuild onResolve override.
      const lwkGlue = (await import("lwk_wasm")) as unknown as Record<string, unknown> & {
        __wbg_set_wasm: (exports: unknown) => void;
      };
      const url = packagedWasmUrl();
      if (!url) throw new Error("lwk_wasm binary URL unavailable (not running in extension SW)");
      const bytes = await (await fetch(url)).arrayBuffer();
      // The wasm imports every `__wbg_*` binding + class from the glue namespace;
      // cast to Imports since the glue's exports are typed `unknown`, not ImportValue.
      const importObject = { [GLUE_MODULE]: lwkGlue } as unknown as WebAssembly.Imports;
      const { instance } = await WebAssembly.instantiate(bytes, importObject);
      lwkGlue.__wbg_set_wasm(instance.exports);
      // wasm-bindgen start hook (panic handler / one-time init); present on the
      // bundler build's exports.
      const start = (instance.exports as Record<string, unknown>).__wbindgen_start;
      if (typeof start === "function") (start as () => void)();
      log.info("[Liquid] lwk_wasm instantiated + wired via __wbg_set_wasm");
    })().catch((err) => {
      wasmReady = null; // allow retry
      throw err;
    });
  }
  return wasmReady;
}

export async function loadLiquidWasmAdapter(): Promise<IProtocolAdapter> {
  await ensureLwkWasm();
  return new LiquidWdkAdapter() as unknown as IProtocolAdapter;
}
