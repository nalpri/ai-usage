import { readFile } from 'node:fs/promises';
import { expect, test, waitForHydratedNavigation } from './browser-test';

/**
 * The address that the server gives is `http://127.0.0.1:<port>`, and a reader can open the application at `localhost` as
 * well. The server takes no form from there, so what a page sends has to name a content type that no form has, also when
 * it sends nothing else.
 */
const DOWNLOAD = '/api/manual-merge/download';
const EXPORT_FILENAME = /^ai-usage-.+\.json$/;

test('exports the current machine from a tab opened at localhost', async ({
  browserFailureGate,
  machine,
  page,
  request,
}) => {
  const origin = machine.origin.replace('127.0.0.1', 'localhost');
  const likeAForm = await request.post(`${origin}${DOWNLOAD}`, { headers: { origin } });
  expect(likeAForm.status()).toBe(403);

  await page.goto(`${origin}/sync`);
  await waitForHydratedNavigation(page);
  // Some versions of Chromium tell that a large answer with `Cache-Control: no-store` was aborted, while the page gets every
  // byte of it. The file below is whole, so the export did not fail then.
  browserFailureGate.allowRequestAbortOnce({ pathname: DOWNLOAD, resourceType: 'fetch' });
  const exportResponse = page.waitForResponse((candidate) => new URL(candidate.url()).pathname === DOWNLOAD);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export current machine', exact: true }).click();

  const response = await exportResponse;
  expect(response.request().headers()['content-type']).toBe('application/json');
  expect(response.status()).toBe(200);
  const saved = await download;
  expect(saved.suggestedFilename()).toMatch(EXPORT_FILENAME);
  const exported: unknown = JSON.parse(await readFile(await saved.path(), 'utf8'));
  expect(exported).toBeInstanceOf(Object);
  await expect(page.getByRole('status').filter({ hasText: 'Exported ai-usage-' })).toBeVisible();
});
