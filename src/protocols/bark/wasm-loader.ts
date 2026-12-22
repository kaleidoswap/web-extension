/**
 * Loads + instantiates `@secondts/bark` (host-specific half of the engine's
 * `BarkAdapter`) and returns the adapter. The wasm binary is a packaged
 * extension asset loaded by `chrome.runtime.getURL`; the ~7.4 MB
 * download/parse is lazy (first bark use only, never on SW cold start).
 *
 * `@secondts/bark` is a wasm-bindgen *bundler*-target build: its entry does a
 * static `import * as wasm from "./bark_ffi_wasm_bg.wasm"` that esbuild can't
 * instantiate. The extension build (build-scripts.js) resolves the bare
 * `@secondts/bark` specifier to the pure-JS glue (`bark_ffi_wasm_bg.js`)
 * instead, and we hand-instantiate the packaged `.wasm` here — wiring the
 * instance back into the glue via `__wbg_set_wasm`. The wasm module imports
 * all 209 of its bindings from "./bark_ffi_wasm_bg.js", so the glue namespace
 * IS the import object. This mirrors `src/protocols/liquid/wasm-loader.ts`.
 */

import { BarkAdapter, setBarkModuleLoader } from "@kaleidoswap/wallet-engine/adapters/bark";
import type { IProtocolAdapter } from "../base/IProtocolAdapter";
import { log } from "@/lib/log";

const WASM_ASSET = "bark_ffi_wasm_bg.wasm";
/** The wasm module imports its JS glue under this exact module specifier. */
const GLUE_MODULE = "./bark_ffi_wasm_bg.js";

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
 * bark opens its IndexedDB through `web_sys::window()`, which resolves the
 * global via an `instanceof Window` check (`__wbg_instanceof_Window_*` in the
 * glue). An MV3 service worker has no `Window` class at all, so the check is
 * false and bark fails at open with "failed to open IndexedDB: Not running in
 * a browser window". The SW global DOES have `indexedDB`, `setTimeout` and
 * `fetch`, so aliasing the `Window` constructor name to the global's own
 * constructor (ServiceWorkerGlobalScope) makes the check pass and every
 * binding read off the SW global. Only the `Window` class name is defined —
 * never `window` — so `typeof window` feature-detection elsewhere is
 * unaffected. Same shim the Liquid loader needs for lwk's async sleep.
 */
function shimWindowClassForBarkStorage(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  if (typeof g.Window === "undefined") {
    g.Window = (globalThis as { constructor: unknown }).constructor;
    log.info("[Bark] Window class shimmed to the SW global scope for IndexedDB access");
  }
}

/** Instantiate the bark wasm once and wire it into the glue (memoized). */
function ensureBarkWasm(): Promise<void> {
  if (!wasmReady) {
    wasmReady = (async () => {
      shimWindowClassForBarkStorage();
      // Resolves to bark_ffi_wasm_bg.js (the glue) via the esbuild onResolve override.
      const barkGlue = (await import("@secondts/bark")) as unknown as Record<string, unknown> & {
        __wbg_set_wasm: (exports: unknown) => void;
      };
      const url = packagedWasmUrl();
      if (!url) throw new Error("bark wasm binary URL unavailable (not running in extension SW)");
      const bytes = await (await fetch(url)).arrayBuffer();
      const importObject = { [GLUE_MODULE]: barkGlue } as unknown as WebAssembly.Imports;
      const { instance } = await WebAssembly.instantiate(bytes, importObject);
      barkGlue.__wbg_set_wasm(instance.exports);
      const start = (instance.exports as Record<string, unknown>).__wbindgen_start;
      if (typeof start === "function") (start as () => void)();
      // The engine resolves the module through this loader, so it shares the
      // instance we just wired instead of re-importing the bundler entry.
      setBarkModuleLoader(async () => barkGlue as never);
      log.info("[Bark] bark wasm instantiated + wired via __wbg_set_wasm");
    })().catch((err) => {
      wasmReady = null; // allow retry
      throw err;
    });
  }
  return wasmReady;
}

export async function loadBarkWasmAdapter(): Promise<IProtocolAdapter> {
  await ensureBarkWasm();
  return new BarkAdapter() as unknown as IProtocolAdapter;
}
