import type { Page } from '@playwright/test';
import { expect, openHydratedReport, test } from './browser-test';

/**
 * The shell navigation has two shapes: hidden below `md` (the mobile bar takes over), and from `md`
 * up a floating 56px icon dock, 14px off the left edge and vertically centred, with the content
 * offset by 14 + 56 + 14 = 84px. Both edges of the breakpoint and the widths the old labelled rail
 * used to take over at are exercised, so a stray wider layout cannot come back unnoticed.
 *
 * Geometry rather than a screenshot on purpose: the numbers here are the layout contract
 * (`app-navigation.svelte` dock and the `app-shell.svelte` offset that mirrors it), and a pixel diff
 * would fail on unrelated content churn while saying nothing about the dock.
 */
const DOCK_WIDTH_PX = 56;
const DOCK_INSET_PX = 14;
const CONTENT_OFFSET_PX = 84;
const VIEWPORT_HEIGHT_PX = 900;
const ANY_VALUE_PATTERN = /./;

const DOCK_SCENARIOS = [
  { docked: false, width: 390 },
  { docked: false, width: 767 },
  { docked: true, width: 768 },
  { docked: true, width: 900 },
  { docked: true, width: 1024 },
  { docked: true, width: 1279 },
  { docked: true, width: 1280 },
  { docked: true, width: 1440 },
  { docked: true, width: 1920 },
] as const;

for (const scenario of DOCK_SCENARIOS) {
  test(`reserves the shell dock column without overflow at ${scenario.width}px`, async ({ page }) => {
    await page.setViewportSize({ height: VIEWPORT_HEIGHT_PX, width: scenario.width });
    await openHydratedReport(page);

    const dock = page.locator('[data-app-navigation="desktop"]');
    const content = page.locator('[data-app-shell-content]');

    if (scenario.docked) {
      await expect(dock).toBeVisible();
      const dockBox = await dock.boundingBox();
      expect(dockBox?.width).toBe(DOCK_WIDTH_PX);
      expect(dockBox?.x).toBe(DOCK_INSET_PX);
      // Detached and centred: the page shows above and below it.
      const top = dockBox?.y ?? 0;
      const bottom = VIEWPORT_HEIGHT_PX - top - (dockBox?.height ?? 0);
      expect(top).toBeGreaterThanOrEqual(DOCK_INSET_PX);
      expect(Math.abs(top - bottom)).toBeLessThanOrEqual(1);
      await expect(dock).toHaveCSS('position', 'fixed');
      await expect(dock).toHaveCSS('border-top-left-radius', '16px');
      // The offset mirrors the dock. If the two ever disagree the dock overlaps the report or leaves
      // a dead gutter, and neither shows up in a dock-only assertion.
      expect(await content.evaluate((node) => Number.parseFloat(getComputedStyle(node).marginLeft))).toBe(
        CONTENT_OFFSET_PX,
      );
    } else {
      await expect(dock).toBeHidden();
      // The dock is out, so the content must not keep paying for a column that is not there.
      expect(await content.evaluate((node) => Number.parseFloat(getComputedStyle(node).marginLeft))).toBe(0);
    }

    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
    ).toBe(true);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollbarGutter)).toBe('stable');
  });
}

const dockMaterial = (page: Page) =>
  page.locator('[data-app-navigation="desktop"]').evaluate((node) => {
    const style = getComputedStyle(node);
    // A computed colour reads `rgb(r, g, b)` when opaque and `rgba(r, g, b, a)` (or a `color()`
    // form with ` / a`) when it is not.
    const translucent = style.backgroundColor.startsWith('rgba(') || style.backgroundColor.includes(' / ');
    return { backdropFilter: style.backdropFilter, translucent };
  });

test('the dock is an opaque surface in light, frosted glass in dark, and opaque again in forced colours', async ({
  page,
}) => {
  await page.setViewportSize({ height: VIEWPORT_HEIGHT_PX, width: 1280 });
  await page.emulateMedia({ colorScheme: 'light' });
  await openHydratedReport(page);
  expect(await dockMaterial(page)).toEqual({ backdropFilter: 'none', translucent: false });

  // The OS preference alone must reach the dark material: no theme is pinned on the page here.
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', ANY_VALUE_PATTERN);
  expect(await dockMaterial(page)).toEqual({ backdropFilter: 'blur(18px) saturate(1.4)', translucent: true });

  await page.emulateMedia({ colorScheme: 'dark', forcedColors: 'active' });
  expect(await dockMaterial(page)).toEqual({ backdropFilter: 'none', translucent: false });
});
