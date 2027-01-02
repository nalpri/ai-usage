import { defineConfig } from '@playwright/test';
import { use } from './playwright.static.config';

/** Scrolls through 5,000 Sessions and tells what it measured, alone, so that no other browser is in its figures. */
export default defineConfig({
  expect: { timeout: 20_000 },
  reporter: process.env.CI ? 'github' : 'line',
  testDir: './static-app/e2e/collected',
  testMatch: '*.benchmark.ts',
  timeout: 180_000,
  use,
  workers: 1,
});
