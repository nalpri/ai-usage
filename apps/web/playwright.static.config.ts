import { defineConfig, devices } from '@playwright/test';
import { IS_CURRENT_APPLICATION } from './static-app/e2e/web-program';

/** The static pages, served by the Rust web server of the candidate that AI_USAGE_STATIC_E2E_CANDIDATE names. */

/** The store is written and a program starts. A longer wait is a hang, not a slow start. */
const START_TIMEOUT_MS = 20_000;

const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;

const serverAt = (url: string, ...options: readonly string[]) => ({
  command: ['bun --no-env-file static-app/e2e/server.ts', ...options].join(' '),
  gracefulShutdown: { signal: 'SIGTERM' as const, timeout: 5000 },
  reuseExistingServer: false,
  timeout: START_TIMEOUT_MS,
  url,
});

const APPLICATION = { baseURL: 'http://127.0.0.1:4185', name: 'application' };
const DEMO = { baseURL: 'http://127.0.0.1:4186', name: 'demo' };

const application = {
  name: APPLICATION.name,
  testDir: './static-app/e2e',
  // The build of the application in use has no demo to start, here and below.
  testIgnore: IS_CURRENT_APPLICATION ? ['demo.spec.ts'] : [],
};
/** What the demo of the application in use is held to, as it stands there. */
const demo = {
  name: DEMO.name,
  testDir: './e2e',
  testMatch: ['demo-isolation.spec.ts', 'demo-period-comparison.spec.ts'],
  use: { baseURL: DEMO.baseURL },
};

export default defineConfig({
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? 'github' : 'line',
  fullyParallel: true,
  projects: [application, ...(IS_CURRENT_APPLICATION ? [] : [demo])],
  timeout: 60_000,
  use: {
    baseURL: APPLICATION.baseURL,
    ...devices['Desktop Chrome'],
    launchOptions: executablePath ? { executablePath } : {},
    screenshot: 'only-on-failure',
    timezoneId: 'Europe/Paris',
    trace: 'retain-on-failure',
  },
  webServer: [
    serverAt(`${APPLICATION.baseURL}/quotas`),
    ...(IS_CURRENT_APPLICATION ? [] : [serverAt(`${DEMO.baseURL}/`, '--demo')]),
  ],
});
