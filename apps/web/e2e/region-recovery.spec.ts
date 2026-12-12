import type { Page } from '@playwright/test';
import { expect, test, waitForHydratedNavigation, waitForHydratedReport } from './browser-test';
import { encodeRpcResponseBody } from './rpc-test-transport';
import { afterAnimationFrame } from './session-scroll-driver';
import { settleAnimations } from './settle-animations';

// Decision 2026-12-08: the Work threads lanes header shares the workspace header, ambient
// atmosphere included (as /work/sessions already did); report progress stays absent.
test('the Work threads route keeps the ambient header but no report progress', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/work');
  await expect(page.locator('main[data-work-hydrated="true"]')).toBeVisible();
  const motion = await page.evaluate(() =>
    document
      .getAnimations()
      .filter((animation) => animation.effect?.getTiming().iterations === Number.POSITIVE_INFINITY)
      .map((animation) => (animation instanceof CSSAnimation ? animation.animationName : 'not-css')),
  );
  expect(motion.some((name) => name.includes('drift'))).toBe(true);
  await expect(page.locator('[data-workspace-header]')).toHaveCount(1);
  await expect(page.locator('[data-report-progress]')).toHaveCount(0);
  await settleAnimations(page);
});

interface RecoveryFixtureOptions {
  readonly holdRetry?: boolean;
  readonly initialFailure: boolean;
}

/** Mounts the isolated RecoverableRegion fixture; its controls live at `globalThis.__regionFixture`. */
const installRecoveryFixture = async (page: Page, options: RecoveryFixtureOptions): Promise<void> => {
  await page.goto('/');
  await waitForHydratedReport(page);
  await page.evaluate(async ({ holdRetry, initialFailure }) => {
    const errors: string[] = [];
    Reflect.set(globalThis, '__regionErrors', errors);
    globalThis.reportError = (cause: unknown) => {
      errors.push(cause instanceof Error ? cause.message : String(cause));
    };
    const url = '/src/lib/features/shell/region-recovery.browser-fixture.ts';
    const loaded: unknown = await import(url);
    if (
      !(
        loaded &&
        typeof loaded === 'object' &&
        'installFixture' in loaded &&
        typeof loaded.installFixture === 'function'
      )
    ) {
      throw new Error('Recovery fixture did not load');
    }
    const target = document.createElement('div');
    const shell = document.querySelector('[data-app-shell-content]');
    if (!shell) {
      throw new Error('Application shell is missing');
    }
    shell.append(target);
    Reflect.set(globalThis, '__regionFixture', loaded.installFixture(target, initialFailure, { holdRetry }));
  }, options);
};

const fixtureControl = async (
  page: Page,
  control: 'breakRegion' | 'releaseRetry' | 'releaseRetryFailing',
): Promise<void> => {
  await page.evaluate((name) => {
    const controls: unknown = Reflect.get(globalThis, '__regionFixture');
    if (!(controls && typeof controls === 'object' && name in controls)) {
      throw new Error(`Recovery fixture control ${name} is missing`);
    }
    const invoke = Reflect.get(controls, name);
    if (typeof invoke !== 'function') {
      throw new Error(`Recovery fixture control ${name} is not callable`);
    }
    invoke();
  }, control);
};

const activeElementIsBody = (page: Page): Promise<boolean> =>
  page.evaluate(() => document.activeElement === document.body);

test('a throwing region reports its defect, preserves siblings, and resets after its own refetch', async ({ page }) => {
  await installRecoveryFixture(page, { initialFailure: false });
  const fixture = page.locator('[data-recovery-fixture]');
  const status = fixture.locator('[data-region-container] > [role="status"]');
  await expect(status).toHaveText('');
  await fixture.getByRole('button', { name: 'Break region', exact: true }).click();
  await expect(fixture.locator('[data-region-unavailable]').getByText('Fixture panel is unavailable.')).toBeVisible();
  await expect(fixture.getByText('Independent sibling remains usable')).toBeVisible();
  await expect(fixture.getByRole('button', { name: 'Retry', exact: true })).toBeFocused();
  await expect(status).toHaveText('Fixture panel is unavailable.');
  await fixture.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(fixture.getByText('Region recovered')).toBeVisible();
  await expect(fixture.locator('[data-region-refetches]')).toHaveText('1');
  await expect(fixture.locator('[data-region-container]')).toBeFocused();
  expect(await page.evaluate(() => Reflect.get(globalThis, '__regionErrors'))).toEqual([
    'Expected region render failure',
  ]);
  await expect(page.locator('[data-report-overview]')).toBeVisible();
});

test('a recovered region does not steal focus the reader moved elsewhere while the retry was pending', async ({
  page,
}) => {
  await installRecoveryFixture(page, { holdRetry: true, initialFailure: true });
  const fixture = page.locator('[data-recovery-fixture]');
  const retry = fixture.getByRole('button', { name: 'Retry', exact: true });
  const filter = fixture.locator('[data-sibling-filter]');
  await expect(retry).toBeVisible();
  await retry.click();
  await expect(fixture.getByRole('button', { name: 'Retrying…', exact: true })).toBeDisabled();
  await filter.focus();
  await expect(filter).toBeFocused();
  await fixtureControl(page, 'releaseRetry');
  await expect(fixture.getByText('Region recovered')).toBeVisible();
  await expect(fixture.locator('[data-region-container] > [role="status"]')).toHaveText('Fixture panel recovered.');
  await expect(fixture.locator('[data-region-refetches]')).toHaveText('1');
  await expect(filter).toBeFocused();
  await expect(fixture.locator('[data-region-container]')).not.toBeFocused();
});

test('a retry whose re-render fails again keeps focus on the new Retry', async ({ page }) => {
  await installRecoveryFixture(page, { holdRetry: true, initialFailure: true });
  const fixture = page.locator('[data-recovery-fixture]');
  const status = fixture.locator('[data-region-container] > [role="status"]');
  const retry = fixture.getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toBeVisible();
  await retry.click();
  const pending = fixture.getByRole('button', { name: 'Retrying…', exact: true });
  await expect(pending).toBeDisabled();
  // Pending must not drop keyboard focus: a native `disabled` button hands focus to the body.
  await expect(pending).toBeFocused();
  await fixtureControl(page, 'releaseRetryFailing');
  await expect(retry).toBeVisible();
  await expect(fixture.locator('[data-region-refetches]')).toHaveText('1');
  await expect(retry).toBeFocused();
  await expect(status).toHaveText('Fixture panel is unavailable.');
  expect(await page.evaluate(() => Reflect.get(globalThis, '__regionErrors'))).toEqual([
    'Expected region render failure',
    'Expected region render failure',
  ]);
});

test('a region whose focus left to nothing does not pull focus onto Retry when it later fails', async ({ page }) => {
  await installRecoveryFixture(page, { initialFailure: false });
  const fixture = page.locator('[data-recovery-fixture]');
  const inside = fixture.getByRole('button', { name: 'Break region', exact: true });
  await inside.focus();
  await expect(inside).toBeFocused();
  // Clicking non-focusable text moves focus to the body: focusout fires with no relatedTarget.
  await fixture.getByText('Independent sibling remains usable').click();
  await expect.poll(() => activeElementIsBody(page)).toBe(true);
  await fixtureControl(page, 'breakRegion');
  const retry = fixture.getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toBeVisible();
  await expect(fixture.getByText('Fixture panel is unavailable.').first()).toBeVisible();
  await expect(retry).not.toBeFocused();
  expect(await activeElementIsBody(page)).toBe(true);
  expect(await page.evaluate(() => Reflect.get(globalThis, '__regionErrors'))).toEqual([
    'Expected region render failure',
  ]);
});

test('a repeat route failure is reported without reloading or leaving Retry stuck', async ({ context, page }) => {
  await context.setExtraHTTPHeaders({ 'x-ai-usage-sveltekit-error': 'always' });
  await page.goto('/');
  await waitForHydratedNavigation(page);
  await expect(page.locator('[data-error-route][data-hydrated="true"]')).toBeVisible();
  await page.evaluate(() => Reflect.set(globalThis, '__repeatRetryDocument', 'retained'));
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByText('Retry failed. Try again.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeEnabled();
  expect(await page.evaluate(() => Reflect.get(globalThis, '__repeatRetryDocument'))).toBe('retained');
});

test('optional quota failure preserves a 200 document and exposes a local client retry', async ({ context, page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await context.setExtraHTTPHeaders({ 'x-ai-usage-sveltekit-quota-error': 'once' });
  const response = await page.goto('/');
  expect(response?.status()).toBe(200);
  await waitForHydratedReport(page);
  const unavailable = page.getByRole('region', { name: 'Provider quota', exact: true });
  await expect(unavailable.getByText('Provider quota is unavailable.')).toBeVisible();
  await page.evaluate(() => Reflect.set(globalThis, '__quotaRetryDocument', 'retained'));
  await unavailable.getByRole('button', { name: 'Provider quota unavailable. Retry', exact: true }).click();
  await expect(unavailable).toHaveCount(0);
  await expect(page.locator('[data-report-overview]')).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(globalThis, '__quotaRetryDocument'))).toBe('retained');
});

/**
 * Fails one browser read the way its procedure reports an outage, marked as intended for the browser
 * failure gate, until `release` is called. The SPA navigation below makes the page read in the browser.
 * `holdFailures` keeps the next failures unanswered until the function it returns is called.
 */
const failRpcReadUntilReleased = async (page: Page, rpcPath: string) => {
  let failing = true;
  let failures = 0;
  let held: Promise<void> | null = null;
  await page.route(
    (url) => url.pathname === rpcPath,
    async (route) => {
      if (!failing) {
        await route.fallback();
        return;
      }
      failures += 1;
      if (held) {
        await held;
      }
      await route.fulfill({
        body: encodeRpcResponseBody({
          code: 'Unavailable',
          data: {},
          defined: true,
          message: 'Temporarily unavailable.',
          status: 503,
        }),
        contentType: 'application/json',
        headers: { 'x-ai-usage-expected-error': 'shell-route' },
        status: 503,
      });
    },
  );
  return {
    failures: () => failures,
    holdFailures: () => {
      const gate = Promise.withResolvers<void>();
      held = gate.promise;
      return () => {
        held = null;
        gate.resolve();
      };
    },
    release: () => {
      failing = false;
    },
  };
};

const navigateInDocument = async (page: Page, linkName: string): Promise<void> => {
  await page.goto('/sources');
  await waitForHydratedNavigation(page);
  await page.locator('[data-app-navigation="desktop"]').getByRole('link', { name: linkName, exact: true }).click();
};

for (const surface of [
  {
    label: 'Skills',
    link: 'Skills',
    loaded: '[data-skills-workspace]',
    read: 'snapshot',
    rpcPath: '/rpc/skills/snapshot',
  },
  {
    label: 'Skills',
    link: 'Skills',
    loaded: '[data-skills-workspace]',
    read: 'project inventories',
    rpcPath: '/rpc/skills/projectInventories',
  },
  { label: 'Machine fleet', link: 'Sync', loaded: '#machine-fleet-title', read: 'fleet', rpcPath: '/rpc/sync/fleet' },
]) {
  test(`K37: ${surface.label} offers a Retry that reaches the server after a failed ${surface.read} read`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    const outage = await failRpcReadUntilReleased(page, surface.rpcPath);
    await navigateInDocument(page, surface.link);
    const unavailable = page.getByRole('region', { name: surface.label, exact: true });
    await expect(unavailable.getByText(`${surface.label} is unavailable.`)).toBeVisible();
    // The page enables its queries one frame after it mounts, and an errored read without data is asked
    // again then. Let that request fail too before the outage ends, so only Retry can recover the page.
    await afterAnimationFrame(page);
    await afterAnimationFrame(page);
    await expect(unavailable.getByText(`${surface.label} is unavailable.`)).toBeVisible();
    const failedReads = outage.failures();
    expect(failedReads).toBeGreaterThan(0);

    outage.release();
    await unavailable.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.locator(surface.loaded).first()).toBeVisible();
    await expect(page.locator('[data-region-unavailable]')).toHaveCount(0);
  });
}

for (const surface of [
  { label: 'Skills', link: 'Skills', rpcPath: '/rpc/skills/snapshot' },
  { label: 'Machine fleet', link: 'Sync', rpcPath: '/rpc/sync/fleet' },
]) {
  test(`K37: a ${surface.label} Retry that fails again keeps its region, its focus and says the retry failed`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    const outage = await failRpcReadUntilReleased(page, surface.rpcPath);
    await navigateInDocument(page, surface.link);
    const unavailable = page.getByRole('region', { name: surface.label, exact: true });
    await expect(unavailable.getByText(`${surface.label} is unavailable.`)).toBeVisible();
    await afterAnimationFrame(page);
    await afterAnimationFrame(page);
    await expect(unavailable.getByText(`${surface.label} is unavailable.`)).toBeVisible();

    const answerHeldFailures = outage.holdFailures();
    const failedReads = outage.failures();
    await unavailable.getByRole('button', { name: 'Retry', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect.poll(outage.failures).toBeGreaterThan(failedReads);
    // While the retry runs, the failure and its busy Retry stay where the reader's focus is.
    await expect(unavailable.getByRole('button', { name: 'Retrying…', exact: true })).toBeFocused();
    answerHeldFailures();

    await expect(unavailable).toContainText('Retry failed. Try again.');
    await expect(unavailable.getByRole('button', { name: 'Retry', exact: true })).toBeFocused();
  });
}

test('K37: a Provider quota Retry that fails again keeps its region, its focus and says the retry failed', async ({
  context,
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await context.setExtraHTTPHeaders({ 'x-ai-usage-sveltekit-quota-error': 'once' });
  const outage = await failRpcReadUntilReleased(page, '/rpc/quota/history');
  await page.goto('/');
  await waitForHydratedReport(page);
  const unavailable = page.getByRole('region', { name: 'Provider quota', exact: true });
  await expect(unavailable.getByText('Provider quota is unavailable.')).toBeVisible();

  const answerHeldFailures = outage.holdFailures();
  const failedReads = outage.failures();
  const retry = unavailable.getByRole('button', { name: 'Provider quota unavailable. Retry', exact: true });
  await retry.focus();
  await page.keyboard.press('Enter');
  await expect.poll(outage.failures).toBeGreaterThan(failedReads);
  // No reading ever arrived, so the retry keeps the unavailable region and its busy Retry focused.
  await expect(unavailable).toHaveAttribute('aria-busy', 'true');
  await expect(retry).toBeFocused();
  answerHeldFailures();

  await expect(unavailable).toContainText('Retry failed. Try again.');
  await expect(retry).toBeFocused();
});

test('a pending Retry shows no pressed fill while the pointer is down', async ({ page }) => {
  // Reduced motion settles every colour transition at once, so each reading is a settled colour.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await installRecoveryFixture(page, { holdRetry: true, initialFailure: true });
  const fixture = page.locator('[data-recovery-fixture]');
  await fixture.getByRole('button', { name: 'Retry', exact: true }).click();
  const pending = fixture.getByRole('button', { name: 'Retrying…', exact: true });
  await expect(pending).toHaveAttribute('aria-disabled', 'true');
  const background = (): Promise<string> => pending.evaluate((element) => getComputedStyle(element).backgroundColor);
  const box = await pending.boundingBox();
  if (!box) {
    throw new Error('The pending Retry must expose geometry');
  }
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const hovered = await background();
  await page.mouse.down();
  expect(await background()).toBe(hovered);
  // Release off the control so the press does not activate it.
  await page.mouse.move(0, 0);
  await page.mouse.up();
  await fixtureControl(page, 'releaseRetry');
});
