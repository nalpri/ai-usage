import type { Locator, Page } from '@playwright/test';
import { expect, openHydratedReport, test } from './browser-test';
import { capturePlan073Smoke } from './plan073-smoke';

const MOBILE_DRAWER_VIEWPORT = { height: 844, width: 390 } as const;
const DESKTOP_DRAWER_VIEWPORT = { height: 900, width: 1280 } as const;
const EXPAND_CAMPAIGN_BUTTON_PATTERN = /^Expand campaign /;
const LOAD_MORE_CAMPAIGN_BUTTON_PATTERN = /^Load more sessions in /;
const SESSION_POSITION_PATTERN = /\/|matching sessions/;

type SessionDrawerViewport = 'desktop' | 'mobile';

const openBuildReportRootSession = async (page: Page, viewport: SessionDrawerViewport): Promise<Locator> => {
  const surface = page.locator(`[data-session-surface="${viewport}"]`);
  const campaignRow = surface
    .locator('[data-depth="0"][data-session-row-id]')
    .filter({ hasText: 'Build report UI' })
    .first();
  await expect(campaignRow).toBeVisible();
  const trigger =
    viewport === 'mobile'
      ? campaignRow.getByRole('button', { exact: true, name: 'Inspect session: Build report UI' })
      : campaignRow;
  await trigger.focus();
  await trigger.click();
  return trigger;
};

const visibleDrawerControls = (drawer: Locator): Locator =>
  drawer
    .locator(
      'button:not([disabled]), a[href], summary, input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )
    .visible();

const captureLifecycleWarnings = (page: Page): (() => readonly string[]) => {
  const warnings: string[] = [];
  page.on('console', (message) => {
    if (!message.text().includes('derived_inert')) {
      return;
    }
    const location = message.location();
    warnings.push(`${location.url}:${location.lineNumber}:${location.columnNumber} ${message.text()}`);
  });
  return () => warnings;
};

const captureResizeObserverLoopMessages = (page: Page): (() => readonly string[]) => {
  const messages: string[] = [];
  page.on('console', (message) => {
    if (message.text().includes('ResizeObserver loop')) {
      messages.push(message.text());
    }
  });
  page.on('pageerror', (error) => {
    if (error.message.includes('ResizeObserver loop')) {
      messages.push(error.message);
    }
  });
  return () => messages;
};

const startSelectionCloseCounter = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const slot = document.querySelector('[data-session-detail-slot]');
    if (!slot) {
      throw new Error('Session detail slot is unavailable');
    }
    const closeState = { count: 0 };
    Reflect.set(globalThis, '__aiUsageSessionCloseState', closeState);
    new MutationObserver(() => {
      if (!slot.hasAttribute('data-selected-row-id')) {
        closeState.count += 1;
      }
    }).observe(slot, { attributeFilter: ['data-selected-row-id'], attributes: true });
  });
};

const selectionCloseCount = async (page: Page): Promise<number> =>
  await page.evaluate(() => {
    const closeState: unknown = Reflect.get(globalThis, '__aiUsageSessionCloseState');
    if (!(typeof closeState === 'object' && closeState !== null && 'count' in closeState)) {
      throw new Error('Session close counter is unavailable');
    }
    return Number(Reflect.get(closeState, 'count'));
  });

const viewportCases = [
  // The analysis toolbar occupies one row at 1024px and two at 960px.
  ...[1024, 960].map((width) => ({
    height: 900,
    maximumRowHeight: 96,
    minimumRowHeight: 43,
    mode: 'desktop' as const,
    rowSelector: 'tr[data-index]',
    width,
  })),
  {
    height: 844,
    maximumRowHeight: 228,
    minimumRowHeight: 228,
    mode: 'mobile',
    rowSelector: 'li[data-index]',
    width: 390,
  },
] as const;

test('keeps a paged expanded campaign inside the single Sessions scroll container', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1024 });
  await openHydratedReport(page, '/');
  await page.addScriptTag({
    type: 'module',
    url: '/src/lib/features/sessions/table/session-table.e2e-fixture.ts',
  });
  await expect(page.locator('[data-session-table-browser-fixture="paged-campaign"]')).toBeVisible();

  const surface = page.locator('[data-session-surface="desktop"]');
  const expandCampaign = surface.getByRole('button', { name: EXPAND_CAMPAIGN_BUTTON_PATTERN }).first();
  await expect(expandCampaign).toBeVisible();
  await expandCampaign.click();
  const loadMore = page.getByRole('button', { name: LOAD_MORE_CAMPAIGN_BUTTON_PATTERN });
  await expect(loadMore).toBeVisible();

  await expect
    .poll(
      async () =>
        await page.evaluate(() => {
          const sessionSurface = document.querySelector<HTMLElement>('[data-session-surface="desktop"]');
          const pagingButton = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
            button.textContent?.startsWith('Load more sessions in '),
          );
          const tableHeader = sessionSurface?.querySelector('thead');
          if (!(sessionSurface && pagingButton?.parentElement && tableHeader)) {
            throw new Error('Paged campaign geometry is unavailable');
          }
          const surfaceRect = sessionSurface.getBoundingClientRect();
          const controlRect = pagingButton.parentElement.getBoundingClientRect();
          const visibleBodyTop = Math.max(surfaceRect.top, tableHeader.getBoundingClientRect().bottom);
          const fullyVisibleBodyRows = [...sessionSurface.querySelectorAll('tbody tr[data-session-row-id]')].filter(
            (row) => {
              const rowRect = row.getBoundingClientRect();
              return rowRect.top >= visibleBodyTop - 1 && rowRect.bottom <= surfaceRect.bottom + 1;
            },
          ).length;
          const surfaceMaximumScrollTop = sessionSurface.scrollHeight - sessionSurface.clientHeight;
          return {
            atLeastThreeFullyVisibleBodyRows: fullyVisibleBodyRows >= 3,
            controlAfterSurface: controlRect.top >= surfaceRect.bottom - 1,
            controlFullyVisible: controlRect.bottom <= window.innerHeight,
            controlHeight: Math.round(controlRect.height),
            documentMaximumScrollTop: document.documentElement.scrollHeight - window.innerHeight,
            fullyVisibleBodyRows,
            surfaceMaximumScrollTop,
            surfaceScrollable: surfaceMaximumScrollTop > 0,
          };
        }),
    )
    .toMatchObject({
      atLeastThreeFullyVisibleBodyRows: true,
      controlAfterSurface: true,
      controlFullyVisible: true,
      controlHeight: 54,
      documentMaximumScrollTop: 0,
      fullyVisibleBodyRows: expect.any(Number),
      surfaceMaximumScrollTop: expect.any(Number),
      surfaceScrollable: true,
    });
});

test('anchors the virtual Session viewport inside the screen on desktop and mobile', async ({ page }) => {
  const resizeObserverLoopMessages = captureResizeObserverLoopMessages(page);
  for (const viewportCase of viewportCases) {
    await page.setViewportSize({ height: viewportCase.height, width: viewportCase.width });
    await openHydratedReport(page, '/?tab=sessions');

    const surface = page.locator(`[data-session-surface="${viewportCase.mode}"]`);
    const regionStart = page.locator('[data-session-region-start]');
    await expect(surface).toBeVisible();
    await expect(regionStart).toBeVisible();

    await expect
      .poll(
        async () =>
          await surface.evaluate((element, currentViewport) => {
            const rect = element.getBoundingClientRect();
            const regionRect = document.querySelector('[data-session-region-start]')?.getBoundingClientRect();
            const navRect = document.querySelector('[data-app-navigation="mobile"]')?.getBoundingClientRect();
            const isDesktop = currentViewport.mode === 'desktop';
            const regionDocumentTop = regionRect ? regionRect.top + window.scrollY : Number.NaN;
            return {
              activeElementInsideRegion: Boolean(document.activeElement?.closest('[data-session-region-start]')),
              atLeastMinimumRows: element.clientHeight >= currentViewport.minimumRowHeight * (isDesktop ? 3 : 1),
              // Six complete body rows, not six row-heights of container: the header lives in the surface too.
              sixBodyRowsVisible:
                !isDesktop ||
                [...element.querySelectorAll('tr[data-index]')].filter((row) => {
                  const rowRect = row.getBoundingClientRect();
                  return rowRect.top >= rect.top - 1 && rowRect.bottom <= rect.bottom + 1;
                }).length >= Math.min(6, element.querySelectorAll('tr[data-index]').length),
              desktopBottomGap:
                !isDesktop || (window.innerHeight - rect.bottom >= 24 && window.innerHeight - rect.bottom <= 48),
              maxHeight: getComputedStyle(element).maxHeight,
              mobileRegionAnchored: isDesktop || Boolean(regionRect && Math.abs(regionRect.top) <= 2),
              mobileScrollRangeEndsAtAnchor:
                isDesktop ||
                Math.abs(document.documentElement.scrollHeight - window.innerHeight - regionDocumentTop) <= 2,
              mobileSurfaceAboveNavigation: isDesktop || Boolean(navRect && rect.bottom <= navRect.top),
              mobileWindowScrolled: isDesktop || window.scrollY > 0,
              minHeight: getComputedStyle(element).minHeight,
              overflowAnchor: getComputedStyle(element).overflowAnchor,
              regionStartsInViewport: Boolean(regionRect && regionRect.top >= -1),
              singleScrollContainer: !isDesktop || document.documentElement.scrollHeight <= window.innerHeight + 1,
              surfaceStartsInViewport: rect.top >= 0 && rect.top < window.innerHeight,
              windowAtTop: !isDesktop || window.scrollY === 0,
            };
          }, viewportCase),
      )
      .toEqual({
        activeElementInsideRegion: false,
        atLeastMinimumRows: true,
        desktopBottomGap: true,
        maxHeight: 'none',
        mobileRegionAnchored: true,
        mobileScrollRangeEndsAtAnchor: true,
        mobileSurfaceAboveNavigation: true,
        mobileWindowScrolled: true,
        minHeight: '0px',
        overflowAnchor: 'none',
        regionStartsInViewport: true,
        singleScrollContainer: true,
        sixBodyRowsVisible: true,
        surfaceStartsInViewport: true,
        windowAtTop: true,
      });

    const rowHeight = await surface
      .locator(viewportCase.rowSelector)
      .first()
      .evaluate((row) => Math.round(row.getBoundingClientRect().height));
    expect(rowHeight).toBeGreaterThanOrEqual(viewportCase.minimumRowHeight);
    expect(rowHeight).toBeLessThanOrEqual(viewportCase.maximumRowHeight);

    if (viewportCase.mode === 'desktop') {
      // Probe the actual export toolbar and table stack used by production.
      await expect(page.locator('[data-session-table-owner]')).toHaveCount(1);
      const gaps = await page.locator('[data-session-table-owner]').evaluate((owner) => {
        const output = owner.closest('[data-report-complete-output]');
        if (!(output && owner.parentElement)) {
          throw new Error('Report stack is missing');
        }
        return { original: getComputedStyle(output).rowGap, wrapped: getComputedStyle(owner.parentElement).rowGap };
      });
      expect(gaps).toEqual({ original: '14px', wrapped: '10px' });
      const exportToolbar = page.locator('[data-sessions-export]');
      await expect(exportToolbar).toHaveCount(1);
      expect(
        await exportToolbar.evaluate(
          (element) =>
            element.parentElement === document.querySelector('[data-session-table-owner]')?.parentElement &&
            element.nextElementSibling?.matches('[data-session-table-owner]'),
        ),
      ).toBe(true);
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          }),
      );
      const initialSurfaceHeight = await surface.evaluate((element) => element.clientHeight);
      await page.evaluate(() => {
        const exportAnchor = document.querySelector('[data-sessions-export]');
        if (!exportAnchor?.parentElement) {
          throw new Error('Sessions export toolbar is unavailable');
        }
        const rowGap = Number.parseFloat(getComputedStyle(exportAnchor.parentElement).rowGap);
        if (!Number.isFinite(rowGap)) {
          throw new Error('Sessions export toolbar has no measurable row gap');
        }
        const probe = document.createElement('div');
        probe.dataset.sessionGeometryProbe = 'true';
        probe.style.height = '80px';
        probe.style.flex = '0 0 80px';
        // Adding a grid sibling also adds one fixture row gap. Cancel only that
        // gap so the external chrome mutation remains the probe's locked 80 px.
        probe.style.marginBlockEnd = `${-rowGap}px`;
        exportAnchor.parentElement.insertBefore(probe, exportAnchor);
      });
      const geometryProbe = page.locator('[data-session-geometry-probe]');
      await expect(geometryProbe).toHaveCount(1);
      expect(Math.round((await geometryProbe.boundingBox())?.height ?? 0)).toBe(80);
      expect(
        await geometryProbe.evaluate(
          (element) =>
            element.parentElement === document.querySelector('[data-sessions-export]')?.parentElement &&
            element.nextElementSibling?.matches('[data-sessions-export]'),
        ),
      ).toBe(true);
      await expect
        .poll(
          async () =>
            await surface.evaluate(
              (element, expectedHeight) => ({
                heightDroppedByProbe: Math.abs(element.clientHeight - (expectedHeight - 80)) <= 2,
                singleScrollContainer: document.documentElement.scrollHeight <= window.innerHeight + 1,
              }),
              initialSurfaceHeight,
            ),
        )
        .toEqual({ heightDroppedByProbe: true, singleScrollContainer: true });
      await geometryProbe.evaluate((element) => element.remove());
      await expect
        .poll(async () => await surface.evaluate((element) => element.clientHeight))
        .toBe(initialSurfaceHeight);
      await expect(exportToolbar).toBeVisible();
    }

    await page.setViewportSize({
      height: viewportCase.mode === 'desktop' ? 220 : 300,
      width: viewportCase.width,
    });
    await page.evaluate(() =>
      document.querySelector('[data-session-region-start]')?.scrollIntoView({ block: 'start' }),
    );
    await expect
      .poll(async () => await surface.evaluate((element) => element.scrollHeight > element.clientHeight))
      .toBe(true);
    const outerScrollPosition = await page.evaluate(() => window.scrollY);
    expect(outerScrollPosition).toBeGreaterThan(0);
    await surface.evaluate((element) => {
      element.scrollTop = Math.min(40, element.scrollHeight - element.clientHeight);
    });
    await expect.poll(async () => await surface.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.scrollY)).toBe(outerScrollPosition);
  }
  expect(resizeObserverLoopMessages()).toEqual([]);
});

test('keeps the tablet Sessions table inside its horizontal scroll surface', async ({ page }) => {
  await page.setViewportSize({ height: 1024, width: 768 });
  await openHydratedReport(page, '/?tab=sessions');

  const surface = page.locator('[data-session-surface="desktop"]');
  await expect(surface).toBeVisible();
  await expect
    .poll(
      async () =>
        await surface.evaluate((element) => ({
          documentFitsViewport: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
          ownsHorizontalOverflow: element.scrollWidth > element.clientWidth,
          surfaceFitsViewport: element.getBoundingClientRect().right <= document.documentElement.clientWidth + 1,
        })),
    )
    .toEqual({
      documentFitsViewport: true,
      ownsHorizontalOverflow: true,
      surfaceFitsViewport: true,
    });
});

test('keeps the document height still while the Session surface is scrolled past', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1440 });
  await openHydratedReport(page);
  await page.getByRole('link', { exact: true, name: 'Sessions' }).first().click();
  await expect(page.locator('[data-session-region-start]')).toBeAttached();

  const measure = () =>
    page.evaluate(() => {
      const surface = [...document.querySelectorAll<HTMLElement>('*')].find((node) =>
        node.style.getPropertyValue('--session-surface-height'),
      );
      return {
        documentHeight: document.documentElement.scrollHeight,
        scrollY: Math.round(window.scrollY),
        surfaceHeight: surface ? Math.round(surface.getBoundingClientRect().height) : null,
      };
    });

  const initial = await measure();
  expect(initial.surfaceHeight).not.toBeNull();
  expect(initial.documentHeight).toBe(900);

  // At rest the document is exactly one viewport tall, so every requested page
  // position below is clamped to 0 while the surface height stays fixed.
  for (const target of [120, 320, 560, 800, 320, 0]) {
    await page.evaluate((y) => window.scrollTo(0, y), target);
    await page.waitForTimeout(200);
    const reading = await measure();
    expect(reading.documentHeight, `at ${target}`).toBe(initial.documentHeight);
    expect(reading.surfaceHeight, `at ${target}`).toBe(initial.surfaceHeight);
    // The requested position is reachable, rather than being clamped by a page
    // that grew while the scroll was applied.
    expect(reading.scrollY, `at ${target}`).toBe(Math.min(target, initial.documentHeight - 900));
  }
});

test('keeps the mobile Session drawer modal, trapped, safe, and restorable', async ({ page }, testInfo) => {
  const lifecycleWarnings = captureLifecycleWarnings(page);
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.setViewportSize(MOBILE_DRAWER_VIEWPORT);
  await openHydratedReport(page, '/?tab=sessions');

  const sessionTrigger = await openBuildReportRootSession(page, 'mobile');

  const drawer = page.getByRole('dialog', { name: 'Session details' });
  const backdrop = page.locator('[data-scope="drawer"][data-part="backdrop"][data-state="open"]');
  const closeButton = drawer.getByRole('button', { name: 'Close session details' });
  const drawerHeader = drawer.locator('[data-session-drawer-header]');
  const drawerBody = drawer.locator('[data-session-drawer-body]');
  const drawerNavigation = drawer.locator('[data-session-drawer-navigation]');
  await expect(drawer).toBeVisible();
  await expect(page.locator('[data-scope="drawer"][data-part="content"][data-state="open"]')).toHaveCount(1);
  await expect(drawer).toHaveAttribute('aria-modal', 'true');
  await expect(backdrop).toBeVisible();
  await expect(closeButton).toBeFocused();
  await expect(drawer).toHaveCSS('animation-name', 'none');
  expect(lifecycleWarnings(), 'after the initial mobile Drawer opens').toEqual([]);

  const geometry = await drawer.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      bottom: Math.round(rect.bottom),
      layoutWidth: Math.min(document.documentElement.clientWidth, document.documentElement.scrollWidth),
      left: Math.round(rect.left),
      pageHasHorizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      right: Math.round(rect.right),
      width: Math.round(rect.width),
    };
  });
  expect(geometry).toMatchObject({
    bottom: MOBILE_DRAWER_VIEWPORT.height,
    left: 0,
    pageHasHorizontalOverflow: false,
  });
  expect(geometry.layoutWidth).toBeLessThanOrEqual(MOBILE_DRAWER_VIEWPORT.width);
  expect(geometry.right).toBe(geometry.layoutWidth);
  expect(geometry.width).toBe(geometry.layoutWidth);

  const layers = await page.evaluate(() => {
    const zIndexOf = (selector: string): number => {
      const element = document.querySelector(selector);
      return element ? Number(getComputedStyle(element).zIndex) : Number.NaN;
    };
    return {
      backdrop: zIndexOf('[data-scope="drawer"][data-part="backdrop"][data-state="open"]'),
      content: zIndexOf('[data-scope="drawer"][data-part="content"][data-state="open"]'),
      navigation: zIndexOf('[data-app-navigation="mobile"]'),
    };
  });
  expect(layers.backdrop).toBeGreaterThan(layers.navigation);
  expect(layers.content).toBeGreaterThan(layers.navigation);

  const headerGeometry = await drawerHeader.evaluate((element) => ({
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
  }));
  expect(headerGeometry.scrollWidth).toBeLessThanOrEqual(headerGeometry.clientWidth + 1);
  const navigationGeometry = await drawerNavigation.evaluate((element) => ({
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
    whiteSpace: getComputedStyle(element).whiteSpace,
  }));
  expect(navigationGeometry.scrollWidth).toBeLessThanOrEqual(navigationGeometry.clientWidth + 1);
  expect(navigationGeometry.whiteSpace).toBe('nowrap');
  const headerControlGeometry = await drawerHeader
    .locator('button')
    .visible()
    .evaluateAll((elements) =>
      elements.map((element) => {
        const rect = element.getBoundingClientRect();
        return { height: Math.round(rect.height), width: Math.round(rect.width) };
      }),
    );
  expect(headerControlGeometry.length).toBeGreaterThanOrEqual(3);
  expect(headerControlGeometry.every(({ height, width }) => height >= 44 && width >= 44)).toBe(true);
  const bodyControlGeometry = await drawerBody
    .locator('button, a[href], summary, input, select, textarea')
    .visible()
    .evaluateAll((elements) =>
      elements.map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          height: Math.round(rect.height),
          name: element.getAttribute('aria-label') ?? element.textContent?.trim() ?? '',
          ordinaryAction: element.matches('button, a[href]'),
          tagName: element.tagName,
          width: Math.round(rect.width),
        };
      }),
    );
  expect(bodyControlGeometry.length).toBeGreaterThan(0);
  expect(
    bodyControlGeometry.filter(({ height, ordinaryAction, width }) =>
      ordinaryAction ? height < 44 || width < 44 : height < 44,
    ),
  ).toEqual([]);
  expect(
    await drawerBody.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        hasSafeAreaSyntax: CSS.supports('padding-bottom', 'env(safe-area-inset-bottom)'),
        minimumBottomPadding: Number.parseFloat(style.paddingBottom) >= 16,
        scrollableOverflow: style.overflowY === 'auto' || style.overflowY === 'scroll',
      };
    }),
  ).toEqual({ hasSafeAreaSyntax: true, minimumBottomPadding: true, scrollableOverflow: true });

  const focusableControls = visibleDrawerControls(drawer);
  const focusableCount = await focusableControls.count();
  expect(focusableCount).toBeGreaterThan(1);
  await focusableControls.first().focus();
  await page.keyboard.press('Shift+Tab');
  await expect(focusableControls.last()).toBeFocused();
  await focusableControls.last().focus();
  await page.keyboard.press('Tab');
  await expect(focusableControls.first()).toBeFocused();
  await page
    .locator('[data-app-navigation="mobile"] a')
    .first()
    .evaluate((element) => (element as HTMLElement).focus());
  await expect
    .poll(async () => await drawer.evaluate((element) => element.contains(document.activeElement)))
    .toBe(true);
  expect(lifecycleWarnings(), 'after the mobile focus trap checks').toEqual([]);

  const detailHintTrigger = drawer.getByRole('button', { name: 'About Total tokens' });
  await detailHintTrigger.click();
  const detailHint = page.locator('[data-scope="popover"][data-part="content"][data-state="open"]');
  await expect(detailHint).toBeVisible();
  expect(Number(await detailHint.evaluate((element) => getComputedStyle(element).zIndex))).toBeGreaterThan(
    layers.content,
  );
  await page.keyboard.press('Escape');
  await expect(detailHint).toBeHidden();
  await expect(drawer).toBeVisible();
  await expect(detailHintTrigger).toBeFocused();
  expect(lifecycleWarnings(), 'after the nested detail Popover closes').toEqual([]);

  await drawer.focus();
  const initialNavigationLabel = await drawerNavigation.getAttribute('aria-label');
  expect(initialNavigationLabel).not.toBeNull();
  await expect(drawer.getByRole('button', { name: 'Next session (j)' })).toBeEnabled();
  await page.keyboard.press('j');
  // Sessions traverses individual matches, including children of a collapsed campaign.
  await expect(drawer.getByText('Review analytics model', { exact: true }).first()).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Previous session (k)' })).toBeEnabled();
  await page.keyboard.press('k');
  await expect(drawer.getByText('Build report UI', { exact: true }).first()).toBeVisible();
  await expect(drawerNavigation).toHaveAttribute('aria-label', initialNavigationLabel ?? '');
  expect(lifecycleWarnings(), 'after mobile j/k navigation').toEqual([]);
  await capturePlan073Smoke(page, testInfo, 'step7-drawer-390x844-light');

  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(sessionTrigger).toBeFocused();
  expect(lifecycleWarnings(), 'after the light mobile Drawer closes').toEqual([]);

  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await sessionTrigger.click();
  await expect(drawer).toBeVisible();
  await expect(closeButton).toBeFocused();
  expect(lifecycleWarnings(), 'after the dark mobile Drawer opens').toEqual([]);
  await capturePlan073Smoke(page, testInfo, 'step7-drawer-390x844-dark');

  await page.setViewportSize({ height: 900, width: 1024 });
  await expect(drawer).toHaveAttribute('aria-modal', 'false');
  await expect(backdrop).toHaveCount(0);
  await expect(page.locator('[data-scope="drawer"][data-part="content"][data-state="open"]')).toHaveCount(1);
  const overviewLink = page.getByRole('link', { exact: true, name: 'Overview' }).first();
  await overviewLink.focus();
  await expect(overviewLink).toBeFocused();
  await expect(drawer).toBeVisible();
  expect(lifecycleWarnings(), 'after the open Drawer becomes desktop non-modal').toEqual([]);

  await page.setViewportSize(MOBILE_DRAWER_VIEWPORT);
  await expect(drawer).toHaveAttribute('aria-modal', 'true');
  await expect(backdrop).toBeVisible();
  await expect(page.locator('[data-scope="drawer"][data-part="content"][data-state="open"]')).toHaveCount(1);
  const mobileOverviewLink = page.locator('[data-app-navigation="mobile"] a').first();
  await mobileOverviewLink.evaluate((element) => (element as HTMLElement).focus());
  await expect
    .poll(async () => await drawer.evaluate((element) => element.contains(document.activeElement)))
    .toBe(true);
  expect(lifecycleWarnings(), 'after the open Drawer becomes mobile modal again').toEqual([]);

  await startSelectionCloseCounter(page);
  await closeButton.click();
  await expect(drawer).toBeHidden();
  await expect(sessionTrigger).toBeFocused();
  await expect.poll(async () => await selectionCloseCount(page)).toBe(1);
  expect(lifecycleWarnings()).toEqual([]);
});

test('returns from a collapsed child after opening a campaign URL directly', async ({ page }) => {
  await openHydratedReport(page, '/?tab=sessions');
  await openBuildReportRootSession(page, 'desktop');
  const drawer = page.getByRole('dialog', { name: 'Session details' });
  await expect(drawer).toBeVisible();
  const campaignUrl = page.url();
  expect(new URL(campaignUrl).pathname.startsWith('/campaigns/')).toBe(true);

  // Give the direct address a non-report predecessor. Closing must replace the entry.
  await page.goto('/sources');
  const previousUrl = page.url();
  await openHydratedReport(page, campaignUrl);
  await expect(drawer.getByRole('button', { name: 'Next session (j)' })).toBeEnabled();
  await drawer.focus();
  await page.keyboard.press('j');
  await expect(drawer.getByText('Review analytics model', { exact: true }).first()).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Previous session (k)' })).toBeEnabled();
  await page.keyboard.press('k');
  await expect(page).toHaveURL(campaignUrl);
  await expect(drawer.getByText('Build report UI', { exact: true }).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect.poll(() => new URL(page.url()).pathname).toBe('/');
  await page.goBack();
  await expect(page).toHaveURL(previousUrl);
});

test('keeps the desktop Session drawer nonmodal and outside-focus friendly', async ({ page }, testInfo) => {
  const lifecycleWarnings = captureLifecycleWarnings(page);
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.setViewportSize(DESKTOP_DRAWER_VIEWPORT);
  await openHydratedReport(page, '/?tab=sessions');

  const sessionTrigger = await openBuildReportRootSession(page, 'desktop');

  const drawer = page.getByRole('dialog', { name: 'Session details' });
  await expect(drawer).toBeVisible();
  await expect(drawer).toHaveAttribute('aria-modal', 'false');
  await expect(page.locator('[data-scope="drawer"][data-part="backdrop"]')).toHaveCount(0);
  await expect(sessionTrigger).toBeFocused();
  const desktopGeometry = await drawer.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      bottom: Math.round(rect.bottom),
      layoutRight: Math.min(document.documentElement.clientWidth, document.documentElement.scrollWidth),
      right: Math.round(rect.right),
      top: Math.round(rect.top),
      width: Math.round(rect.width),
    };
  });
  expect(desktopGeometry).toMatchObject({
    bottom: DESKTOP_DRAWER_VIEWPORT.height,
    top: 0,
    // The reading panel keeps 360px of the report visible so rows stay clickable beside it.
    width: DESKTOP_DRAWER_VIEWPORT.width - 360,
  });
  expect(desktopGeometry.right).toBe(desktopGeometry.layoutRight);
  const actionGeometry = await drawer
    .locator('[data-session-drawer-header] button')
    .visible()
    .evaluateAll((elements) =>
      elements.map((element) => {
        const rect = element.getBoundingClientRect();
        return { height: Math.round(rect.height), width: Math.round(rect.width) };
      }),
    );
  expect(actionGeometry.length).toBeGreaterThanOrEqual(3);
  expect(actionGeometry.every(({ height, width }) => height >= 44 && width >= 44)).toBe(true);
  const drawerHeader = drawer.locator('[data-session-drawer-header]');
  const drawerPosition = drawerHeader.locator('[data-session-drawer-position]');
  await expect(drawerPosition).toHaveText(SESSION_POSITION_PATTERN);
  const headerContentGeometry = await drawerHeader.evaluate((header) => {
    const badge = header.querySelector('[data-session-drawer-harness] > *');
    const position = header.querySelector('[data-session-drawer-position]');
    const navigation = header.querySelector('[data-session-drawer-navigation]');
    if (!(badge instanceof HTMLElement && position instanceof HTMLElement && navigation instanceof HTMLElement)) {
      throw new Error('Expected the drawer header badge, position label, and navigation');
    }
    const badgeBox = badge.getBoundingClientRect();
    return {
      badgeClipped: badge.scrollWidth > badge.clientWidth + 1,
      badgeRight: Math.round(badgeBox.right),
      badgeWidth: Math.round(badgeBox.width),
      headerOverflows: header.scrollWidth > header.clientWidth + 1,
      navigationOverflows: navigation.scrollWidth > navigation.clientWidth + 1,
      positionLeft: Math.round(position.getBoundingClientRect().left),
    };
  });
  expect(headerContentGeometry.badgeClipped).toBe(false);
  expect(headerContentGeometry.badgeWidth).toBeGreaterThan(40);
  expect(headerContentGeometry.badgeRight).toBeLessThanOrEqual(headerContentGeometry.positionLeft);
  expect(headerContentGeometry.navigationOverflows).toBe(false);
  expect(headerContentGeometry.headerOverflows).toBe(false);
  await capturePlan073Smoke(page, testInfo, 'step7-drawer-1280x900-light');

  const overviewLink = page.getByRole('link', { exact: true, name: 'Overview' }).first();
  await overviewLink.focus();
  await expect(overviewLink).toBeFocused();
  await expect(drawer).toBeVisible();
  await startSelectionCloseCounter(page);
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(sessionTrigger).toBeFocused();
  await expect.poll(async () => await selectionCloseCount(page)).toBe(1);
  expect(lifecycleWarnings()).toEqual([]);
});
