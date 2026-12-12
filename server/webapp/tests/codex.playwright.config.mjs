import { defineConfig } from '@playwright/test';

// Test-only config: keep Node unit files out of Playwright discovery, and keep
// runner artifacts outside the source tree. No deployment server is started.
export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.mjs',
  fullyParallel: false,
  retries: 0,
  workers: 2,
  outputDir: process.env.QF_TEST_OUTPUT || '/tmp/qfr-codex-playwright-results',
  use: { headless: true },
});
