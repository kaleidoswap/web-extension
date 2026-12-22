import { defineConfig } from '@playwright/test';

/** Real local-service checks: no mocks or automatic skips on connection failure. */
export default defineConfig({
  testDir: './tests',
  testMatch: ['invoice-creation.spec.ts', 'node-connection.spec.ts', 'rln-assets-balance.spec.ts'],
  workers: 1,
  timeout: 30_000,
  forbidOnly: !!process.env.CI,
  reporter: [['list'], ['junit', { outputFile: 'reports/junit-services.xml' }]],
  outputDir: '.qa-state/service-results',
});
