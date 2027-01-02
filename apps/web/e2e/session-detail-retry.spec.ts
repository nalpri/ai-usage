import { expect, openHydratedReport, test } from './browser-test';
import { builtModuleRoute } from './built-module';

/** Each of the three imports asks for the file. A built page asks once more before the first, by `modulepreload`. */
const MOST_REQUESTS = 4;

test('failed drawer chunk retries retain keyboard focus and announce each failure', async ({
  page,
  browserFailureGate,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await openHydratedReport(page);
  const allowances = new Map<string, () => void>();
  const drawer = await builtModuleRoute('src/lib/features/sessions/detail/session-detail-members-query-slot.svelte');
  await page.route(drawer, async (route) => {
    const url = route.request().url();
    if (!allowances.has(url)) {
      allowances.set(url, browserFailureGate.allowScriptResponses({ url, status: 503, maximum: MOST_REQUESTS }));
    }
    await route.fulfill({ status: 503, contentType: 'text/javascript', body: '' });
  });
  try {
    await page.addScriptTag({ type: 'module', url: '/_app/tests/session-detail.js' });
    const retry = page.getByRole('button', { name: 'Retry session details', exact: true });
    await expect(retry).toBeVisible();
    const original = await retry.elementHandle();
    await retry.focus();
    for (const attempt of [1, 2]) {
      await page.keyboard.press('Enter');
      await expect(retry).toBeFocused();
      expect(await original?.evaluate((element) => element.isConnected)).toBe(true);
      await expect(page.getByRole('status')).toHaveText(`Session details retry ${attempt} failed. Try again.`);
      await expect(retry).toBeFocused();
      expect(await original?.evaluate((element) => element.isConnected)).toBe(true);
      await expect(retry).toHaveAttribute('aria-disabled', 'false');
    }
  } finally {
    for (const verify of allowances.values()) {
      verify();
    }
  }
});
