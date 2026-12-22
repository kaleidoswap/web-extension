import { createRequire } from 'node:module'
import { copyFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

const require = createRequire(import.meta.url)

/**
 * Copy @utexo/rgb-lib-wasm's binary into dist/ so the SW can load it via
 * chrome.runtime.getURL (esbuild doesn't emit the loader's import.meta.url ref).
 */
export function rgbWasmCopyPlugin(distDir) {
  return {
    name: 'rgb-wasm-copy',
    setup(build) {
      build.onEnd(() => {
        try {
          const wasmPath = require.resolve('@utexo/rgb-lib-wasm/rgb_lib_wasm_bindings_bg.wasm')
          mkdirSync(distDir, { recursive: true })
          copyFileSync(wasmPath, resolve(distDir, 'rgb_lib_wasm_bindings_bg.wasm'))
        } catch (err) {
          console.warn('[rgb-wasm-copy] could not copy rgb-lib wasm:', err?.message ?? err)
        }
      })
    },
  }
}
