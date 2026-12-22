import { readFile } from 'node:fs/promises'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * @buildonspark/spark-sdk's browser build (dist/index.browser.js) bakes ~3.5 MB
 * of WebAssembly into the JS as base64 via `__toBinaryNode("<base64>")`. The
 * service worker has to parse that base64 on every cold start, and it accounts
 * for ~80% of the background bundle.
 *
 * This plugin decodes those literals into standalone .wasm files in the output
 * directory and rewrites the loader to resolve them at runtime. The SDK's
 * `__wbg_init` already calls `fetch()` when handed a URL string, so swapping
 * the base64 buffer for `chrome.runtime.getURL(...)` makes it stream the WASM
 * from a packaged file instead.
 */
export function sparkWasmExternalizePlugin(distDir) {
  return {
    name: 'spark-wasm-externalize',
    setup(build) {
      build.onLoad(
        { filter: /[\\/]@buildonspark[\\/]spark-sdk[\\/]dist[\\/]index\.browser\.js$/ },
        async (args) => {
          const source = await readFile(args.path, 'utf8')
          mkdirSync(distDir, { recursive: true })
          let extracted = 0
          const written = new Set()
          const contents = source.replace(
            /__toBinaryNode\("([A-Za-z0-9+/=]{1024,})"\)/g,
            (_match, b64, offset) => {
              const name = wasmFileName(source.slice(Math.max(0, offset - 300), offset))
              // Two modules under one name would overwrite each other and load
              // the wrong binary at runtime (0.15 renamed the primitives region).
              if (written.has(name)) {
                throw new Error(`[spark-wasm-externalize] two inlined WASM modules map to ${name}`)
              }
              written.add(name)
              writeFileSync(resolve(distDir, name), Buffer.from(b64, 'base64'))
              extracted++
              return `chrome.runtime.getURL(${JSON.stringify(name)})`
            },
          )
          if (extracted === 0) {
            console.warn(
              '[spark-wasm-externalize] no inlined WASM found in spark-sdk — ' +
                'the SDK build format may have changed; bundle will not shrink.',
            )
          }
          return { contents, loader: 'js' }
        },
      )
    },
  }
}

/** File name for an inlined module, from the SDK's `//#region src/<dir>/…wasm` marker before it. */
function wasmFileName(preceding) {
  const regions = [...preceding.matchAll(/\/\/#region src\/([\w-]+)\/[^\n]*\.wasm/g)]
  const dir = regions.at(-1)?.[1]
  if (!dir) {
    throw new Error('[spark-wasm-externalize] inlined WASM without a region marker; the SDK build format changed')
  }
  if (dir === 'spark-bindings') return 'spark-bindings-bg.wasm'
  return `spark-${dir.replace(/^spark-/, '').replace(/-bindings$/, '')}-bg.wasm`
}
