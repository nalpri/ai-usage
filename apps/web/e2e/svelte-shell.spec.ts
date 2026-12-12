import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import {
  expect,
  test,
  waitForFocusedReportSettled,
  waitForHydratedNavigation,
  waitForHydratedReport,
  waitForHydratedSkills,
} from './browser-test';
import { createServerStateNetworkTrace } from './server-state-network';

const ANY_VALUE_PATTERN = /.+/;
const MANAGEMENT_DESTINATION_PATTERN = /Skills|Sources|Sync|Delegation/;

const navigateAndWaitForRouteData = async (page: Page, link: Locator, pathname: string): Promise<void> => {
  const responsePromise = page.waitForResponse((candidate) => {
    const url = new URL(candidate.url());
    return url.pathname === pathname && candidate.request().resourceType() === 'fetch';
  });
  await link.click();
  const response = await responsePromise;
  expect(response.ok()).toBe(true);
};

const activeDestinationFor = (path: string, heading: string): string => {
  if (path === '/') {
    return 'Overview';
  }
  return path.startsWith('/skills') ? 'Skills' : heading;
};

// Report acquisition is document-scoped, so a history restore reuses the data it already holds
// instead of refetching `/__data.json`. Wait on the restored report itself rather than on a network
// round trip that correctly no longer happens.
const restoreReportHistory = async (page: Page, expectedUrl: string): Promise<void> => {
  await page.goBack();
  await expect(page).toHaveURL(expectedUrl);
  await waitForFocusedReportSettled(page);
};

const shellRoutes = [
  { heading: 'Usage overview', marker: 'report', path: '/', title: 'Overview · ai-usage' },
  { heading: 'Skills', marker: null, path: '/skills', title: 'Skills · ai-usage' },
  { heading: 'Sources', marker: 'sources', path: '/sources', title: 'Sources · ai-usage' },
  { heading: 'Sync', marker: 'sync', path: '/sync', title: 'Sync · ai-usage' },
] as const;

const HEAD_TITLE_PATTERN = /<title[\s>]/g;

/** SVG `<title>` elements are server-rendered in the body (Session shape points), so only the head counts. */
const headTitleCount = (html: string): number =>
  html.slice(html.indexOf('<head'), html.indexOf('</head>')).match(HEAD_TITLE_PATTERN)?.length ?? 0;

/**
 * The two per-skill URLs open a drawer over the worktable (plan 113) rather than a page of their
 * own, so they are asserted for the payload they server-render, for hydration, and for the drawer
 * they open — the shell chrome itself is covered by the routes above.
 */
const drawerRoutes = ['/skills/global/alpha-skill', '/skills/projects/project%2Fopaque/skill-name'] as const;

test('server-renders and reloads every Svelte shell route with accessible navigation', async ({ page, request }) => {
  test.setTimeout(60_000);
  const browserSkillsRequests: string[] = [];
  page.on('request', (browserRequest) => {
    const pathname = new URL(browserRequest.url()).pathname;
    if (
      pathname.startsWith('/rpc/skills/') &&
      browserRequest.headers()['x-ai-usage-request-owner'] === 'skills-shell'
    ) {
      browserSkillsRequests.push(pathname);
    }
  });
  for (const route of shellRoutes) {
    const response = await request.get(route.path);
    expect(response.status()).toBe(200);
    expect(response.headers()['x-ai-usage-sveltekit']).toBe('active');
    const html = await response.text();
    if (route.marker === null) {
      expect(html).toContain('data-skills-workspace');
    } else {
      expect(html).toContain(`data-route-shell="${route.marker}"`);
    }
    expect(html).toContain(route.heading);
    expect(headTitleCount(html)).toBe(1);
  }
  for (const path of drawerRoutes) {
    const response = await request.get(path);
    expect(response.status()).toBe(200);
    const html = await response.text();
    // The worktable and its operation host are the server-rendered payload of a per-skill URL.
    expect(html).toContain('data-skills-workspace');
    expect(html).toContain('data-skills-worktable');
    expect(html).toContain('data-skills-management-health-slot');
    expect(html).toContain('Skills');
  }
  // The scope and matrix URLs became groups of the worktable (plan 113); their addresses still work.
  for (const retired of ['/skills/global', '/skills/matrix', '/skills/projects/project%2Fopaque']) {
    const fallback = await request.get(retired, { maxRedirects: 0 });
    expect(fallback.status()).toBe(307);
    expect(fallback.headers().location).toBe('/skills');
  }
  const trailingSlash = await request.get('/sources/', { maxRedirects: 0 });
  expect(trailingSlash.status()).toBe(308);
  // SvelteKit 3 writes the trailing-slash redirect relative to the requested path (`../sources`).
  expect(new URL(trailingSlash.headers().location ?? '', 'http://127.0.0.1/sources/').pathname).toBe('/sources');

  for (const route of shellRoutes) {
    await page.goto(route.path);
    await expect(page).toHaveTitle(route.title);
    await expect(page.getByRole('heading', { level: 1, name: route.heading })).toBeVisible();
    if (route.marker === null) {
      await expect(page.locator('[data-skills-workspace]')).toBeAttached();
      await expect(page.locator('[data-skills-workspace]')).toHaveAttribute('data-skills-hydrated', 'true');
    } else {
      await expect(page.locator(`[data-route-shell="${route.marker}"]`)).toBeAttached();
    }
    await expect(page.getByRole('complementary', { name: 'Application navigation' })).toBeVisible();
    const activeDestination = activeDestinationFor(route.path, route.heading);
    await expect(page.getByRole('link', { name: activeDestination, exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBeLessThanOrEqual(0);
    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations).toEqual([]);
  }
  for (const path of drawerRoutes) {
    await page.goto(path);
    await expect(page.locator('[data-skills-workspace]')).toHaveAttribute('data-skills-hydrated', 'true');
    await expect(page.getByRole('dialog')).toBeVisible();
    const drawerAxe = await new AxeBuilder({ page }).analyze();
    expect(drawerAxe.violations).toEqual([]);
  }

  await page.goto('/skills/projects/project%2Fopaque/skill-name?foreign=kept#anchor');
  await expect(page.locator('[data-skills-workspace]')).toHaveAttribute('data-skills-hydrated', 'true');
  await page.reload();
  await expect(page.locator('[data-skills-workspace]')).toHaveAttribute('data-skills-hydrated', 'true');
  expect(page.url()).toContain('/skills/projects/project%2Fopaque/skill-name?foreign=kept#anchor');

  await page.goto('/');
  const dock = page.getByRole('complementary', { name: 'Application navigation' });
  const dockBoundsAtTop = await dock.boundingBox();
  // A floating dock: detached from the top edge, and fixed there while the page scrolls under it.
  expect(dockBoundsAtTop?.y).toBeGreaterThan(0);
  await page.evaluate(() => {
    document.body.style.minHeight = '4000px';
    window.scrollTo(0, 3000);
  });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(3000);
  const railBounds = await dock.boundingBox();
  expect(railBounds?.y).toBe(dockBoundsAtTop?.y);

  const historyLength = await page.evaluate(() => history.length);
  await page.getByRole('link', { name: 'Skills' }).click();
  await expect(page).toHaveURL('/skills');
  expect(await page.evaluate(() => history.length)).toBe(historyLength + 1);
  await restoreReportHistory(page, '/');

  await page.setViewportSize({ height: 844, width: 390 });
  await expect(page.locator('[data-app-navigation="mobile"]')).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBeLessThanOrEqual(0);
  const manage = page.getByRole('button', { name: 'Manage' });
  await manage.click();
  await expect(manage).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(manage).toBeFocused();
  await expect(manage).toHaveAttribute('aria-expanded', 'false');
  await manage.click();
  await page.getByRole('link', { name: 'Sources', exact: true }).click();
  await expect(page).toHaveURL('/sources');
  await expect(page.getByRole('navigation', { name: 'Manage destinations' })).toHaveCount(0);
  expect(browserSkillsRequests, 'SSR-hydrated Skills routes must not duplicate Query acquisition').toEqual([]);
});

const titledDestinations = [
  { breadcrumb: 'ai-usage / Campaigns', path: '/campaigns', title: 'Campaigns · ai-usage' },
  { breadcrumb: 'ai-usage / Observatory', path: '/observatory', title: 'Observatory · ai-usage' },
  { breadcrumb: 'ai-usage / Delegation', path: '/delegation', title: 'Delegation · ai-usage' },
  { breadcrumb: 'ai-usage / Work', path: '/work', title: 'Work · ai-usage' },
  { breadcrumb: 'ai-usage / Work / Session intake', path: '/work/sessions', title: 'Session intake · ai-usage' },
] as const;

test('names every destination once, in the tab and in the header breadcrumb', async ({ page, request }) => {
  const breadcrumb = page.locator('[data-workspace-topbar] [data-shell-breadcrumb]');
  for (const destination of titledDestinations) {
    const html = await (await request.get(destination.path)).text();
    expect(headTitleCount(html), destination.path).toBe(1);
    await page.goto(destination.path);
    await expect(page).toHaveTitle(destination.title);
    await expect(breadcrumb).toHaveText(destination.breadcrumb);
  }

  // A client-side navigation renames the tab and the breadcrumb with the destination.
  await page.goto('/');
  await waitForHydratedNavigation(page);
  await expect(page).toHaveTitle('Overview · ai-usage');
  await expect(breadcrumb).toHaveText('ai-usage / Overview');
  await page.getByRole('link', { name: 'Sessions', exact: true }).first().click();
  await expect(page).toHaveTitle('Sessions · ai-usage');
  await expect(breadcrumb).toHaveText('ai-usage / Sessions');
  const axe = await new AxeBuilder({ page }).include('[data-workspace-topbar]').analyze();
  expect(axe.violations).toEqual([]);
});

test('keeps the dock an icon column with instant hover labels at every desktop width', async ({
  browserFailureGate,
  page,
}) => {
  const rail = page.getByRole('complementary', { name: 'Application navigation' });
  const syncLink = rail.getByRole('link', { name: 'Sync', exact: true });
  const hoverLabel = syncLink.locator('[data-rail-tooltip]');
  // Reading the style straight after `hover()` resolves is the delay assertion: a tooltip gated on
  // a timer would still be hidden here, the way the native `title` it replaced was.
  const hoverLabelDisplay = (): Promise<string> => hoverLabel.evaluate((node) => getComputedStyle(node).display);

  await page.setViewportSize({ height: 900, width: 1080 });
  await page.goto('/');
  await expect(rail).toBeVisible();
  expect((await rail.boundingBox())?.width).toBe(56);
  // The label is painted away, never removed: role/name lookups must keep resolving it.
  await expect(syncLink).toHaveAccessibleName('Sync');
  expect(await hoverLabelDisplay()).toBe('none');
  await syncLink.hover();
  expect(await hoverLabelDisplay()).toBe('block');
  expect(await hoverLabel.evaluate((node) => getComputedStyle(node, '::before').content)).toBe('"Sync"');
  // The hover label is a second rendering of the text. Chrome folds an unhidden copy into the
  // link's accessible name, so this guards against the rail announcing "Sync Sync" while hovered,
  // and against the copy leaking into the text content the primary-navigation suite asserts on.
  await expect(syncLink).toHaveAccessibleName('Sync');
  await expect(syncLink).toHaveText('Sync');

  const releasePreloadAbort = browserFailureGate.allowRequestAbortOnce({
    pathname: '/sync/__data.json',
    resourceType: 'fetch',
  });
  // The widths where a labelled rail used to take over keep the same dock and the same hover label.
  for (const width of [1280, 1440]) {
    await page.mouse.move(0, 0);
    await page.setViewportSize({ height: 900, width });
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect((await rail.boundingBox())?.width).toBe(56);
    expect(await hoverLabelDisplay()).toBe('none');
    await syncLink.hover();
    expect(await hoverLabelDisplay()).toBe('block');
    await expect(syncLink).toHaveAccessibleName('Sync');
    await expect(syncLink).not.toHaveAttribute('title', ANY_VALUE_PATTERN);
  }
  releasePreloadAbort();
});

test('resolves stored and system theme before paint and toggles the named preference', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', ANY_VALUE_PATTERN);
  await expect(page.getByRole('button', { name: 'Switch to dark theme' })).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Switch to dark theme' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const toggle = page.getByRole('button', { name: 'Switch to light theme' });
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => localStorage.getItem('ai-usage-theme'))).toBe('dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await toggle.click();
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', ANY_VALUE_PATTERN);
  expect(await page.evaluate(() => localStorage.getItem('ai-usage-theme'))).toBeNull();
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await expect(page.getByRole('button', { name: 'Switch to light theme' })).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', ANY_VALUE_PATTERN);
  await expect(page.getByRole('button', { name: 'Switch to light theme' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Switch to light theme' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await page.evaluate(() => localStorage.getItem('ai-usage-theme'))).toBe('light');
  const transitionDuration = await page
    .getByRole('link', { name: 'Overview' })
    .evaluate((element) => Number.parseFloat(getComputedStyle(element).transitionDuration));
  expect(transitionDuration).toBeLessThanOrEqual(0.001);
});

test('blocks dirty navigation through Keep, Discard, reload, focus, and cleanup', async ({
  browserFailureGate,
  page,
}) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await page.goto('/skills/global/alpha-skill');
  await expect(page.locator('[data-skills-workspace]')).toHaveAttribute('data-skills-hydrated', 'true');
  const editor = page.getByLabel('alpha-skill SKILL.md');
  await editor.fill('Unsaved synthetic draft');
  expect(
    await page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      return window.dispatchEvent(event);
    }),
  ).toBe(false);

  // The editor lives in a drawer over the worktable (plan 113). It is deliberately not modal, so
  // the application rail stays reachable — and leaving through it is exactly the navigation the
  // unsaved-draft guard has to block.
  // Dismissing the drawer is a navigation back to the worktable, and it is the departure a reader
  // makes most often from a half-written SKILL.md — so it is the one the guard is exercised on.
  // Below the labelled breakpoint the drawer covers the mobile navigation popover, which is why
  // this is not driven through the rail here.
  await page.getByRole('button', { name: 'Close skill detail' }).click();
  await expect(page).toHaveURL('/skills/global/alpha-skill');
  const prompt = page.getByRole('alertdialog', { name: 'Discard unsaved changes?' });
  await expect(prompt).toBeVisible();
  await expect(prompt).toHaveAttribute('aria-modal', 'true');
  await expect(page.getByRole('button', { name: 'Keep editing' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('button', { name: 'Discard changes' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Keep editing' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(editor).toHaveValue('Unsaved synthetic draft');
  await expect(editor).toBeFocused();

  await page.setViewportSize({ height: 900, width: 1280 });

  const historyLength = await page.evaluate(() => history.length);
  await page.getByRole('link', { name: 'Sources', exact: true }).click();
  await page.getByRole('button', { name: 'Discard changes' }).click();
  await expect(page).toHaveURL('/sources');
  await expect(prompt).toHaveCount(0);
  expect(await page.evaluate(() => history.length)).toBe(historyLength + 1);
  expect(
    await page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      return window.dispatchEvent(event);
    }),
  ).toBe(true);

  await page.goBack();
  await expect(page).toHaveURL('/skills/global/alpha-skill');
  await expect(page.locator('[data-skills-workspace]')).toHaveAttribute('data-skills-hydrated', 'true');
  const remountedEditor = page.getByLabel('alpha-skill SKILL.md');
  await remountedEditor.fill('Second synthetic draft');
  const releaseSyncDataAbort = browserFailureGate.allowRequestAbortOnce({
    pathname: '/sync/__data.json',
    resourceType: 'fetch',
  });
  try {
    await page.getByRole('link', { name: 'Sync' }).click();
    await expect(page.getByRole('alertdialog', { name: 'Discard unsaved changes?' })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Keep editing' })).toBeFocused();
    await page.getByRole('button', { name: 'Keep editing' }).click();
    await expect(remountedEditor).toBeFocused();
  } finally {
    releaseSyncDataAbort();
  }
});

test('restores Svelte history and scroll without feedback loops', async ({ page }) => {
  await page.goto('/?foreign=kept#anchor');
  await waitForHydratedReport(page);
  await expect(page.locator('[data-app-navigation="desktop"][data-hydrated="true"]')).toBeVisible();
  await page.evaluate(() => {
    document.body.style.minHeight = '4000px';
  });
  await page.evaluate(() => window.scrollTo(0, 700));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(700);
  const historyLength = await page.evaluate(() => history.length);
  await page.getByRole('link', { name: 'Sessions' }).click();
  expect(new URL(page.url()).searchParams.get('foreign')).toBe('kept');
  expect(new URL(page.url()).hash).toBe('#anchor');
  await expect(page.getByRole('link', { name: 'Sessions' })).toHaveAttribute('aria-current', 'page');
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(700);
  await page.evaluate(() => window.scrollTo(0, 1200));
  await page.goBack();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(700);
  await page.goForward();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(1200);
  expect(await page.evaluate(() => history.length)).toBe(historyLength + 1);
});

test('a delayed render frame cannot overwrite a reader scroll after navigation', async ({ page }) => {
  await page.goto('/');
  await waitForHydratedReport(page);
  await expect(page.locator('[data-app-navigation="desktop"][data-hydrated="true"]')).toBeVisible();
  await page.evaluate(() => {
    document.body.style.minHeight = '4000px';
    window.scrollTo(0, 700);
    const request = window.requestAnimationFrame;
    const cancel = window.cancelAnimationFrame;
    const queued = new Map<number, FrameRequestCallback>();
    let sequence = 0;
    window.requestAnimationFrame = (callback) => {
      const id = ++sequence;
      queued.set(id, callback);
      return id;
    };
    window.cancelAnimationFrame = (id) => {
      queued.delete(id);
    };
    window.addEventListener(
      'release-render-frame',
      () => {
        window.requestAnimationFrame = request;
        window.cancelAnimationFrame = cancel;
        for (const callback of queued.values()) {
          request(callback);
        }
        queued.clear();
      },
      { once: true },
    );
  });
  try {
    await page.getByRole('link', { name: 'Sessions' }).click();
    await expect(page.getByRole('link', { name: 'Sessions' })).toHaveAttribute('aria-current', 'page');
    await page.evaluate(() => {
      window.scrollTo(0, 1200);
      window.dispatchEvent(new Event('release-render-frame'));
    });
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(1200);
  } finally {
    await page.evaluate(() => window.dispatchEvent(new Event('release-render-frame')));
  }
});

// SvelteKit 3 runs no `beforeNavigate` for a navigation that starts while another one is in flight,
// so a link that asks to keep the scroll position must be honoured from its own click. SvelteKit 2
// carried `noScroll` on each navigation.
test('a preserve-scroll link keeps the scroll position while it supersedes a pending navigation', async ({ page }) => {
  await page.goto('/skills');
  await waitForHydratedNavigation(page);
  await waitForHydratedSkills(page);
  // A worktable skill name is a link marked to keep the scroll position: it opens the skill drawer
  // over the worktable the reader scrolled.
  const skillLink = (name: string): Locator =>
    page.locator(`[data-worktable-row="${name}"]`).getByRole('link', { exact: true, name });
  const drawer = page.getByRole('dialog', { name: 'alpha-skill detail' });
  // Playwright's own click scrolls an in-flow link into view and hovers it first, which would move
  // the very position under test and preload the destination; the element's click activates the
  // link without either.
  const activate = (link: Locator): Promise<void> => link.evaluate((element: HTMLElement) => element.click());
  const settledScrollY = (): Promise<number> =>
    page.evaluate(async () => {
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 250))),
      );
      return window.scrollY;
    });
  await page.evaluate(() => {
    document.body.style.minHeight = '4000px';
    window.scrollTo(0, 700);
  });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(700);

  await activate(skillLink('alpha-skill'));
  await expect(drawer).toBeVisible();
  expect(await settledScrollY()).toBe(700);
  // Closing the drawer returns to the worktable and keeps the scroll position too.
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect.poll(() => new URL(page.url()).pathname).toBe('/skills');
  expect(await settledScrollY()).toBe(700);

  // Hold the data of a Sync navigation, so the next skill link click starts while it is in flight.
  let markSyncHeld: () => void = () => undefined;
  const syncHeld = new Promise<void>((resolve) => {
    markSyncHeld = resolve;
  });
  let releaseSync: () => Promise<void> = () => Promise.resolve();
  await page.route(
    (url) => url.pathname === '/sync/__data.json',
    (route) => {
      releaseSync = () => route.continue();
      markSyncHeld();
    },
    { times: 1 },
  );
  try {
    await activate(page.locator('[data-app-navigation="desktop"]').getByRole('link', { name: 'Sync' }));
    await syncHeld;
    await activate(skillLink('alpha-skill'));
    await expect(drawer).toBeVisible();
    await expect.poll(() => new URL(page.url()).pathname).toBe('/skills/global/alpha-skill');
    expect(await settledScrollY()).toBe(700);
  } finally {
    await releaseSync();
  }
});

// SvelteKit 3 turns a click on a link to the current URL into a `refreshAll()` navigation that
// reruns every load. Re-selecting the destination the reader is on must still leave the mounted
// report, its scroll position and the history alone.
test('re-selecting the active report destination keeps the mounted report in place', async ({ page }) => {
  await page.goto('/?tab=sessions');
  await waitForFocusedReportSettled(page);
  await waitForHydratedNavigation(page);
  const sessions = page.locator('[data-app-navigation="desktop"]').getByRole('link', { name: 'Sessions' });
  await expect(sessions).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('[data-session-table-owner]')).toBeVisible();
  await page.evaluate(() => {
    document.body.style.minHeight = '4000px';
    window.scrollTo(0, 600);
    document.querySelector('[data-session-table-owner]')?.setAttribute('data-e2e-mounted', 'before-reselect');
  });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(600);
  const historyLength = await page.evaluate(() => history.length);
  const refresh = page.waitForResponse((response) => new URL(response.url()).pathname === '/__data.json');

  await sessions.click();
  expect((await refresh).ok()).toBe(true);
  // The refreshed data commits, renders and settles its navigation within a few frames.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 250)))),
  );
  await waitForFocusedReportSettled(page);

  await expect(page.locator('[data-session-table-owner][data-e2e-mounted="before-reselect"]')).toHaveCount(1);
  expect(await page.evaluate(() => window.scrollY)).toBe(600);
  expect(await page.evaluate(() => history.length)).toBe(historyLength);
  await expect(sessions).toHaveAttribute('aria-current', 'page');
});

test('restores Session scroll after a cross-route history remount', async ({ page }) => {
  await page.goto('/?tab=sessions');
  await waitForHydratedReport(page);
  await expect(page.locator('[data-app-navigation="desktop"][data-hydrated="true"]')).toBeVisible();
  await expect(page.locator('[data-session-table-owner]')).toBeVisible();
  await page.evaluate(() => {
    document.body.style.minHeight = '4000px';
    window.scrollTo(0, 300);
  });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(300);

  await page.getByRole('link', { name: 'Skills' }).click();
  await expect(page).toHaveURL('/skills');
  await restoreReportHistory(page, '/?tab=sessions');
  await expect(page.locator('[data-session-table-owner]')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(300);
});

test('reuses one browser cache across Skills children and Report Skills Sync navigation', async ({ page }) => {
  // This measures cache reuse across navigation, so it must not also measure the app's reaction to
  // a source publication. Publications are broadcast by the shared dev server, so a concurrent
  // spec running a source would land one in this page's stream and legitimately refresh the
  // skill-observation identity — a correct refresh, but not the thing under test here. An inert
  // stream removes that cross-test coupling without weakening either behaviour.
  await page.route('**/api/source-control', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    await route.fulfill({ body: '', contentType: 'text/event-stream', status: 200 });
  });
  const trace = createServerStateNetworkTrace(page);
  await page.goto('/');
  await waitForHydratedReport(page);
  await waitForHydratedNavigation(page);
  trace.checkpoint('cross-route-navigation');

  await navigateAndWaitForRouteData(
    page,
    page.getByRole('link', { exact: true, name: 'Skills' }),
    '/skills/__data.json',
  );
  await waitForHydratedSkills(page);
  await page.locator('a[href="/skills/global/alpha-skill"]').first().click();
  await expect(page).toHaveURL('/skills/global/alpha-skill');
  await waitForHydratedSkills(page);
  // The detail is a drawer over the worktable now. Dismissing it is the reader's way back to the
  // table, and it is a navigation of its own — so this walk closes it before leaving Skills.
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL('/skills');
  await navigateAndWaitForRouteData(page, page.getByRole('link', { exact: true, name: 'Sync' }), '/sync/__data.json');
  await expect(page.locator('main[data-route-shell="sync"]')).toBeVisible();
  await navigateAndWaitForRouteData(page, page.getByRole('link', { exact: true, name: 'Overview' }), '/__data.json');
  await waitForFocusedReportSettled(page);

  const counts = trace.counts('cross-route-navigation');
  expect(counts).toEqual({
    operations: {
      'skills.knownProjectPaths': 1,
      'skills.managedMarkdown': 1,
      'skills.observations': 1,
      'skills.projectInventories': 1,
      'skills.snapshot': 1,
      'sync.fleet': 1,
    },
    owners: { 'web-query-browser': 6 },
    // Three, not four: `/skills` is now a page with no load of its own, so returning to it from a
    // skill's drawer reuses the layout data already held instead of asking for route data again.
    // The invariant this gate exists for — one acquisition per Skills operation — is unchanged.
    routeData: 3,
    totalRpc: 6,
  });
  process.stdout.write(
    `${JSON.stringify({ scenario: 'report-skills-children-sync-report', type: 'plan-069-gate-4', value: counts })}\n`,
  );

  trace.checkpoint('fresh-skills-revisit');
  await page.getByRole('link', { exact: true, name: 'Skills' }).click();
  await waitForHydratedSkills(page);
  expect(trace.counts('fresh-skills-revisit')).toEqual({
    operations: {},
    owners: {},
    // One, not two: the rail's Skills link lands on the worktable directly. It used to redirect
    // through `/skills/global`, and that hop was the second route-data request.
    routeData: 1,
    totalRpc: 0,
  });
  trace.dispose();
});

test('hydrates the Skills route from its document load without acquiring it again', async ({ page }) => {
  // The document carries the root quota state and the Skills route delta together; the Skills
  // observers start only once that merged state covers the route's own delta, and then find it fresh.
  await page.route('**/api/source-control', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    await route.fulfill({ body: '', contentType: 'text/event-stream', status: 200 });
  });
  const trace = createServerStateNetworkTrace(page);
  trace.checkpoint('skills-document');
  await page.goto('/skills');
  await waitForHydratedSkills(page);
  await expect(page.locator('a[href="/skills/global/alpha-skill"]').first()).toBeVisible();

  expect(trace.counts('skills-document')).toEqual({ operations: {}, owners: {}, routeData: 0, totalRpc: 0 });
  trace.dispose();
});

test('renders retryable route errors and the default accessible Not Found shell', async ({ context, page }) => {
  await context.setExtraHTTPHeaders({ 'x-ai-usage-sveltekit-error': 'once' });
  const failed = await page.goto('/?foreign=kept');
  expect(failed?.status()).toBe(503);
  await expect(page.locator('[data-error-route][data-hydrated="true"]')).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Report unavailable' })).toBeVisible();
  await expect(page.getByText('Synthetic shell route failure')).toBeVisible();
  await expect(page).toHaveTitle('Error · ai-usage');
  const historyLength = await page.evaluate(() => history.length);
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.locator('[data-route-shell="report"]')).toBeAttached();
  await expect(page).toHaveTitle('Overview · ai-usage');
  // The hydrated retry reruns the loads in place: it replaces the failed entry instead of adding one.
  expect(await page.evaluate(() => history.length)).toBe(historyLength);
  expect(new URL(page.url()).searchParams.get('foreign')).toBe('kept');

  await context.setExtraHTTPHeaders({});
  const missing = await page.goto('/definitely-missing');
  expect(missing?.status()).toBe(404);
  await expect(page.getByRole('heading', { level: 1, name: 'Not Found' })).toBeVisible();
  await expect(page).toHaveTitle('Not found · ai-usage');
  await expect(page.getByRole('link', { name: 'Return to report' })).toHaveAttribute('href', '/');
});

test('retries a failed route through the same URL before JavaScript runs', async ({ baseURL, browser }) => {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    extraHTTPHeaders: { 'x-ai-usage-sveltekit-error': 'once' },
    javaScriptEnabled: false,
  });
  try {
    const page = await context.newPage();
    const failed = await page.goto('/?foreign=kept&q=codex');
    expect(failed?.status()).toBe(503);
    await expect(page.locator('[data-error-route][data-hydrated="false"]')).toBeVisible();

    // The progressive form resubmits the failed URL: its path as the action, its search as fields.
    const retried = page.waitForResponse((response) => new URL(response.url()).pathname === '/');
    await page.getByRole('button', { exact: true, name: 'Retry' }).click();
    expect((await retried).status()).toBe(200);
    await expect(page.locator('[data-route-shell="report"]')).toBeAttached();
    const url = new URL(page.url());
    expect(url.pathname).toBe('/');
    expect(url.searchParams.get('foreign')).toBe('kept');
    expect(url.searchParams.get('q')).toBe('codex');
  } finally {
    await context.close();
  }
});

test('redirects Svelte demo routes before protected acquisition', async ({ context, page, request }) => {
  await context.setExtraHTTPHeaders({ 'x-ai-usage-sveltekit-mode': 'demo' });
  const businessRequests: string[] = [];
  page.on('request', (candidate) => {
    const pathname = new URL(candidate.url()).pathname;
    if (pathname.startsWith('/rpc') || pathname.startsWith('/api/')) {
      businessRequests.push(pathname);
    }
  });
  await page.goto('/skills/global');
  await expect(page).toHaveURL('/');
  await expect(page.locator('[data-route-shell="report"]')).toBeAttached();
  await page.setViewportSize({ height: 844, width: 390 });
  const mobileNavigation = page.locator('[data-app-navigation="mobile"][data-hydrated="true"]');
  await expect(mobileNavigation).toBeVisible();
  await mobileNavigation.getByRole('button', { name: 'Manage', exact: true }).click();
  await expect(
    page.getByRole('navigation', { name: 'Manage destinations' }).getByRole('link', { name: 'Campaigns', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('link', { name: MANAGEMENT_DESTINATION_PATTERN })).toHaveCount(0);
  await page.keyboard.press('Escape');
  expect(businessRequests).toEqual([]);

  for (const path of [
    '/rpc/report/current',
    '/api/source-control',
    '/api/source-control/command',
    '/api/manual-merge/download',
    '/api/manual-merge/upload',
  ]) {
    const protectedResponse = await request.get(path, {
      headers: {
        'x-ai-usage-sveltekit-acquisition-tripwire': 'armed',
        'x-ai-usage-sveltekit-mode': 'demo',
      },
    });
    expect(protectedResponse.status()).toBe(404);
    expect(protectedResponse.headers()['cache-control']).toBe('no-store');
    expect((await protectedResponse.body()).byteLength).toBe(0);
  }
});

// The router decodes an address before it matches it, so `/skills/%67lobal/…` renders the Skills page
// and `/%73essions/<id>` the session panel. The tab title, the breadcrumb, the rail and the panel read
// that one match, never the address text: an address written with encoded letters is named, marked and
// opened as the page on screen, and a not-found page below a destination marks none.
test.describe('the shell follows the page the router matched', () => {
  const breadcrumbOf = (page: Page): Locator => page.locator('[data-workspace-topbar] [data-shell-breadcrumb]');
  const currentRailItems = (page: Page): Locator =>
    page.locator('[data-app-navigation="desktop"][data-hydrated="true"] a[aria-current="page"]');

  test('names Skills and marks it on a Skills address written with an encoded letter', async ({ page }) => {
    await page.goto('/skills/%67lobal/alpha-skill');
    await waitForHydratedSkills(page);

    await expect(page).toHaveTitle('Skills · ai-usage');
    await expect(breadcrumbOf(page)).toHaveText('ai-usage / Skills');
    await expect(currentRailItems(page)).toHaveText(['Skills']);
  });

  // The encoded letter sits in the destination's own segment, so the typed text names no destination:
  // only the routed reading can mark the dock item.
  test('marks the dock item of a destination whose own segment is written with an encoded letter', async ({ page }) => {
    for (const [address, title, destination] of [
      ['/%6Fbservatory', 'Observatory · ai-usage', 'Observatory'],
      ['/w%6Frk/sessions', 'Session intake · ai-usage', 'Work'],
    ] as const) {
      await page.goto(address);
      await waitForHydratedNavigation(page);

      await expect(page).toHaveTitle(title);
      await expect(currentRailItems(page)).toHaveText([destination]);
    }
  });

  test('marks Manage in the mobile bar, and Observatory inside it, on an encoded Observatory address', async ({
    page,
  }) => {
    await page.setViewportSize({ height: 812, width: 375 });
    await page.goto('/%6Fbservatory');
    const mobileBar = page.locator('[data-app-navigation="mobile"][data-hydrated="true"]');
    await expect(mobileBar).toBeVisible();

    const manage = mobileBar.getByRole('button', { exact: true, name: 'Manage' });
    await expect(mobileBar.locator('[aria-current="page"]')).toHaveCount(1);
    await expect(manage).toHaveAttribute('aria-current', 'page');

    await manage.click();
    await expect(page.locator('#app-manage-navigation a[aria-current="page"]')).toHaveText(['Observatory']);
  });

  const sessionDialogOf = (page: Page): Locator => page.getByRole('dialog', { name: 'Session details' });
  // The fixture's sessions sit in one campaign: a campaign row opens the campaign panel, a session
  // row below it opens that session. Returns that session's address with its first letter encoded.
  const openFixtureSession = async (page: Page): Promise<{ encoded: string; sessionTitle: string | null }> => {
    await page.goto('/?tab=sessions');
    await waitForHydratedReport(page);
    await page.getByRole('button', { name: 'Expand campaign Build report UI' }).click();
    await page.locator('tbody tr[data-depth="1"]').first().locator('td').first().click();
    const dialog = sessionDialogOf(page);
    await expect(dialog).toBeVisible();
    const canonical = new URL(page.url());
    expect(canonical.pathname.startsWith('/sessions/'), canonical.pathname).toBe(true);
    const details = dialog.getByRole('region', { name: 'Session details region' });
    const sessionTitle = await details.locator('[title]').first().getAttribute('title');
    expect(sessionTitle).toBeTruthy();
    return {
      encoded: `/%73essions/${canonical.pathname.slice('/sessions/'.length)}${canonical.search}`,
      sessionTitle,
    };
  };

  test('names the session and opens its panel on a session address written with an encoded letter', async ({
    page,
  }) => {
    const { encoded, sessionTitle } = await openFixtureSession(page);
    const dialog = sessionDialogOf(page);
    const details = dialog.getByRole('region', { name: 'Session details region' });

    await page.goto(encoded);
    await waitForHydratedReport(page);

    await expect(page).toHaveTitle('Session · ai-usage');
    await expect(breadcrumbOf(page)).toHaveText('ai-usage / Sessions / Session');
    await expect(dialog).toBeVisible();
    await expect(details.getByTitle(sessionTitle ?? '', { exact: true }).first()).toBeVisible();
    await expect(currentRailItems(page)).toHaveText(['Sessions']);
  });

  test('closing the panel of a session address written with an encoded letter replaces its entry', async ({ page }) => {
    const { encoded } = await openFixtureSession(page);
    await page.goto('/observatory');
    await expect(page).toHaveTitle('Observatory · ai-usage');
    await page.goto(encoded);
    await waitForHydratedReport(page);
    const dialog = sessionDialogOf(page);
    await expect(dialog).toBeVisible();

    await dialog.getByRole('button', { name: 'Close session details', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => new URL(page.url()).pathname).toBe('/');

    // A direct detail has no list entry to return to: closing replaced it, so Back leaves the report
    // instead of reopening the panel, as it does on the canonical address.
    await page.goBack();
    await expect.poll(() => new URL(page.url()).pathname).toBe('/observatory');
    await expect(dialog).toHaveCount(0);
  });

  // The shell's heading is built on the canonical address of the panel the router opened, so the
  // report's filter links start from `/sessions/<id>`, not from the typed text.
  test('a filter change on a session address written with an encoded letter lands on its canonical address', async ({
    page,
  }) => {
    const { encoded } = await openFixtureSession(page);
    const canonicalPathname = new URL(encoded, 'http://localhost').pathname.replace('/%73essions/', '/sessions/');
    await page.goto(encoded);
    await waitForHydratedReport(page);
    const dialog = sessionDialogOf(page);
    await expect(dialog).toBeVisible();

    await page.locator('[data-dashboard-filter-stack] .period summary').click();
    await page.getByRole('region', { name: 'Report period' }).getByRole('button', { exact: true, name: '7d' }).click();

    await expect.poll(() => new URL(page.url()).searchParams.get('range')).toBe('7d');
    expect(new URL(page.url()).pathname).toBe(canonicalPathname);
    await expect(dialog).toBeVisible();
  });

  test('closing the panel of a session address written with an encoded letter stays on the mounted report', async ({
    page,
  }) => {
    const { encoded } = await openFixtureSession(page);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    // Counts the view transitions the document starts; a report move starts none.
    await page.addInitScript(() => {
      const original = document.startViewTransition.bind(document);
      document.startViewTransition = (update) => {
        const root = document.documentElement;
        root.dataset.transitionCount = String(Number(root.dataset.transitionCount ?? 0) + 1);
        return original(update);
      };
    });
    await page.goto(encoded);
    await waitForHydratedReport(page);
    const dialog = sessionDialogOf(page);
    await expect(dialog).toBeVisible();

    await dialog.getByRole('button', { name: 'Close session details', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => new URL(page.url()).pathname).toBe('/');

    // As from the canonical address: closing the panel is a move inside the report, not a change
    // of destination, so no cross-destination transition plays over the mounted report.
    await expect(page.locator('html')).not.toHaveAttribute('data-transition-count');

    // Positive control: leaving the report for a management destination through the desktop rail
    // must transition, so the counter above is live and its silence on Close is not vacuous.
    await page
      .locator('[data-app-navigation="desktop"][data-hydrated="true"]')
      .getByRole('link', { name: 'Sources', exact: true })
      .click();
    await expect(page.getByRole('heading', { level: 1, name: 'Sources' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-transition-count', '1');
  });

  // The browser failure gate refuses an unannounced document 404 and only the server marks its own
  // not-found fixture, so this row reads the server-rendered shell: the rail and the title the
  // document carries before hydration, from the same routed reading.
  test('marks no destination on a not-found address below Skills', async ({ request }) => {
    const response = await request.get('/skills/a/b/c/d');
    expect(response.status()).toBe(404);
    const html = await response.text();
    const head = html.slice(html.indexOf('<head'), html.indexOf('</head>'));

    expect(head).toContain('<title>Not found · ai-usage</title>');
    expect(html).toContain('data-app-navigation="desktop"');
    expect(html).not.toContain('aria-current="page"');
    // The mobile bar is in the same document (CSS alone hides it above `md`): its Manage button,
    // which stands for the management destinations, is not marked either.
    const mobileBar = html.slice(html.indexOf('data-app-navigation="mobile"'));
    expect(mobileBar.slice(0, mobileBar.indexOf('</nav>'))).toContain('Manage');
  });
});
