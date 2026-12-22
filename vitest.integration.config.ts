import { defineConfig } from "vitest/config";
import path from "path";

// Integration tests hit live services (Arkade server, delegator, indexer).
// They are NOT run by `pnpm test:unit` and are skipped unless the suite's
// required env vars are present. See tests/integration/README.md.
export default defineConfig({
  test: {
    name: "integration",
    environment: "node",
    include: ["tests/integration/**/*.int.test.ts"],
    globals: true,
    // 20 min default — comfortably covers the Arkade delegation suite's
    // 12 min poll + 2 min delegate-after window with headroom for setup.
    // Individual tests can still override via `it("...", { timeout: N }, fn)`.
    testTimeout: 20 * 60 * 1000,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
