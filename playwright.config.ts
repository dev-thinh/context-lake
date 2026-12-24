import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: 'tests/e2e',
  workers: 1,
  timeout: 75000,
  expect: { timeout: 12000 },
  use: {
    actionTimeout: 14000,
    channel: process.platform === 'win32' ? 'chrome' : undefined,
    trace: 'off',
    screenshot: 'off',
    viewport: { width: 1360, height: 850 },
  },
  outputDir: 'artifacts/p6/playwright',
  reporter: 'list',
})
