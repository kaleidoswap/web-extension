import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright configuration for live-network integration-e2e tests.
 *
 * These drive the real extension popup (onboarding/deposit/withdraw/history)
 * against real RGB-L1 (mutinynet) and Liquid (testnet) funds via a
 * faucet-funded, single-use Alice/Bob mnemonic per run. Opt-in only
 * (RGB_L1_INTEGRATION / LIQUID_INTEGRATION env gates), excluded from the
 * default `pnpm test` and default CI pipeline — same precedent as
 * tests/integration/ (vitest) and tests/integration-e2e/README.md documents
 * how to run it. Extension must be built first: `pnpm run build`.
 */
export default defineConfig({
    testDir: './',
    testMatch: '**/*.spec.ts',

    // Real on-chain confirmations take minutes, not seconds.
    timeout: 5 * 60_000,

    forbidOnly: !!process.env.CI,
    // Two retries in CI: onboarding/RGB-L1-wasm-cold-start timing has some
    // variance (observed: a slow first Esplora full-scan hitting its 30s
    // watchdog, then an unrelated onboarding-readiness timeout on the very
    // next attempt), and a retry re-runs the whole test with fresh Alice/Bob
    // mnemonics (safe — nothing is shared state between attempts).
    retries: process.env.CI ? 2 : 0,

    // Shares a persistent Chromium profile per test the same way the default
    // extension suite does — serial execution is materially more stable.
    workers: 1,

    reporter: [
        ['html', { outputFolder: '../../playwright-report-integration-e2e', open: 'never' }],
        ['list'],
        // Use the same JUnit report directory as the default extension suite.
        ...(process.env.CI
            ? ([['junit', { outputFile: '../../reports/junit-integration-e2e.xml' }]] as const)
            : []),
    ],

    use: {
        trace: 'on-first-retry',
        screenshot: 'only-on-failure',
        video: 'retain-on-failure',
        actionTimeout: 15000,
    },

    projects: [
        {
            name: 'chromium-extension',
            use: {
                ...devices['Desktop Chrome'],
            },
        },
    ],

    outputDir: '../../test-results-integration-e2e/',
});
