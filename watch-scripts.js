/**
 * Custom esbuild script for background and content scripts in WATCH mode
 * Handles Node.js polyfills for browser environment
 */

import * as esbuild from 'esbuild'
import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'
import { sparkWasmExternalizePlugin } from './scripts/esbuild-spark-wasm-plugin.mjs'
import { rgbWasmCopyPlugin } from './scripts/esbuild-rgb-wasm-copy-plugin.mjs'
import { lwkWasmCopyPlugin } from './scripts/esbuild-lwk-wasm-copy-plugin.mjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

// Plugin to resolve Node.js built-in modules to their npm polyfills
const nodePolyfillPlugin = {
    name: 'node-polyfill',
    setup(build) {
        // Resolve 'events' to the events npm package
        build.onResolve({ filter: /^events$/ }, args => {
            return {
                path: resolve(__dirname, 'node_modules/events/events.js')
            }
        })
        // sodium-universal (pulled by @arkade-os/sdk via the WDK Arkade adapter)
        // requires the native 'sodium-native' addon; map it to the pure-JS
        // libsodium, which runs in the MV3 service worker.
        build.onResolve({ filter: /^sodium-native$/ }, _args => {
            return {
                path: resolve(__dirname, 'node_modules/sodium-javascript/index.js')
            }
        })
        // The engine (path-linked) resolves its own dynamic import of
        // '@utexo/rgb-lib-wasm' against ITS node_modules, where it isn't installed.
        // Point both the engine's and the extension's import at the extension's
        // installed copy so RGB-L1 resolves to a single bundled module.
        build.onResolve({ filter: /^@utexo\/rgb-lib-wasm$/ }, _args => {
            return {
                path: resolve(__dirname, 'node_modules/@utexo/rgb-lib-wasm/rgb_lib_wasm_bindings.js')
            }
        })
        // lwk_wasm is a wasm-bindgen *bundler*-target build: its entry
        // (lwk_wasm.js) does a static `import * as wasm from "./lwk_wasm_bg.wasm"`
        // that esbuild can't instantiate. Point the bare specifier at the pure-JS
        // glue (lwk_wasm_bg.js) instead; src/protocols/liquid/wasm-loader.ts
        // hand-instantiates the packaged .wasm and wires it via __wbg_set_wasm.
        build.onResolve({ filter: /^lwk_wasm$/ }, _args => {
            return {
                path: resolve(__dirname, 'node_modules/lwk_wasm/lwk_wasm_bg.js')
            }
        })
    }
}

// Minimal browser-safe `process` shim — some bundled deps reference Node's
// `process` at module scope, which crashes the MV3 SW ("process is not defined").
const PROCESS_SHIM =
    'globalThis.process=globalThis.process||{env:{},argv:[],version:"",versions:{},platform:"browser",nextTick:(f,...a)=>queueMicrotask(()=>f(...a)),hrtime:()=>[0,0],cwd:()=>"/",stderr:{write(){}},stdout:{write(){}}};'

async function watch() {
    const ctx = await esbuild.context({
        entryPoints: [
            'src/background-protocol.ts',
            'src/content.ts',
            'src/injected.ts',
        ],
        bundle: true,
        outdir: 'dist',
        format: 'iife',
        platform: 'browser',
        target: 'es2020',
        // Mirror build-scripts.js: the engine's wdk barrel re-exports the
        // native-RGB adapter, which the extension never instantiates (RGB-L1
        // uses the WASM adapter) — mark its lazy module external so its
        // dead-path import doesn't fail to resolve.
        external: ['chrome', '@utexo/wdk-wallet-rgb'],
        banner: { js: PROCESS_SHIM },
        plugins: [
            nodePolyfillPlugin,
            sparkWasmExternalizePlugin(resolve(__dirname, 'dist')),
            rgbWasmCopyPlugin(resolve(__dirname, 'dist')),
            lwkWasmCopyPlugin(resolve(__dirname, 'dist')),
        ],
        mainFields: ['browser', 'module', 'main'],
        loader: {
            '.ts': 'ts'
        },
        // Keep runtime env parity with build-scripts.js so a watch build picks
        // up VITE_DEFAULT_MAKER_URL / node URL overrides from .env instead of
        // silently falling back to the hardcoded signet default.
        define: {
            'process.env.VITE_FLASHNET_ORCHESTRA_KEY': JSON.stringify(process.env.VITE_FLASHNET_ORCHESTRA_KEY || ''),
            'process.env.VITE_WEB3FORMS_ACCESS_KEY': JSON.stringify(process.env.VITE_WEB3FORMS_ACCESS_KEY || ''),
            'process.env.VITE_DEFAULT_NODE_URL': JSON.stringify(process.env.VITE_DEFAULT_NODE_URL || ''),
            'process.env.VITE_DEFAULT_MAKER_URL': JSON.stringify(process.env.VITE_DEFAULT_MAKER_URL || ''),
        },
        sourcemap: true, // Useful for dev
        minify: false,
        logLevel: 'info',
    })

    await ctx.watch()
    console.log('Watching scripts for changes...')
}

watch().catch((err) => {
    console.error('Watch failed:', err)
    process.exit(1)
})
