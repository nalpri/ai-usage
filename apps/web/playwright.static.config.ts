import { defineConfig, devices } from '@playwright/test';

/** The static pages, served by the Rust web server of the candidate that AI_USAGE_STATIC_E2E_CANDIDATE names. */

/** The store is written and a program starts. A longer wait is a hang, not a slow start. */
const START_TIMEOUT_MS = 20_000;

const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;

export default defineConfig({
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? 'github' : 'line',
  fullyParallel: true,
  testDir: './static-app/e2e',
  timeout: 60_000,
  use: {
    baseURL: 'http://127.0.0.1:4185',
    ...devices['Desktop Chrome'],
    launchOptions: executablePath ? { executablePath } : {},
    screenshot: 'only-on-failure',
    timezoneId: 'Europe/Paris',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'bun --no-env-file static-app/e2e/server.ts',
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    reuseExistingServer: false,
    timeout: START_TIMEOUT_MS,
    url: 'http://127.0.0.1:4185/quotas',
  },
});
