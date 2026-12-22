/**
 * Custom esbuild script for background and content scripts
 * Handles Node.js polyfills for browser environment
 */

import * as esbuild from "esbuild";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";
import { config as dotenv } from "dotenv";
import { loadEnv } from "vite";
import { sparkWasmExternalizePlugin } from "./scripts/esbuild-spark-wasm-plugin.mjs";
import { rgbWasmCopyPlugin } from "./scripts/esbuild-rgb-wasm-copy-plugin.mjs";
import { lwkWasmCopyPlugin } from "./scripts/esbuild-lwk-wasm-copy-plugin.mjs";
import { swapSdkWasmCopyPlugin } from "./scripts/esbuild-swap-sdk-wasm-copy-plugin.mjs";
import { barkWasmCopyPlugin } from "./scripts/esbuild-bark-wasm-copy-plugin.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Load .env file(s) so VITE_* vars are available to esbuild define below.
// Load order (later files take priority): .env → .env.development / .env.production → .env.local
const mode = process.env.NODE_ENV === "production" ? "production" : "development";
// Resolve this identity pin exactly as vite.config.ts does for the popup.
const { VITE_SIGNET_MAKER_RGB_USDT_CONTRACT_ID } = loadEnv(mode, __dirname);
if (
  VITE_SIGNET_MAKER_RGB_USDT_CONTRACT_ID?.trim() &&
  !/^rgb:[A-Za-z0-9_~]{8}(?:-[A-Za-z0-9_~]{7}){5}$/.test(
    VITE_SIGNET_MAKER_RGB_USDT_CONTRACT_ID.trim(),
  )
) {
  throw new Error("VITE_SIGNET_MAKER_RGB_USDT_CONTRACT_ID must be an RGB contract id");
}
dotenv({ path: resolve(__dirname, ".env"), override: false });
dotenv({ path: resolve(__dirname, `.env.${mode}`), override: true });
dotenv({ path: resolve(__dirname, ".env.local"), override: true });

// Mint checks trust the EVM endpoint: a production build refuses a non-https
// chain, e.g. a test chain left in .env.local. Local test chains need build:dev.
if (
  mode === "production" &&
  /"rpcUrl"\s*:\s*"(?!https:\/\/)/.test(process.env.VITE_RGB_L1_EVM_CHAINS || "")
) {
  throw new Error(
    "VITE_RGB_L1_EVM_CHAINS has a non-https rpcUrl; production builds take https only (use build:dev)",
  );
}

// Plugin to resolve Node.js built-in modules to their npm polyfills
const nodePolyfillPlugin = {
  name: "node-polyfill",
  setup(build) {
    // Resolve 'events' to the events npm package
    build.onResolve({ filter: /^events$/ }, (_args) => {
      return {
        path: resolve(__dirname, "node_modules/events/events.js"),
      };
    });
    // sodium-universal (pulled by @arkade-os/sdk via the WDK Arkade adapter)
    // requires the native 'sodium-native' addon; map it to the pure-JS
    // libsodium, which runs in the MV3 service worker.
    build.onResolve({ filter: /^sodium-native$/ }, (_args) => {
      return {
        path: resolve(__dirname, "node_modules/sodium-javascript/index.js"),
      };
    });
    // The engine (path-linked) resolves its own dynamic import of
    // '@utexo/rgb-lib-wasm' against ITS node_modules, where it isn't installed.
    // Point both the engine's and the extension's import at the extension's
    // installed copy so RGB-L1 resolves to a single bundled module.
    build.onResolve({ filter: /^@utexo\/rgb-lib-wasm$/ }, (_args) => {
      return {
        path: resolve(__dirname, "node_modules/@utexo/rgb-lib-wasm/rgb_lib_wasm_bindings.js"),
      };
    });
    // lwk_wasm is a wasm-bindgen *bundler*-target build: its entry
    // (lwk_wasm.js) does a static `import * as wasm from "./lwk_wasm_bg.wasm"`
    // that esbuild can't instantiate. Point the bare specifier at the pure-JS
    // glue (lwk_wasm_bg.js) instead; src/protocols/liquid/wasm-loader.ts
    // hand-instantiates the packaged .wasm and wires it via __wbg_set_wasm.
    // This also covers @kaleidoswap/wdk-wallet-liquid's #lwk browser binding,
    // which imports 'lwk_wasm'. Both must resolve to the SAME glue module so
    // the injected wasm instance is shared.
    build.onResolve({ filter: /^lwk_wasm$/ }, (_args) => {
      return {
        path: resolve(__dirname, "node_modules/lwk_wasm/lwk_wasm_bg.js"),
      };
    });
    // Spark's @lightsparkdev/core lazily imports graphql-ws for subscriptions
    // the wallet never opens; with splitting off that import drags in the full
    // `graphql` library. Swap in a stub (see the file for details).
    build.onResolve({ filter: /^graphql-ws$/ }, (_args) => {
      return {
        path: resolve(__dirname, "scripts/stubs/graphql-ws-stub.mjs"),
      };
    });
    // Same bundler-target story for @secondts/bark — its entry statically
    // imports the .wasm. src/protocols/bark/wasm-loader.ts hand-instantiates
    // the packaged binary and wires it into this glue.
    build.onResolve({ filter: /^@secondts\/bark$/ }, (_args) => {
      return {
        path: resolve(__dirname, "node_modules/@secondts/bark/bundler/bark_ffi_wasm_bg.js"),
      };
    });
  },
};

const sharedBuildOptions = {
  bundle: true,
  outdir: "dist",
  platform: "browser",
  target: "es2020",
  // chrome is provided by the browser; @buildonspark/spark-sdk bundles WASM inline
  // and uses gRPC-web — both work directly in ServiceWorker without an offscreen doc.
  // The engine's wdk barrel re-exports the native-RGB adapter, which the extension
  // never instantiates (RGB-L1 uses the WASM adapter). Mark its lazy module external
  // so its dead-path import doesn't fail to resolve. (@utexo/rgb-lib-wasm is NOT here
  // — RGB-L1 uses it; likewise @kaleidoswap/wdk-wallet-liquid + lwk_wasm are bundled
  // now that the Liquid account is wired via the browser (lwk_wasm) binding.)
  // Same story for Spark/Arkade: LazyProtocolAdapters ALWAYS uses the native
  // SparkAdapter/ArkadeAdapter (the WDK modules derive keys incompatibly with
  // the ecosystem wallets — see LazySparkAdapter/LazyArkadeAdapter comments),
  // so these two WDK modules are dead-path imports too.
  external: ["chrome", "@utexo/wdk-wallet-rgb", "@arkade-os/wdk", "@tetherto/wdk-wallet-spark"],
  plugins: [
    nodePolyfillPlugin,
    sparkWasmExternalizePlugin(resolve(__dirname, "dist")),
    rgbWasmCopyPlugin(resolve(__dirname, "dist")),
    lwkWasmCopyPlugin(resolve(__dirname, "dist")),
    swapSdkWasmCopyPlugin(resolve(__dirname, "dist")),
    barkWasmCopyPlugin(resolve(__dirname, "dist")),
  ],
  // Resolve configuration for Node.js built-ins
  mainFields: ["browser", "module", "main"],
  loader: {
    ".ts": "ts",
  },
  define: {
    // Vite replaces this automatically in the popup/confirmation builds;
    // raw esbuild (this file, for the background SW) does not, and
    // `platform: "browser"` means there's no runtime `process` global to
    // fall back on — an unreplaced `process.env.NODE_ENV` in bundled code
    // throws ReferenceError at first access, not just at build time.
    "process.env.NODE_ENV": JSON.stringify(mode),
    // Same value as the popup define in vite.config.ts, so SW and popup
    // diagnostics identify the same build.
    "process.env.VITE_BUILD_SHA": JSON.stringify(
      process.env.CI_COMMIT_SHORT_SHA || process.env.VITE_BUILD_SHA || "local",
    ),
    "process.env.VITE_FLASHNET_ORCHESTRA_KEY": JSON.stringify(
      process.env.VITE_FLASHNET_ORCHESTRA_KEY || "",
    ),
    "process.env.VITE_WEB3FORMS_ACCESS_KEY": JSON.stringify(
      process.env.VITE_WEB3FORMS_ACCESS_KEY || "",
    ),
    "process.env.VITE_DEFAULT_NODE_URL": JSON.stringify(process.env.VITE_DEFAULT_NODE_URL || ""),
    "process.env.VITE_DEFAULT_MAKER_URL": JSON.stringify(process.env.VITE_DEFAULT_MAKER_URL || ""),
    "process.env.VITE_MUTINYNET_MAKER_ALIASES": JSON.stringify(process.env.VITE_MUTINYNET_MAKER_ALIASES || ""),
    "process.env.VITE_SIGNET_PARTNER_API_KEY": JSON.stringify(process.env.VITE_SIGNET_PARTNER_API_KEY || ""),
    "process.env.VITE_SIGNET_MAKER_RGB_USDT_CONTRACT_ID": JSON.stringify(
      VITE_SIGNET_MAKER_RGB_USDT_CONTRACT_ID || "",
    ),
    // Build-time Liquid default-network override (testnet for integration-e2e;
    // unset -> mainnet). Inlined here so the SW's auto-connect (accounts.ts)
    // picks the same network as the popup.
    "process.env.VITE_LIQUID_DEFAULT_NETWORK": JSON.stringify(
      process.env.VITE_LIQUID_DEFAULT_NETWORK || "",
    ),
    // Build-time Spark/Arkade default-network overrides (regtest/signet for
    // integration-e2e; unset -> mainnet). Inlined here so the SW's auto-connect
    // picks the same network as the popup.
    "process.env.VITE_SPARK_DEFAULT_NETWORK": JSON.stringify(
      process.env.VITE_SPARK_DEFAULT_NETWORK || "",
    ),
    "process.env.VITE_ARKADE_DEFAULT_NETWORK": JSON.stringify(
      process.env.VITE_ARKADE_DEFAULT_NETWORK || "",
    ),
    // Build-time RGB-L1 EVM chains for BFA mints (JSON, see src/lib/config.ts).
    "process.env.VITE_RGB_L1_EVM_CHAINS": JSON.stringify(process.env.VITE_RGB_L1_EVM_CHAINS || ""),
    // QA-only mint hooks (qaRgbL1IssueNia / qaIssueAssetNia) are compiled in
    // only for non-production builds that explicitly opt in; production
    // builds always get '' so the hooks are dead-code-eliminated.
    "process.env.VITE_ENABLE_RGB_L1_QA_HOOKS": JSON.stringify(
      mode !== "production" && process.env.VITE_ENABLE_RGB_L1_QA_HOOKS === "true" ? "true" : "",
    ),
  },
  sourcemap: mode === "production" ? "linked" : true,
  minify: mode === "production",
  // Drop third-party @license / @preserve banners from prod bundles.
  legalComments: mode === "production" ? "none" : "eof",
  // Strip raw console.* / debugger statements from prod bundles.
  // Logger calls in src/lib/log.ts use console internally — those get
  // stripped too, leaving only the in-memory ring-buffer write for
  // diagnostics export.
  drop: mode === "production" ? ["console", "debugger"] : [],
  logLevel: "info",
};

// Some bundled deps reference Node's `process` at module scope, which crashes
// MV3 SW registration ("process is not defined"). Shim it before any code runs.
const PROCESS_SHIM = [
  "globalThis.process=globalThis.process||{",
  'env:{},argv:[],version:"",versions:{},platform:"browser",',
  "nextTick:(f,...a)=>queueMicrotask(()=>f(...a)),",
  'hrtime:()=>[0,0],cwd:()=>"/",',
  "stderr:{write(){}},stdout:{write(){}}};",
].join("");

const backgroundBuildOptions = {
  ...sharedBuildOptions,
  entryPoints: ["src/background-protocol.ts"],
  format: "esm",
  // No splitting so the PROCESS_SHIM banner evaluates first (static chunks
  // would run before it). The dynamic rgb-lib-wasm import stays deferred.
  splitting: false,
  entryNames: "[name]",
  banner: { js: PROCESS_SHIM },
};

const scriptBuildOptions = {
  ...sharedBuildOptions,
  entryPoints: ["src/content.ts", "src/injected.ts"],
  format: "iife",
};

try {
  await esbuild.build(backgroundBuildOptions);
  await esbuild.build(scriptBuildOptions);
  console.log("[build] Background and content scripts built successfully");
} catch (err) {
  console.error("Build failed:", err);
  process.exit(1);
}
