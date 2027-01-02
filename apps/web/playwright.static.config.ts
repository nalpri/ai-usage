import { defineConfig, devices } from '@playwright/test';

/**
 * The application, as the programs of the candidate that AI_USAGE_STATIC_E2E_CANDIDATE names. What they read was written by
 * those of AI_USAGE_STATIC_E2E_VERIFICATION, a candidate of the same sources that was made with `--verification`.
 */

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

const COLLECTED_DIRECTORY = './static-app/e2e/collected';
/** The one suite that asks the Codex of the host, which somebody has to name. It asks it for no review. */
const NATIVE_CODEX = 'codex-native.spec.ts';

const application = {
  name: APPLICATION.name,
  testDir: './static-app/e2e',
  testIgnore: 'collected/**',
};
/** The programs over histories that the engine collects. The tests of a file share a machine, and go in their order. */
const collected = {
  expect: { timeout: 20_000 },
  fullyParallel: false,
  name: 'collected',
  testDir: COLLECTED_DIRECTORY,
  testIgnore: process.env.AI_USAGE_NATIVE_CODEX_BINARY ? [] : [NATIVE_CODEX],
  timeout: 180_000,
};
/** Scrolls through 5,000 Sessions and tells what it measured. Its figures are worth something when it runs alone. */
const benchmark = { ...collected, name: 'benchmark', testIgnore: [], testMatch: '*.benchmark.ts' };
/** What the demo of every build is held to. */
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
  projects: [application, collected, benchmark, demo],
  timeout: 60_000,
  use: {
    baseURL: APPLICATION.baseURL,
    ...devices['Desktop Chrome'],
    launchOptions: {
      // The suites of large histories read how much memory a page takes.
      args: ['--enable-precise-memory-info'],
      ...(executablePath ? { executablePath } : {}),
    },
    screenshot: 'only-on-failure',
    timezoneId: 'Europe/Paris',
    trace: 'retain-on-failure',
  },
  webServer: [serverAt(`${APPLICATION.baseURL}/quotas`), serverAt(`${DEMO.baseURL}/`, '--demo')],
});
