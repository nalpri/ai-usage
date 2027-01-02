import { parseWorkRoutingContext } from '@ai-usage/web-contract/work-routing';
import { ask } from './api';
import { expect, test } from './browser-test';
import { waitForJoinedRoot } from './work-page';

/**
 * The Codex that is installed on the host, with the account that it is signed in to. That account may pay with credits, so
 * the engine has to refuse the review before it begins. This runs only when a person names that Codex:
 *
 * `AI_USAGE_NATIVE_CODEX_BINARY`, `AI_USAGE_NATIVE_CODEX_HOME`, `AI_USAGE_NATIVE_CODEX_MODEL`, `AI_USAGE_NATIVE_CODEX_EFFORT`
 */
test.use({ profile: 'native-codex' });

test('the installed Codex makes no review while its account may pay with credits', async ({
  machine,
  page,
  request,
}, testInfo) => {
  let fingerprint: string | null = null;
  await expect
    .poll(
      async () => {
        const response = await ask(request, 'workRouting/context', {});
        const context = parseWorkRoutingContext(JSON.parse(await response.text()));
        const native = context.executorObservations.find((entry) => entry.harness === 'codex');
        fingerprint = native?.accountFingerprint ?? null;
        return native?.authMethod === 'chatgpt' && fingerprint !== null;
      },
      { timeout: 60_000 },
    )
    .toBe(true);
  // Only the engine can tell which account it is, and the settings have to name it.
  await machine.declareNativeCodex(fingerprint ?? '');
  await waitForJoinedRoot(request, 'local_fixture-blocked-root');
  await page.goto('/work/sessions?root=local_fixture-blocked-root');
  await expect(page.locator('main[data-work-hydrated="true"]')).toBeVisible();
  const aside = page.locator('[data-work-aside]');
  const refused = aside.locator('[data-work-attempt-state="failed"]');
  await aside.getByRole('button', { name: 'Qualify now with the engine' }).click();
  await expect(aside.getByRole('button', { name: 'Start read-only review (Codex)' })).toBeVisible({ timeout: 45_000 });
  await aside.getByRole('button', { name: 'Start read-only review (Codex)' }).click();
  await expect(refused).toContainText('Codex credits are enabled or unknown', { timeout: 45_000 });
  await expect(refused).toContainText('review was not generated');
  await expect(refused).toContainText('not reported yet');
  await refused.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('native-credit-refusal-desktop.png') });
  const methods = (await machine.codexRequests()).map((asked) => asked.method);
  expect(methods).toContain('account/read');
  expect(methods).toContain('account/rateLimits/read');
  expect(methods).not.toContain('thread/start');
  expect(methods).not.toContain('turn/start');
  await page.reload();
  await expect(refused).toContainText('review was not generated');
});
