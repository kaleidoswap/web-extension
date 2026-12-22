import { createRequire } from 'node:module'
import { copyFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

const require = createRequire(import.meta.url)

/**
 * Copy lwk_wasm's binary into dist/ so the SW can load it via
 * chrome.runtime.getURL. lwk_wasm is a wasm-bindgen *bundler*-target build; the
 * extension bundles only its JS glue (lwk_wasm_bg.js) and hand-instantiates this
 * .wasm at runtime (see src/protocols/liquid/wasm-loader.ts). Mirrors
 * esbuild-rgb-wasm-copy-plugin.mjs.
 */
export function lwkWasmCopyPlugin(distDir) {
  return {
    name: 'lwk-wasm-copy',
    setup(build) {
      build.onEnd(() => {
        try {
          const wasmPath = require.resolve('lwk_wasm/lwk_wasm_bg.wasm')
          mkdirSync(distDir, { recursive: true })
          copyFileSync(wasmPath, resolve(distDir, 'lwk_wasm_bg.wasm'))
        } catch (err) {
          console.warn('[lwk-wasm-copy] could not copy lwk wasm:', err?.message ?? err)
        }
      })
    },
  }
}
