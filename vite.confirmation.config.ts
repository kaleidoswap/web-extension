import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'path'

// Plugin to transform HTML for Chrome extension compatibility
function chromeExtensionPlugin() {
  return {
    name: 'chrome-extension-plugin',
    transformIndexHtml(html: string) {
      // Strip only crossorigin. `type="module"` MUST stay: this entry builds as
      // an ES module (see output.format below) so the locale catalogs can be
      // lazy chunks, and a module served without type="module" fails to parse.
      html = html.replace(/\s+crossorigin/g, '')

      // Move script tag to end of body
      const scriptMatch = html.match(/<script[^>]*src="[^"]*"[^>]*><\/script>/)
      if (scriptMatch) {
        html = html.replace(scriptMatch[0], '')
        html = html.replace('</body>', `  ${scriptMatch[0]}\n  </body>`)
      }

      return html
    }
  }
}

export default defineConfig({
  plugins: [
    react(),
    chromeExtensionPlugin(),
    // The Material Symbols woff2 used to be copied from
    // node_modules/material-symbols here. We now ship a subset
    // (`src/assets/material-symbols-outlined-subset.woff2`) imported
    // directly by the shared `src/index.css`; Vite bundles it
    // automatically. See scripts/subset-material-symbols.mjs.
  ],
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: {
      '@': resolve(__dirname, './src'),
      'events': 'events'
    }
  },
  base: '',
  optimizeDeps: {
    include: ['events']
  },
  build: {
    outDir: 'dist',
    emptyOutDir: false, // Critical: don't wipe popup.js / background.js
    minify: 'esbuild',
    sourcemap: 'hidden',
    cssCodeSplit: false,
    chunkSizeWarningLimit: 1000,
    commonjsOptions: {
      include: [/events/, /node_modules/]
    },
    rollupOptions: {
      onwarn(warning, warn) {
        // Suppress eval warnings from third-party node_modules (e.g. tseep)
        if (warning.code === 'EVAL' && warning.id?.includes('node_modules')) return
        warn(warning)
      },
      input: {
        confirmationPopup: resolve(__dirname, 'confirmation-popup.html')
      },
      output: {
        entryFileNames: 'confirmation-popup-react.js',
        // Share the popup's eagerly imported English data. Other chunks belong
        // to this entry's separate module graph.
        manualChunks: { 'locale-en': [resolve(__dirname, 'src/i18n/locales/en.ts')] },
        chunkFileNames: ({ name }) => name === 'locale-en'
          ? 'chunks/[name]-[hash].js'
          : 'confirmation-chunks/[name]-[hash].js',
        assetFileNames: (assetInfo) => {
          if (assetInfo.name === 'index.css' || assetInfo.name === 'style.css' || assetInfo.name === 'confirmation-popup.css') {
            return 'confirmation-popup.css'
          }
          return '[name].[ext]'
        },
        // ES modules rather than a single inlined IIFE, so the lazily imported
        // translation catalogs stay out of this entry. `inlineDynamicImports`
        // (required by iife) pulled every locale back in, which is what put
        // this bundle ~120 KB over budget. MV3 extension pages support module
        // scripts — the main popup already ships as one.
        format: 'es'
      }
    }
  }
})
