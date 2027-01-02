import { defineConfig, devices } from '@playwright/test';

/** Most of it builds the pages: those of the tests, and those of the demo, which some specs ask for. */
const WEB_SERVER_START_TIMEOUT_MS = 240_000;

const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;

/** Builds the static pages, then gives them with an API of made-up data (`e2e/web-server.ts`). */
export const webServerOn = (port: number) => ({
  command: [
    'bun --no-env-file static-app/build.ts --e2e',
    'bun --no-env-file static-app/build.ts --demo',
    `exec bun --no-env-file e2e/web-server.ts --port ${port}`,
  ].join(' && '),
  env: { TZ: 'UTC' },
  gracefulShutdown: { signal: 'SIGTERM', timeout: 8000 } as const,
  reuseExistingServer: false,
  // Playwright discards stdout by default, and that is where a build says what it did.
  stdout: 'pipe' as const,
  timeout: WEB_SERVER_START_TIMEOUT_MS,
  // The server says this when it has its port. An address could be answered by a server of another checkout.
  wait: { stdout: new RegExp(`on http://127\\.0\\.0\\.1:${port}/`, 'u') },
});

export default defineConfig({
  expect: { timeout: 5000 },
  fullyParallel: true,
  reporter: process.env.CI ? 'github' : 'line',
  testDir: './e2e',
  testIgnore: [
    'demo-isolation.spec.ts',
    'demo-period-comparison.spec.ts',
    // Needs the supervised engine and the disposable home of e2e/production-server.ts.
    'manage-production.spec.ts',
    'production-report.spec.ts',
    'work-attempt-production.spec.ts',
    'work-codex-production.spec.ts',
    'work-codex-native.spec.ts',
    'work-production.spec.ts',
    'work-threads-production.spec.ts',
    // Runs on its own server (playwright.work-pagination.config.ts): its tasks would push
    // other specs' seeded tasks off the first page of the shared synthetic store.
    'work-pagination.spec.ts',
  ],
  use: {
    baseURL: 'http://127.0.0.1:4174',
    ...devices['Desktop Chrome'],
    launchOptions: executablePath ? { executablePath } : {},
    screenshot: 'only-on-failure',
    timezoneId: 'UTC',
    trace: 'retain-on-failure',
  },
  webServer: webServerOn(4174),
  workers: process.env.CI ? 2 : 4,
});
