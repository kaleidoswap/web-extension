import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    name: 'unit',
    environment: 'node',
    include: ['tests/unit/**/*.test.ts'],
    globals: true,
    setupFiles: ['tests/unit/setup.ts'],
    // Retry in CI only, so a transient failure doesn't fail the pipeline while
    // a genuine failure still surfaces immediately in local runs.
    retry: process.env.CI ? 2 : 0,
    // CI runners run pure-JS crypto and cold module graphs many times slower
    // than a workstation (a 75 ms seed derivation takes over 5 s there), and a
    // hook that times out fails its whole file without a retry.
    testTimeout: process.env.CI ? 30_000 : 5_000,
    hookTimeout: process.env.CI ? 60_000 : 10_000,
    coverage: {
      // Inert unless `--coverage` is passed, so plain `test:unit` stays fast.
      provider: 'v8',
      // Count files that no test imported, so dead/untested logic shows as 0%
      // instead of silently inflating the percentage.
      all: true,
      // Scope to the unit-testable business logic. UI (`components`, `hooks`,
      // entry points) and the page-bridge (`injected`/`content`) are exercised
      // by the Playwright e2e suite, not unit tests — including them here would
      // make the ratchet meaningless.
      include: [
        'src/background/**/*.{ts,tsx}',
        'src/lib/**/*.{ts,tsx}',
        'src/protocols/**/*.{ts,tsx}',
        'src/store/**/*.{ts,tsx}',
      ],
      exclude: [
        '**/*.test.ts',
        '**/*.d.ts',
        '**/types/**',
        '**/*.types.ts',
        '**/index.ts',
      ],
      reporter: ['text-summary', 'html', 'lcov', 'cobertura', 'json-summary'],
      reportsDirectory: './coverage',
      // Ratchet from the measured baseline (2026-06-23): lines/stmts/funcs ~41%,
      // branches ~36%. Floors sit just under so coverage can only hold or climb;
      // bump these up as new tests land — never down.
      thresholds: {
        lines: 40,
        statements: 40,
        functions: 40,
        branches: 35,
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
})
