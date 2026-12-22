import { createRequire } from 'node:module'
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const require = createRequire(import.meta.url)

/**
 * Copy @secondts/bark's binary into dist/ so the SW can load it via
 * chrome.runtime.getURL. bark ships a wasm-bindgen *bundler*-target build; the
 * extension bundles only its JS glue (bark_ffi_wasm_bg.js) and hand-instantiates
 * this .wasm at runtime (see src/protocols/bark/wasm-loader.ts). Mirrors
 * esbuild-lwk-wasm-copy-plugin.mjs.
 */
export function barkWasmCopyPlugin(distDir) {
  return {
    name: 'bark-wasm-copy',
    setup(build) {
      build.onEnd(() => {
        try {
          // The package's exports map does not expose ./bundler/*, so resolve
          // the manifest and walk to the binary rather than asking for it by
          // subpath (require.resolve honours exports and would throw).
          const pkgDir = dirname(require.resolve('@secondts/bark/package.json'))
          const wasmPath = resolve(pkgDir, 'bundler/bark_ffi_wasm_bg.wasm')
          mkdirSync(distDir, { recursive: true })
          copyFileSync(wasmPath, resolve(distDir, 'bark_ffi_wasm_bg.wasm'))
        } catch (err) {
          console.warn('[bark-wasm-copy] could not copy bark wasm:', err?.message ?? err)
        }
      })
    },
  }
}
