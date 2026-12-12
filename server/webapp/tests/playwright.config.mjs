import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.mjs',
  use: { channel: process.env.QF_BROWSER_CHANNEL || undefined },
});
