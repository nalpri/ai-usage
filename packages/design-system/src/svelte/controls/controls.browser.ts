import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { type Browser, chromium, type Locator, type Page } from 'playwright';
import { type BrowserFixtureServer, startBrowserFixtureServer } from '../browser-fixture-server';

const fixtureHtml = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><link rel="icon" href="data:," /><link rel="stylesheet" href="/packages/design-system/styled-system/styles.css"><title>D1 controls fixture</title></head>
  <body>
    <main id="app"></main>
    <script type="module" src="/d1-controls-entry.ts"></script>
  </body>
</html>`;

const fixtureEntry = `import { mount } from 'svelte';
import Fixture from '/packages/design-system/src/svelte/controls/controls.fixture.svelte';
mount(Fixture, { target: document.querySelector('#app') });
window.__d1ControlsReady = true;`;
const virtualEntryId = '\0d1-controls-entry';
const repositoryDirectory = fileURLToPath(new URL('../../../../../', import.meta.url));

const fail = (message: string): never => {
  throw new Error(`D1 browser fixture: ${message}`);
};

const assertEqual = <Value>(actual: Value, expected: Value, label: string): void => {
  if (actual !== expected) {
    fail(`${label}: expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`);
  }
};

const assertAttribute = async (locator: Locator, name: string, expected: string, label: string): Promise<void> => {
  assertEqual(await locator.getAttribute(name), expected, label);
};

const fixtureServer = (): Promise<BrowserFixtureServer> =>
  startBrowserFixtureServer({
    appType: 'custom',
    configFile: false,
    optimizeDeps: { exclude: ['svelte'], noDiscovery: true },
    plugins: [
      {
        configureServer(viteServer) {
          viteServer.middlewares.use(async (request, response, next) => {
            if (request.url !== '/d1-controls') {
              next();
              return;
            }
            try {
              const html = await viteServer.transformIndexHtml(request.url, fixtureHtml);
              response.setHeader('content-type', 'text/html; charset=utf-8');
              response.end(html);
            } catch (error) {
              next(error instanceof Error ? error : new Error('Unable to render the D1 fixture'));
            }
          });
        },
        load(id) {
          return id === virtualEntryId ? fixtureEntry : undefined;
        },
        name: 'd1-controls-fixture',
        resolveId(id) {
          return id === '/d1-controls-entry.ts' ? virtualEntryId : undefined;
        },
      },
      svelte(),
    ],
    resolve: { dedupe: ['svelte'] },
    root: repositoryDirectory,
  });

let browser: Browser | undefined;
const cleanupErrors: unknown[] = [];
const browserErrors: string[] = [];
let page: Page | undefined;
let proofError: unknown;
let server: BrowserFixtureServer | undefined;

try {
  server = await fixtureServer();
  const fixturePort = server.port;

  const systemChromium = Bun.which('google-chrome') ?? Bun.which('chromium');
  browser = await chromium.launch(
    systemChromium === null ? { headless: true } : { executablePath: systemChromium, headless: true },
  );
  page = await browser.newPage();
  page.on('console', (message) => {
    if (message.type() === 'error') {
      browserErrors.push(message.text());
    }
  });
  page.on('pageerror', (error) => browserErrors.push(error.message));
  page.on('requestfailed', (request) =>
    browserErrors.push(`${request.url()}: ${request.failure()?.errorText ?? 'failed'}`),
  );

  await page.goto(`http://127.0.0.1:${fixturePort}/d1-controls`);
  try {
    await page.waitForFunction('window.__d1ControlsReady === true', undefined, { timeout: 5000 });
  } catch {
    const body = await page.locator('body').innerText();
    fail(`fixture did not mount; browser errors=${JSON.stringify(browserErrors)}; body=${JSON.stringify(body)}`);
  }
  assertEqual(browserErrors.length, 0, 'browser console, page, and request errors after mount');

  const toggleFixture = page.getByTestId('toggle-fixture');
  const toggle = page.getByRole('button', { name: 'Toggle synthetic feature' });
  const disabledToggle = page.getByRole('button', { name: 'Disabled synthetic feature' });
  await assertAttribute(toggle, 'aria-pressed', 'false', 'toggle starts controlled and unpressed');
  await toggle.click();
  await assertAttribute(toggle, 'aria-pressed', 'true', 'toggle click updates controlled state');
  await assertAttribute(toggleFixture, 'data-changes', '1', 'toggle click invokes pressed callback once');
  await assertAttribute(toggleFixture, 'data-order', 'click,pressed,', 'toggle click ordering');
  await toggle.press('Space');
  await assertAttribute(toggle, 'aria-pressed', 'false', 'Space updates controlled state');
  await assertAttribute(toggleFixture, 'data-changes', '2', 'Space invokes pressed callback once');
  await toggle.press('Enter');
  await assertAttribute(toggle, 'aria-pressed', 'true', 'Enter updates controlled state');
  await assertAttribute(toggleFixture, 'data-changes', '3', 'Enter invokes pressed callback once');
  await page.getByRole('button', { name: 'Reset synthetic toggle' }).click();
  await assertAttribute(toggle, 'aria-pressed', 'false', 'external controlled state updates the mounted toggle');
  await assertAttribute(toggleFixture, 'data-changes', '3', 'external controlled state emits no callback');
  await disabledToggle.click({ force: true });
  await disabledToggle.press('Space');
  await assertAttribute(disabledToggle, 'aria-pressed', 'false', 'disabled toggle remains unpressed');
  await assertAttribute(toggleFixture, 'data-changes', '3', 'disabled toggle emits no change');

  const badge = page.getByRole('button', { name: 'Filter by Claude Code' });
  const badgeState = page.getByTestId('badge-state');
  await badge.click();
  await assertAttribute(badge, 'aria-pressed', 'true', 'badge click updates pressed state');
  await assertAttribute(badgeState, 'data-changes', '1', 'badge click invokes callback once');
  await assertAttribute(badgeState, 'data-parent-clicks', '0', 'badge click stops parent propagation');
  await badge.press('Enter');
  await assertAttribute(badge, 'aria-pressed', 'false', 'badge Enter updates pressed state');
  await assertAttribute(badgeState, 'data-changes', '2', 'badge Enter invokes callback once');
  await assertAttribute(badgeState, 'data-parent-clicks', '0', 'badge keyboard activation stops propagation');
  assertEqual(
    await page.getByText('Unknown Agent', { exact: true }).evaluate((element) => element.tagName),
    'SPAN',
    'passive badge element',
  );

  const checkboxFixture = page.getByTestId('checkbox-fixture');
  const checkbox = page.getByRole('checkbox', { exact: true, name: 'Synthetic checkbox' });
  assertEqual(await checkbox.isChecked(), true, 'checkbox starts controlled and checked');
  await checkbox.press('Space');
  assertEqual(await checkbox.isChecked(), false, 'checkbox Space updates controlled state');
  await assertAttribute(checkboxFixture, 'data-changes', '1', 'checkbox callback fires exactly once');
  const disabledCheckbox = page.getByRole('checkbox', { name: 'Disabled synthetic checkbox' });
  assertEqual(await disabledCheckbox.isDisabled(), true, 'disabled checkbox exposes native disabled state');
  await disabledCheckbox.evaluate((element) => {
    if (!(element instanceof HTMLInputElement)) {
      throw new Error('Disabled checkbox fixture did not render an input');
    }
    element.click();
    element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: ' ' }));
  });
  assertEqual(await disabledCheckbox.isChecked(), false, 'disabled checkbox remains unchecked');
  await assertAttribute(checkboxFixture, 'data-disabled-changes', '0', 'disabled checkbox emits no change');

  const segmentFixture = page.getByTestId('segment-fixture');
  assertEqual(await segmentFixture.locator('[title="Alpha: 1"]').count(), 1, 'positive segment is rendered');
  assertEqual(await segmentFixture.locator('.segment-hidden').count(), 0, 'non-positive segment is omitted');
  assertEqual(
    await segmentFixture.getByRole('img', { name: 'Empty proportions' }).locator('div').count(),
    0,
    'empty segment bar has no parts',
  );

  const metricFixture = page.getByTestId('metric-fixture');
  assertEqual(await metricFixture.getByText('Down 2%').count(), 1, 'metric comparison is rendered');
  await assertAttribute(metricFixture.locator('span'), 'aria-hidden', 'true', 'metric arrow is hidden from AT');

  const autoHide = page.getByTestId('notice-auto-hide');
  const passiveStatus = autoHide.getByRole('status');
  const reportPassive = autoHide.getByRole('button', { name: 'Report synthetic refresh' });
  const PASSIVE_MESSAGE = 'Synthetic refresh finished.';
  for (const round of ['first', 'second']) {
    await reportPassive.click();
    assertEqual(await passiveStatus.textContent(), PASSIVE_MESSAGE, `${round} report shows the passive notice`);
    assertEqual(await passiveStatus.isVisible(), true, `${round} passive notice is visible`);
    assertEqual(
      await passiveStatus.evaluate((element) => getComputedStyle(element).pointerEvents),
      'none',
      `${round} floating notice without an action lets pointers through`,
    );
    await passiveStatus.filter({ hasText: PASSIVE_MESSAGE }).waitFor({ state: 'detached', timeout: 2000 });
    assertEqual(await passiveStatus.textContent(), '', `${round} passive notice hid by itself`);
    assertEqual(await passiveStatus.count(), 1, `${round} hidden notice keeps its live container mounted`);
  }

  const emptyFloating = page.getByTestId('notice-floating-empty');
  for (const role of ['status', 'alert'] as const) {
    const box = await emptyFloating.getByRole(role).evaluate((element) => {
      const styles = getComputedStyle(element);
      const bounds = element.getBoundingClientRect();
      return {
        area: bounds.width * bounds.height,
        border: styles.borderTopWidth,
        padding: styles.paddingTop,
        shadow: styles.boxShadow,
      };
    });
    assertEqual(
      JSON.stringify(box),
      JSON.stringify({ area: 0, border: '0px', padding: '0px', shadow: 'none' }),
      `empty floating ${role} container draws no box`,
    );
  }

  const controlled = page.getByTestId('notice-controls');
  const undo = controlled.getByRole('button', { name: 'Undo synthetic change' });
  const dismiss = controlled.getByRole('button', { name: 'Dismiss notification' });
  for (const [label, button] of [
    ['action', undo],
    ['dismiss', dismiss],
  ] as const) {
    const bounds = await button.boundingBox();
    assertEqual(
      bounds !== null && bounds.width >= 24 && bounds.height >= 24,
      true,
      `${label} button measures at least 24 x 24 px (got ${JSON.stringify(bounds)})`,
    );
  }
  await undo.click();
  await dismiss.click();
  await assertAttribute(controlled, 'data-actions', '1', 'notice action runs once');
  await assertAttribute(controlled, 'data-dismissals', '1', 'notice dismiss runs once');
  // Page time from here on is the test's: both notices report again on it, so any clock either keeps
  // runs on it. A minute later the auto-hiding notice is gone and the one with an action is still shown.
  await page.clock.install();
  await controlled.getByRole('button', { name: 'Report synthetic change again' }).click();
  await reportPassive.click();
  assertEqual(await passiveStatus.textContent(), PASSIVE_MESSAGE, 'auto-hiding notice is shown on the paused clock');
  assertEqual(
    await controlled.getByRole('status').textContent(),
    'Synthetic change made.',
    'the notice with an action is shown again on the paused clock',
  );
  await page.clock.runFor(60_000);
  await passiveStatus.filter({ hasText: PASSIVE_MESSAGE }).waitFor({ state: 'detached', timeout: 2000 });
  assertEqual(
    await controlled.getByRole('status').textContent(),
    'Synthetic change made.',
    'a notice with an action does not hide by itself once the clock passed the auto-hide delay',
  );
  assertEqual(browserErrors.length, 0, 'browser console, page, and request errors after interactions');
} catch (error) {
  proofError = error;
} finally {
  const cleanupTasks: (() => Promise<unknown>)[] = [];
  if (page !== undefined) {
    cleanupTasks.push(() => page?.close() ?? Promise.resolve());
  }
  if (browser !== undefined) {
    cleanupTasks.push(() => browser?.close() ?? Promise.resolve());
  }
  if (server !== undefined) {
    cleanupTasks.push(() => server?.close() ?? Promise.resolve());
  }
  for (const task of cleanupTasks) {
    const [cleanupResult] = await Promise.allSettled([task()]);
    if (cleanupResult?.status === 'rejected') {
      cleanupErrors.push(cleanupResult.reason);
    }
  }
}

if (proofError !== undefined || cleanupErrors.length > 0) {
  throw new AggregateError(
    proofError === undefined ? cleanupErrors : [proofError, ...cleanupErrors],
    'D1 browser proof or cleanup failed',
  );
}

console.log(
  'D1 browser fixture passed: click/keyboard ordering, propagation, controlled state, semantics, notices, and cleanup.',
);
