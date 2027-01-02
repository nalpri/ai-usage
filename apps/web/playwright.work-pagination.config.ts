import { defineConfig } from '@playwright/test';
import browser, { webServerOn } from './playwright.config';

const PORT = 4179;

/** Pagination journeys create more tasks than a page holds; a separate server keeps that state apart. */
export default defineConfig({
  ...browser,
  testIgnore: [],
  testMatch: 'work-pagination.spec.ts',
  use: { ...browser.use, baseURL: `http://127.0.0.1:${PORT}` },
  webServer: webServerOn(PORT),
});
