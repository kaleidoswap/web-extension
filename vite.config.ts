import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "path";
import fs from "node:fs";
import { devMakerPermission } from "./scripts/dev-maker-permission.mjs";
import { storeVersion } from "./scripts/store-version.mjs";

// Plugin to transform HTML for Chrome extension compatibility
function chromeExtensionPlugin() {
  return {
    name: "chrome-extension-plugin",
    transformIndexHtml(html: string) {
      // Remove only crossorigin; keep type="module" for ES module dynamic imports
      html = html.replace(/\s+crossorigin/g, "");

      // Move script from head to end of body
      const scriptMatch = html.match(/<script[^>]*src="[^"]*"[^>]*><\/script>/);
      if (scriptMatch) {
        html = html.replace(scriptMatch[0], "");
        html = html.replace("</body>", `  ${scriptMatch[0]}\n  </body>`);
      }

      return html;
    },
  };
}

/**
 * host_permissions entries that only apply to non-mainnet builds. The base
 * manifest carries them so `pnpm dev` / signet testers don't have to grant
 * each one at runtime; the prod-build plugin strips them so the store-review
 * permission ask stays minimal and the mainnet attack surface stays tight.
 *
 * If you add an entry here, also add a one-liner explaining what it's for
 * — silent additions widen the surface area of the prod build by
 * default (omitting them) but a typo here = silent over-grant of a real prod host.
 */
const DEV_ONLY_HOST_PERMISSIONS: Record<string, string> = {
  "https://api.signet.kaleidoswap.com/*": "signet maker (DEFAULT_MAKER_URL fallback)",
  "https://mutinynet.arkade.sh/*": "signet Arkade server (mutinynet)",
  "https://signet.arkade.sh/*": "deprecated signet Arkade server alias",
};

function writeDistManifestPlugin(mode: string, devMakerOrigin?: string) {
  // Which store this build targets. `chrome` (default) produces a Chrome Web
  // Store package; `firefox` keeps the AMO-required `browser_specific_settings`.
  // Set via `TARGET_BROWSER=firefox pnpm build`.
  const targetBrowser = (process.env.TARGET_BROWSER || "chrome").toLowerCase();
  // Which channel this build is for. `beta` (default) produces the sideloaded
  // closed-beta zip; `store` produces a Chrome Web Store / AMO package.
  // Set via `TARGET_CHANNEL=store pnpm build`.
  //
  // The distinction exists because of `manifest.key`. A sideloaded extension's
  // ID is derived from `key` when present and from the install path otherwise,
  // and chrome.storage.local is scoped per ID — so dropping `key` from a beta
  // build gives every existing tester a NEW extension ID and an apparently
  // empty wallet. Store packages must NOT carry it (CWS/AMO assign the ID and
  // Chrome's linter warns on it), so the two channels genuinely differ.
  const targetChannel = (process.env.TARGET_CHANNEL || "beta").toLowerCase();
  const makerPermission = devMakerPermission(devMakerOrigin, mode, targetChannel);
  return {
    name: "write-dist-manifest",
    apply: "build" as const,
    closeBundle() {
      const manifestPath = resolve(__dirname, "manifest.json");
      const distManifestPath = resolve(__dirname, "dist", "manifest.json");

      const raw = fs.readFileSync(manifestPath, "utf-8");
      const manifest = JSON.parse(raw) as any;

      // When loading the extension from /dist, paths must be relative to /dist
      if (manifest?.action?.default_popup?.startsWith("dist/")) {
        manifest.action.default_popup = manifest.action.default_popup.replace(/^dist\//, "");
      }

      // The source manifest carries the public product name. Every build
      // that is not a store package is a sideloaded beta (dev builds and the
      // closed-beta zip), so mark it as such in the name testers see.
      if (targetChannel !== "store") {
        manifest.name = `${manifest.name} (Beta)`;
      }

      if (mode !== "development") {
        // `key` pins the extension ID. Strip it ONLY for store packages: CWS and
        // AMO assign and re-sign the published item's ID themselves and Chrome's
        // linter warns on a manifest `key`. Keep it for the beta channel — it is
        // the sole thing holding the ID stable across sideloaded installs, and a
        // changed ID orphans every tester's wallet (chrome.storage.local is
        // per-ID). Verified: v0.2.0-beta.5 ships `key` and resolves to
        // mmldlmkphefjjbpbajnhnkbiahiabiog; a keyless build of the same source
        // resolved to a different ID entirely.
        if (targetChannel === "store") {
          delete manifest.key;
          // Every store upload needs a higher numeric version than the last.
          manifest.version = storeVersion(manifest.version_name);
        }

        // `browser_specific_settings.gecko` is Firefox-only; Chrome surfaces it
        // as an "Unrecognized manifest key" warning during CWS review. Keep it
        // only for the Firefox/AMO target.
        if (targetBrowser !== "firefox") {
          delete manifest.browser_specific_settings;
        }
      }

      // `protocol_handlers` is only honored by Chrome Dev/Canary; on stable
      // Chrome it raises "'protocol_handlers' requires dev channel or newer"
      // and Firefox rejects non-safelisted schemes like bitcoin:/lightning:.
      // bitcoin:/lightning:/web+lightning: links are handled on every channel
      // by the content-script click interceptor (src/content.ts), so drop the
      // key from the built manifest to keep the load clean.
      delete manifest.protocol_handlers;

      if (makerPermission && !manifest.host_permissions.includes(makerPermission)) {
        manifest.host_permissions.push(makerPermission);
      }

      const isLocalhost = (h: string) => /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/)/.test(h);

      if (mode !== "development") {
        // Production: localhost is moved to optional_host_permissions so the
        // store package does not carry a broad static loopback grant. Users
        // connecting a self-hosted node trigger chrome.permissions.request()
        // on first connect (NodeConnection) which grants it once.
        // The CSP connect-src must retain explicit loopback port wildcards in
        // production because the MV3 service worker is subject to
        // extension_pages CSP — optional permissions cannot override a CSP
        // block at runtime. Chrome also accepts http://localhost/* as a
        // localhost match pattern, but we keep the optional permission shape
        // aligned with the runtime/CSP port-specific form.
        if (Array.isArray(manifest.host_permissions)) {
          const devOnly = new Set(Object.keys(DEV_ONLY_HOST_PERMISSIONS));
          manifest.host_permissions = manifest.host_permissions.filter(
            (h: string) => !isLocalhost(h) && !devOnly.has(h),
          );
        }
      } else if (Array.isArray(manifest.optional_host_permissions)) {
        // Dev: localhost is already granted statically via host_permissions,
        // so drop the loopback entries from optional_host_permissions —
        // Chrome rejects a pattern appearing in both lists.
        manifest.optional_host_permissions = manifest.optional_host_permissions.filter(
          (h: string) => !isLocalhost(h),
        );
      }

      fs.mkdirSync(resolve(__dirname, "dist"), { recursive: true });
      fs.writeFileSync(distManifestPath, JSON.stringify(manifest, null, 2));
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ command, mode }) => {
  // Vite doesn't auto-populate process.env from .env files when its config
  // runs — `loadEnv` is the supported escape hatch for `define`.
  const env = loadEnv(mode, process.cwd(), "");
  const makerPin = env.VITE_SIGNET_MAKER_RGB_USDT_CONTRACT_ID?.trim();
  if (makerPin && !/^rgb:[A-Za-z0-9_~]{8}(?:-[A-Za-z0-9_~]{7}){5}$/.test(makerPin)) {
    throw new Error("VITE_SIGNET_MAKER_RGB_USDT_CONTRACT_ID must be an RGB contract id");
  }
  return {
    plugins: [
      react(),
      chromeExtensionPlugin(),
      writeDistManifestPlugin(mode, env.DEV_MAKER_ORIGIN),
    ],
    resolve: {
      dedupe: ["react", "react-dom"],
      alias: {
        "@": resolve(__dirname, "./src"),
        events: "events", // Use events polyfill for browser
      },
    },
    base: "",
    // Dev server config to exclude CommonJS files
    server: {
      fs: {
        // Don't serve lib folder in dev mode
        deny: [".env", ".env.*", "*.crt", "*.pem", "lib/**"],
      },
    },
    optimizeDeps: {
      include: ["events"],
    },
    define: {
      // Short commit the bundle was built from, so a running extension can be
      // traced back to an exact build. `version_name` alone cannot do that —
      // every build off a branch reports the same "0.2.0". Falls back to
      // "local" outside CI.
      "process.env.VITE_BUILD_SHA": JSON.stringify(
        process.env.CI_COMMIT_SHORT_SHA || env.VITE_BUILD_SHA || "local",
      ),
      "process.env.VITE_WEB3FORMS_ACCESS_KEY": JSON.stringify(env.VITE_WEB3FORMS_ACCESS_KEY || ""),
      "process.env.VITE_DEFAULT_NODE_URL": JSON.stringify(env.VITE_DEFAULT_NODE_URL || ""),
      "process.env.VITE_DEFAULT_MAKER_URL": JSON.stringify(env.VITE_DEFAULT_MAKER_URL || ""),
      "process.env.VITE_MUTINYNET_MAKER_ALIASES": JSON.stringify(env.VITE_MUTINYNET_MAKER_ALIASES || ""),
      "process.env.VITE_SIGNET_PARTNER_API_KEY": JSON.stringify(env.VITE_SIGNET_PARTNER_API_KEY || ""),
      "process.env.VITE_SIGNET_MAKER_RGB_USDT_CONTRACT_ID": JSON.stringify(
        env.VITE_SIGNET_MAKER_RGB_USDT_CONTRACT_ID || "",
      ),
      // Build-time Liquid default-network override (testnet for integration-e2e;
      // unset -> mainnet). Must match the SW define in build-scripts.js so the
      // popup and service worker agree on the Liquid network.
      "process.env.VITE_LIQUID_DEFAULT_NETWORK": JSON.stringify(
        env.VITE_LIQUID_DEFAULT_NETWORK || "",
      ),
      // Build-time Spark/Arkade default-network overrides (regtest/signet for
      // integration-e2e; unset -> mainnet). Same pattern as Liquid above; kept
      // in step with the SW defines in build-scripts.js.
      "process.env.VITE_SPARK_DEFAULT_NETWORK": JSON.stringify(
        env.VITE_SPARK_DEFAULT_NETWORK || "",
      ),
      "process.env.VITE_ARKADE_DEFAULT_NETWORK": JSON.stringify(
        env.VITE_ARKADE_DEFAULT_NETWORK || "",
      ),
      // Build-time RGB-L1 EVM chains for BFA mints (JSON, see src/lib/config.ts).
      "process.env.VITE_RGB_L1_EVM_CHAINS": JSON.stringify(env.VITE_RGB_L1_EVM_CHAINS || ""),
      // QA-only RGB-L1 mint hooks: opt-in for non-production builds only;
      // production builds always compile the flag to '' (hooks eliminated).
      "process.env.VITE_ENABLE_RGB_L1_QA_HOOKS": JSON.stringify(
        mode !== "production" && env.VITE_ENABLE_RGB_L1_QA_HOOKS === "true" ? "true" : "",
      ),
    },
    // Gate the console/debugger drop on the build *mode*, not the command:
    // `vite build --watch` (the dev workflow, run with `--mode development`)
    // is also `command === 'build'`, and stripping console there means dev
    // logs silently vanish. Only real production builds (mode === 'production')
    // should drop them.
    esbuild: mode === "production" ? { drop: ["console", "debugger"] } : undefined,
    build: {
      outDir: "dist",
      emptyOutDir: false, // Don't empty since esbuild puts background.js there first
      minify: command === "build" ? "esbuild" : false,
      sourcemap: command === "build" ? "hidden" : true,
      cssCodeSplit: false,
      chunkSizeWarningLimit: 1000,
      reportCompressedSize: false,
      // A chrome-extension:// popup page never benefits from Vite's
      // modulepreload injection: Chrome treats the preload and the actual
      // module-graph fetch as different "worlds" for extension resources, so
      // the preloaded chunk is reported unused ("cross-world extension
      // resource mismatch") a few seconds after load. The chunk still loads
      // fine via popup.js's own static import — just without the pointless
      // early hint and its console warnings.
      modulePreload: false,
      commonjsOptions: {
        include: [/events/, /node_modules/],
      },
      rollupOptions: {
        onwarn(warning, warn) {
          // Suppress eval warnings from third-party node_modules (e.g. tseep)
          if (warning.code === "EVAL" && warning.id?.includes("node_modules")) return;
          warn(warning);
        },
        input: {
          popup: resolve(__dirname, "index.html"),
        },
        output: {
          entryFileNames: "popup.js",
          chunkFileNames: "chunks/[name]-[hash].js",
          assetFileNames: (assetInfo) => {
            if (assetInfo.name === "popup.css") {
              return "popup.css";
            }
            return "[name].[ext]";
          },
          format: "es",
          manualChunks: {
            "vendor-react": ["react", "react-dom", "react-dom/client"],
            "vendor-kaleido": ["kaleido-ui"],
            "locale-en": [resolve(__dirname, "src/i18n/locales/en.ts")],
          },
        },
      },
    },
  };
});
