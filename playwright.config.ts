import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright configuration for KaleidoSwap browser extension testing
 * 
 * Tests the extension in Chrome/Chromium with the extension loaded from the dist folder.
 * Extension must be built before running tests: `pnpm run build`
 */
export default defineConfig({
    // Test directory
    testDir: './tests',

    // Test file pattern
    testMatch: '**/*.spec.ts',

    // Live-network integration-e2e specs run under their own config
    // (tests/integration-e2e/playwright.config.ts) — never as part of the
    // default local/CI suite.
    testIgnore: [
        '**/integration-e2e/**',
        // Direct SDK checks require real RLN/maker services. Run explicitly with
        // pnpm run test:services; they are not extension UI tests.
        '**/invoice-creation.spec.ts',
        '**/node-connection.spec.ts',
        '**/rln-assets-balance.spec.ts',
    ],

    // Increase timeout for extension operations
    timeout: 30000,

    // Forbid .only() in CI
    forbidOnly: !!process.env.CI,

    // Retry failed tests in CI
    retries: process.env.CI ? 2 : 0,

    // Extension tests launch persistent Chromium profiles and have been
    // materially more stable when run serially.
    workers: 1,

    // Reporter configuration
    reporter: [
        ['html', { outputFolder: 'playwright-report', open: 'never' }],
        ['list'],
        // Write the JUnit report alongside the unit test report in CI.
        ...(process.env.CI
            ? ([['junit', { outputFile: 'reports/junit-e2e.xml' }]] as const)
            : []),
    ],

    // Shared settings for all projects
    use: {
        // Base URL for testing (not used for extension popup, but for web pages)
        baseURL: 'http://localhost:3000',

        // Collect trace on first retry
        trace: 'on-first-retry',

        // Screenshot on failure
        screenshot: 'only-on-failure',

        // Video on failure
        video: 'retain-on-failure',

        // Action timeout
        actionTimeout: 10000,
    },

    // Projects for different browser configurations
    projects: [
        {
            name: 'chromium-extension',
            use: {
                ...devices['Desktop Chrome'],
                // Extension-specific settings will be set in fixtures
            },
        },
    ],

    // Folder for test artifacts
    outputDir: 'test-results/',
});
