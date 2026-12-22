import { createRequire } from 'node:module'
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const require = createRequire(import.meta.url)

/**
 * Copy the swap SDK's wasm binary into dist/ so the service worker can load it
 * via chrome.runtime.getURL.
 *
 * The SDK exports a `wasmUrl` built from `import.meta.url`, which does not
 * survive bundling into a single SW file — the URL would point at the bundle,
 * not the binary. So the binary is copied out here and
 * src/background/maker-v2.ts passes it to the SDK's `init()` explicitly.
 *
 * There is one copy of the SDK, `kaleidoswap` (published as
 * `@kaleidorg/swap-sdk` up to 0.16), shared with wallet-engine's peer.
 * Mirrors esbuild-lwk-wasm-copy-plugin.mjs.
 */
export function swapSdkWasmCopyPlugin(distDir) {
  return {
    name: 'swap-sdk-wasm-copy',
    setup(build) {
      build.onEnd(() => {
        try {
          // Resolved via package.json, not as a subpath: the package's
          // `exports` map declares only `.`, `./arkade`, `./pay-through` and
          // `./package.json`, so asking for `./vendor/...` directly is refused
          // by Node's exports enforcement ("subpath is not defined by exports").
          // package.json is exported, and its directory is the package root.
          const packageRoot = dirname(
            require.resolve('kaleidoswap/package.json'),
          )
          const wasmPath = resolve(packageRoot, 'vendor/bindings_wasm_bg.wasm')
          mkdirSync(distDir, { recursive: true })
          copyFileSync(wasmPath, resolve(distDir, 'kaleido_swap_sdk_bg.wasm'))
        } catch (err) {
          console.warn('[swap-sdk-wasm-copy] could not copy swap-sdk wasm:', err?.message ?? err)
        }
      })
    },
  }
}
