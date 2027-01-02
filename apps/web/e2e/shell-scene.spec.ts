import { collectionSourceDefinitions } from '@ai-usage/report-core/source-control';
import type { Locator, Page } from '@playwright/test';
import {
  expect,
  openHydratedReport,
  test,
  waitForFocusedReportSettled,
  waitForHydratedNavigation,
} from './browser-test';
import { apiPath } from './web-api';

/**
 * The ridgeline scene behind the shell (`ridgeline-scene.svelte`): the inert artwork and its separate range inspector.
 * Every wait is on the scene's own paint signal (`data-scene-painted`, `data-scene-range`) or on the
 * page's frames, never on a timeout.
 */
const PAINT_KEY = /.+/;
const GROUND_PATTERN = /-g(\d+)t/;
const PILOT_URL = /view=pilot/;
const WORK_PATH = /\/work/;
const DAYS_DRAWN = /^\d+$/;
const BLUR_PATTERN = /blur\(([\d.]+)px\)/;
/**
 * A stroked ridgeline pixel: nearly opaque and lit. The glow halo never exceeds an alpha of 0.3 and
 * the night under each row is dark, so neither passes on its own; only the stroked lines (and the
 * range's lit crest) do.
 */
const STROKE = { minAlpha: 140, minChannel: 110 } as const;
/** Far fewer than a stroked terrain paints, far more than any unstroked paint reaches. */
const MIN_STROKE_PIXELS = 1500;

const sceneOf = (page: Page): Locator => page.locator('[data-ridgeline-scene]');

const pinTheme = async (page: Page, theme: 'dark' | 'light'): Promise<void> => {
  await page.addInitScript((value) => localStorage.setItem('ai-usage-theme', value), theme);
};

const frames = (page: Page, count = 2): Promise<void> =>
  page.evaluate(
    (total) =>
      new Promise<void>((resolve) => {
        let left = total;
        const step = (): void => {
          left -= 1;
          if (left <= 0) {
            resolve();
          } else {
            requestAnimationFrame(step);
          }
        };
        requestAnimationFrame(step);
      }),
    count,
  );

/** The paint key once the page has stopped moving the scene: three frames apart, the same key. */
const settledKey = async (page: Page): Promise<string> => {
  const scene = sceneOf(page);
  await expect(scene).toHaveAttribute('data-scene-painted', PAINT_KEY);
  let settled = '';
  await expect
    .poll(async () => {
      const before = await scene.getAttribute('data-scene-painted');
      await frames(page, 3);
      const after = await scene.getAttribute('data-scene-painted');
      settled = after ?? '';
      return before !== null && before === after;
    })
    .toBe(true);
  return settled;
};

const groundOf = (key: string): number => Number(GROUND_PATTERN.exec(key)?.[1] ?? Number.NaN);

/** Stroked ridgeline pixels in the scene canvas above the ground line. */
const strokesAboveGround = (page: Page, ground: number): Promise<number> =>
  sceneOf(page)
    .locator('canvas')
    .evaluate(
      (canvas: HTMLCanvasElement, { line, stroke }) => {
        // The scene is a WebGL canvas: its pixels are read through a 2D copy.
        const copy = document.createElement('canvas');
        copy.width = canvas.width;
        copy.height = canvas.height;
        const context = copy.getContext('2d');
        context?.drawImage(canvas, 0, 0);
        const ratio = canvas.width / canvas.getBoundingClientRect().width;
        const height = Math.min(canvas.height, Math.max(1, Math.round(line * ratio)));
        const pixels = context?.getImageData(0, 0, canvas.width, height).data ?? [];
        let count = 0;
        for (let index = 0; index < pixels.length; index += 4) {
          const lit = Math.max(pixels[index] ?? 0, pixels[index + 1] ?? 0, pixels[index + 2] ?? 0);
          count += (pixels[index + 3] ?? 0) >= stroke.minAlpha && lit >= stroke.minChannel ? 1 : 0;
        }
        return count;
      },
      { line: ground, stroke: STROKE },
    );

/**
 * Ridgeline pixels of the scene canvas inside a box given in viewport coordinates: visibly opaque and
 * lit. The night under the rows is dark and the glow is faint, so neither counts.
 */
const lineUnder = (page: Page, box: { left: number; top: number; width: number; height: number }): Promise<number> =>
  sceneOf(page)
    .locator('canvas')
    .evaluate((canvas: HTMLCanvasElement, area) => {
      const origin = canvas.getBoundingClientRect();
      const ratio = canvas.width / origin.width;
      const copy = document.createElement('canvas');
      copy.width = canvas.width;
      copy.height = canvas.height;
      const context = copy.getContext('2d');
      context?.drawImage(canvas, 0, 0);
      const data =
        context?.getImageData(
          Math.round((area.left - origin.left) * ratio),
          Math.round((area.top - origin.top) * ratio),
          Math.max(1, Math.round(area.width * ratio)),
          Math.max(1, Math.round(area.height * ratio)),
        ).data ?? [];
      let count = 0;
      for (let index = 0; index < data.length; index += 4) {
        const lit = Math.max(data[index] ?? 0, data[index + 1] ?? 0, data[index + 2] ?? 0);
        count += (data[index + 3] ?? 0) > 100 && lit > 60 ? 1 : 0;
      }
      return count;
    }, box);

const openWork = async (page: Page, search = ''): Promise<void> => {
  await page.goto(`/work${search}`);
  await expect(page.locator('[data-work-threads][data-work-hydrated="true"]')).toBeVisible({ timeout: 20_000 });
};

const documentOverflow = (page: Page): Promise<number> =>
  page.evaluate(
    () =>
      Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - document.documentElement.clientWidth,
  );

/** A computed colour of any syntax as `[r, g, b, alpha]`, resolved by the browser's own canvas. */
const resolvedColour = (page: Page, value: string): Promise<number[]> =>
  page.evaluate((colour) => {
    const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    if (!probe) {
      throw new Error('Expected a 2D context to resolve colours');
    }
    probe.fillStyle = colour;
    probe.fillRect(0, 0, 1, 1);
    const [red = 0, green = 0, blue = 0, alpha = 0] = probe.getImageData(0, 0, 1, 1).data;
    return [red, green, blue, alpha];
  }, value);

test.describe('in the dark scheme', () => {
  test.use({ colorScheme: 'dark' });

  test('an OS-dark reader with no pinned theme gets the scene instead of the contours', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openHydratedReport(page);
    const key = await settledKey(page);
    expect(await strokesAboveGround(page, groundOf(key))).toBeGreaterThan(MIN_STROKE_PIXELS);
    await expect(sceneOf(page)).toBeVisible();
    await expect(page.locator('[data-scene-ambient]')).toBeVisible();
    await expect(page.locator('[data-workspace-atmosphere]')).toBeHidden();
    // Decoration only: hidden from assistive technology, unreachable by keyboard and pointer.
    await expect(sceneOf(page)).toHaveAttribute('aria-hidden', 'true');
    await expect(page.locator('[data-scene-ambient]')).toHaveAttribute('aria-hidden', 'true');
    await expect(sceneOf(page)).toHaveCSS('pointer-events', 'none');
    expect(await sceneOf(page).locator('a, button, input, [tabindex]').count()).toBe(0);
  });

  test('forced colours and print hide the scene', async ({ page }) => {
    await openHydratedReport(page);
    await settledKey(page);
    await page.emulateMedia({ forcedColors: 'active' });
    await expect(sceneOf(page)).toBeHidden();
    await expect(page.locator('[data-scene-ambient]')).toBeHidden();
    // Hidden means no paint signal: nothing claims a scene the reader cannot see.
    await expect(sceneOf(page)).not.toHaveAttribute('data-scene-painted');
    await page.emulateMedia({ forcedColors: 'none' });
    await expect(sceneOf(page)).toHaveAttribute('data-scene-painted', PAINT_KEY);
    await page.emulateMedia({ media: 'print' });
    await expect(sceneOf(page)).toBeHidden();
    await expect(page.locator('[data-scene-ambient]')).toBeHidden();
  });

  test('the scene never takes a click meant for a head control', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openWork(page);
    await settledKey(page);
    const pilot = page.getByRole('navigation', { name: 'Work views', exact: true }).getByRole('link', {
      exact: true,
      name: 'Pilot',
    });
    const box = await pilot.boundingBox();
    if (!box) {
      throw new Error('Expected the Pilot lens link to be laid out');
    }
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page).toHaveURL(PILOT_URL);
  });

  test('navigating to a page with another head repaints, and the ridgelines never vanish', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openHydratedReport(page);
    await waitForHydratedNavigation(page);
    const first = await settledKey(page);
    // Count every frame in which the canvas holds no stroked ridgeline at all.
    await sceneOf(page)
      .locator('canvas')
      .evaluate((canvas: HTMLCanvasElement, stroke) => {
        const watch = window as unknown as { sceneBlankFrames: number; sceneFrames: number; sceneWatching: boolean };
        watch.sceneBlankFrames = 0;
        watch.sceneFrames = 0;
        watch.sceneWatching = true;
        const copy = document.createElement('canvas');
        const context = copy.getContext('2d', { willReadFrequently: true });
        const sample = (): void => {
          if (!watch.sceneWatching) {
            return;
          }
          // Sizing the copy clears it, so each sample reads this frame's scene only.
          copy.width = canvas.width;
          copy.height = canvas.height;
          context?.drawImage(canvas, 0, 0);
          const data = context?.getImageData(0, 0, canvas.width, canvas.height).data ?? [];
          let strokes = 0;
          for (let index = 0; index < data.length && strokes < 50; index += 4) {
            const lit = Math.max(data[index] ?? 0, data[index + 1] ?? 0, data[index + 2] ?? 0);
            strokes += (data[index + 3] ?? 0) >= stroke.minAlpha && lit >= stroke.minChannel ? 1 : 0;
          }
          watch.sceneFrames += 1;
          watch.sceneBlankFrames += strokes < 50 ? 1 : 0;
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      }, STROKE);
    await page.locator('[data-app-navigation="desktop"]').getByRole('link', { exact: true, name: 'Work' }).click();
    await expect(page).toHaveURL(WORK_PATH);
    await expect(page.locator('[data-work-threads][data-work-hydrated="true"]')).toBeVisible();
    await expect(sceneOf(page)).not.toHaveAttribute('data-scene-painted', first);
    const second = await settledKey(page);
    expect(second).not.toBe(first);
    await expect(page.locator('[data-ridgeline-inspector]')).toHaveCount(0);
    const watched = await page.evaluate(() => {
      const watch = window as unknown as { sceneBlankFrames: number; sceneFrames: number; sceneWatching: boolean };
      watch.sceneWatching = false;
      return { blank: watch.sceneBlankFrames, frames: watch.sceneFrames };
    });
    expect(watched.frames).toBeGreaterThan(3);
    expect(watched.blank).toBe(0);
  });

  test('a viewport resize redraws the ridgelines at the new width', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openHydratedReport(page);
    const wide = await settledKey(page);
    const canvas = sceneOf(page).locator('canvas');
    const original = await canvas.evaluate((element: HTMLCanvasElement) => ({
      bitmap: element.width,
      layout: element.clientWidth,
    }));
    await page.setViewportSize({ width: 1200, height: 900 });
    await expect(sceneOf(page)).not.toHaveAttribute('data-scene-painted', wide);
    const narrow = await settledKey(page);
    const resized = await canvas.evaluate((element: HTMLCanvasElement) => ({
      bitmap: element.width,
      layout: element.clientWidth,
      host: element.parentElement?.clientWidth,
    }));
    expect(resized.bitmap).toBeGreaterThan(0);
    expect(resized.bitmap).toBeLessThan(original.bitmap);
    expect(resized.layout).toBe(resized.host);
    expect(resized.bitmap / resized.layout).toBeCloseTo(original.bitmap / original.layout, 2);
    expect(await strokesAboveGround(page, groundOf(narrow))).toBeGreaterThan(MIN_STROKE_PIXELS);
  });

  test('bare head text changing in place moves its clearing', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openHydratedReport(page);
    await waitForFocusedReportSettled(page);
    const before = await settledKey(page);
    const title = page.locator('[data-scene-head] h1');
    await expect(title).toHaveText('Usage overview');
    const height = await title.evaluate((element) => element.getBoundingClientRect().height);
    const write = (words: string): Promise<void> =>
      title.evaluate((element, next) => {
        const text = element.firstChild;
        if (!(text instanceof Text)) {
          throw new Error('Expected the title to start with its text');
        }
        text.data = next;
      }, words);
    // The title grows in place, onto ground the ridgelines cross. Same height, same content box: only
    // the ink moves, which no resize would report.
    await write('Usage overview of every tool');
    await expect(sceneOf(page)).not.toHaveAttribute('data-scene-painted', before);
    await settledKey(page);
    expect(await title.evaluate((element) => element.getBoundingClientRect().height)).toBe(height);
    const added = await title.evaluate((element) => {
      const text = element.firstChild;
      if (!(text instanceof Text)) {
        throw new Error('Expected the title to start with its text');
      }
      const range = document.createRange();
      range.setStart(text, 'Usage overview '.length);
      range.setEnd(text, text.data.length);
      const box = range.getBoundingClientRect();
      return { height: box.height, left: box.left, top: box.top, width: box.width };
    });
    const cleared = await lineUnder(page, added);
    await write('Usage overview');
    await expect(sceneOf(page)).toHaveAttribute('data-scene-painted', before);
    await settledKey(page);
    // Under the new words the clearing keeps the ridgelines away. Once they are gone, the lines run there again.
    expect(cleared).toBeLessThan(10);
    expect(await lineUnder(page, added)).toBeGreaterThan(cleared + 50);
  });

  for (const width of [390, 768, 1280, 1920]) {
    test(`the scene adds no horizontal overflow at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await openHydratedReport(page);
      await settledKey(page);
      expect(await documentOverflow(page)).toBeLessThanOrEqual(0);
      const box = await sceneOf(page).evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return { left: rect.left, right: rect.right, viewport: document.documentElement.clientWidth };
      });
      // It spans the page, bleeding under the dock, and stops at the viewport's edge.
      expect(box.left).toBe(0);
      expect(box.right).toBeLessThanOrEqual(box.viewport);
    });
  }

  test('the activity range stands where the head leaves room, and is absent where it does not', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openHydratedReport(page);
    await settledKey(page);
    await expect(sceneOf(page)).toHaveAttribute('data-scene-range', DAYS_DRAWN);
    // The default period starts on the local day thirty days before the report: thirty-one days.
    expect(Number(await sceneOf(page).getAttribute('data-scene-range'))).toBe(31);
    await page.setViewportSize({ width: 390, height: 844 });
    await settledKey(page);
    await expect(sceneOf(page)).toHaveAttribute('data-scene-range', 'none');
  });

  test('the scene follows the selection: another period, then a harness filter, draw another relief', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openHydratedReport(page);
    await waitForHydratedNavigation(page);
    const month = await settledKey(page);
    const ranges: string[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === apiPath('report/activityRange')) {
        ranges.push(request.postData() ?? '');
      }
    });
    // A change of period in the page: the scene asks for that selection and draws it.
    await page.locator('[data-dashboard-filter-stack] .period summary').click();
    await page.getByRole('region', { name: 'Report period' }).getByRole('button', { exact: true, name: '7d' }).click();
    await expect(sceneOf(page)).toHaveAttribute('data-scene-range', '8');
    const week = await settledKey(page);
    expect(week).not.toBe(month);
    expect(groundOf(week)).toBe(groundOf(month));
    expect(ranges.some((asked) => asked.includes('"range":"7d"'))).toBe(true);
    expect(await strokesAboveGround(page, groundOf(week))).toBeGreaterThan(MIN_STROKE_PIXELS);
    // A document opened on a selection is drawn from it: a harness nobody used lies flat.
    await openHydratedReport(page, `/?harness=${encodeURIComponent(JSON.stringify(['No such harness']))}`);
    await settledKey(page);
    await expect(sceneOf(page)).toHaveAttribute('data-scene-range', 'none');
  });

  test('hover reads activity, a drag commits once and a click zooms down to an hour', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await openHydratedReport(page, '/?range=7d');
    await settledKey(page);
    const slider = page.getByRole('slider', { name: 'Explore activity', exact: true });
    const tip = page.locator('[data-activity-readout]');
    const point = async (u: number) => {
      const box = await slider.boundingBox();
      if (!box) {
        throw new Error('Expected room to inspect the relief');
      }
      await page.mouse.move(box.x + box.width * u, box.y + box.height / 2);
    };
    const param = (key: string) => new URL(page.url()).searchParams.get(key);
    await point(0.99);
    await expect(tip).toContainText('Jun 11');
    await page.mouse.down();
    await point(0.55);
    await expect(tip).toContainText('Jun 8');
    expect(param('range')).toBe('7d');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(tip).toBeHidden();
    expect(param('range')).toBe('7d');
    await point(0.99);
    await page.mouse.down();
    await point(0.55);
    await page.mouse.up();
    await expect.poll(() => param('range')).toBe('2026-06-08..2026-06-11');
    await expect(sceneOf(page)).toHaveAttribute('data-scene-range', '4');
    await point(0.99);
    await page.mouse.down();
    await page.mouse.up();
    await expect.poll(() => param('range')).toBe('2026-06-11..2026-06-11');
    await expect(sceneOf(page)).toHaveAttribute('data-scene-range', '1');
    await slider.press('Home');
    await slider.press('ArrowRight');
    await expect(slider).toHaveAttribute('aria-valuenow', '1');
    await slider.press('Enter');
    await expect.poll(() => param('timeCell')).toBe('THU-01');
    await page.goBack();
    await expect.poll(() => param('timeCell')).toBeNull();
    await expect(slider).toBeVisible();
    await expect(slider).toHaveAttribute('aria-disabled', 'false');
    await slider.click({ modifiers: ['Shift'] });
    await expect.poll(() => param('range')).toBe('2026-06-08..2026-06-11');
    await expect(slider).toHaveAttribute('aria-disabled', 'false');
    await page.keyboard.press('Escape');
    await expect(slider).toHaveCSS('outline-style', 'none');
    await page.getByRole('button', { name: 'Zoom out', exact: true }).click();
    await expect.poll(() => param('range')).toBe('7d');
  });

  test('zoom works from an empty shared hour on desktop and mobile without losing other filters', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const query = new URLSearchParams({
      range: '2026-02-12..2026-02-12',
      timeCell: 'THU-01',
      q: 'no-such-session',
      group: '["model"]',
    });
    await openHydratedReport(page, `/?${query}`);
    const param = (key: string) => new URL(page.url()).searchParams.get(key);
    await settledKey(page);
    await expect(page.locator('[data-ridgeline-inspector]')).toHaveCount(0);
    const controls = page.locator('[data-activity-zoom]');
    const out = controls.getByRole('button', { name: 'Zoom out' });
    await out.click();
    await expect.poll(() => param('timeCell')).toBeNull();
    expect(param('range')).toBe('2026-02-12..2026-02-12');
    await page.setViewportSize({ width: 390, height: 844 });
    await out.click();
    await expect.poll(() => param('range')).toBe('2026-02-09..2026-02-15');
    await controls.getByRole('button', { name: 'All time' }).press('Enter');
    await expect.poll(() => param('range')).toBe('all');
    expect(param('group')).toBe(query.get('group'));
    expect(param('q')).toBe(query.get('q'));
    await expect(controls).toHaveCount(0);
    await expect(page.locator('[data-dashboard-filter-stack] summary')).toBeFocused();
  });

  test('zooming dates preserves the hour already applied to the wider range', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openHydratedReport(page, '/?range=7d&timeCell=THU-09');
    const slider = page.locator('[data-ridgeline-inspector]');
    const param = (name: string) => new URL(page.url()).searchParams.get(name);
    await slider.press('End');
    await slider.press('Enter');
    await expect.poll(() => param('range')).toBe('2026-06-11..2026-06-11');
    expect(param('timeCell')).toBe('THU-09');
    await page.getByRole('button', { name: 'Zoom out' }).click();
    await expect.poll(() => param('range')).toBe('7d');
    expect(param('timeCell')).toBe('THU-09');
    await page.getByRole('button', { name: 'Zoom out' }).click();
    await expect.poll(() => param('timeCell')).toBeNull();
  });

  test('editing the same date by hand starts a fresh zoom path', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openHydratedReport(page, '/?range=90d');
    const slider = page.locator('[data-ridgeline-inspector]');
    const range = () => new URL(page.url()).searchParams.get('range');
    await slider.press('End');
    await slider.press('Enter');
    await expect.poll(range).toBe('2026-06-11..2026-06-11');
    const summary = page.locator('[data-dashboard-filter-stack] summary');
    const period = page.getByRole('region', { name: 'Report period' });
    await summary.click();
    await period.getByRole('button', { name: 'All time', exact: true }).click();
    await expect.poll(range).toBe('all');
    await summary.click();
    await period.getByRole('button', { name: 'Choose a custom report period' }).click();
    const from = period.getByLabel('From', { exact: true });
    await from.fill('2026-06-11');
    await from.press('Tab');
    await expect.poll(range).toBe('2026-06-11..2026-06-11');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Zoom out' }).click();
    await expect.poll(range).toBe('2026-06-05..2026-06-11');
  });

  test('keyboard selection uses the same bounds, with no inspector over a narrow title', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openHydratedReport(page, '/?range=7d');
    await settledKey(page);
    const slider = page.getByRole('slider', { name: 'Explore activity', exact: true });
    await slider.press('End');
    await slider.press('Shift+ArrowLeft');
    await slider.press('Enter');
    await expect.poll(() => new URL(page.url()).searchParams.get('range')).toBe('2026-06-10..2026-06-11');
    await expect(slider).toHaveAttribute('aria-disabled', 'false');
    await expect(slider).toBeFocused();
    await expect(slider).toHaveCSS('outline-style', 'none');
    await expect(page.locator('[data-activity-readout]')).toBeVisible();
    const selected = await slider.getAttribute('aria-valuenow');
    await slider.hover();
    await page.mouse.move(0, 0);
    await expect(page.locator('[data-activity-readout]')).toBeVisible();
    expect(await slider.getAttribute('aria-valuenow')).toBe(selected);
    await page.keyboard.press('-');
    await expect.poll(() => new URL(page.url()).searchParams.get('range')).toBe('7d');
    await expect(slider).toHaveAttribute('aria-disabled', 'false');
    await page.keyboard.press('0');
    await expect.poll(() => new URL(page.url()).searchParams.get('range')).toBe('all');
    await expect(slider).toHaveAttribute('aria-disabled', 'false');
    await page.keyboard.press('0');
    await expect(page.locator('[data-activity-readout]')).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(slider).toHaveCount(0);
  });

  test('the report filter toolbar frosts the scene instead of cutting it, and is opaque under forced colours', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openHydratedReport(page);
    const toolbar = page.locator('[data-dashboard-filter-stack]');
    const dark = await toolbar.evaluate((element) => {
      const style = getComputedStyle(element);
      return { backdrop: style.backdropFilter, fill: style.backgroundColor };
    });
    expect(Number(BLUR_PATTERN.exec(dark.backdrop)?.[1])).toBeGreaterThan(0);
    const fill = await resolvedColour(page, dark.fill);
    expect(fill[3]).toBeGreaterThan(150);
    expect(fill[3]).toBeLessThan(220);
    await page.emulateMedia({ forcedColors: 'active' });
    await expect(toolbar).toHaveCSS('backdrop-filter', 'none');
    const forced = await toolbar.evaluate((element) => getComputedStyle(element).backgroundColor);
    expect((await resolvedColour(page, forced))[3]).toBe(255);
  });
});

/**
 * A detached shell: some fixtures replace the document's body without unmounting the app. The scene
 * must treat a disconnected element as not displayed, whatever the scheme, and raise nothing.
 */
for (const colorScheme of ['dark', 'light'] as const) {
  test(`a scene whose page was replaced stops quietly (${colorScheme})`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 1440, height: 900 });
    await openHydratedReport(page);
    if (colorScheme === 'dark') {
      await settledKey(page);
    }
    await page.evaluate(() => document.body.replaceChildren(document.createElement('div')));
    // Every trigger the scene listens to: a content resize (the detached content collapses), a
    // window resize and the next frames.
    await page.setViewportSize({ width: 1200, height: 800 });
    await frames(page, 4);
    expect(errors).toEqual([]);
  });
}

test('pinned dark over an OS-light preference paints the scene', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await pinTheme(page, 'dark');
  await page.setViewportSize({ width: 1440, height: 900 });
  await openHydratedReport(page);
  const key = await settledKey(page);
  expect(await strokesAboveGround(page, groundOf(key))).toBeGreaterThan(MIN_STROKE_PIXELS);
  await expect(page.locator('[data-workspace-atmosphere]')).toBeHidden();
});

test('the light scheme keeps the contours and does no scene work', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await openHydratedReport(page);
  await frames(page, 3);
  await expect(page.locator('[data-workspace-atmosphere]')).toBeVisible();
  await expect(sceneOf(page)).toBeHidden();
  await expect(page.locator('[data-scene-ambient]')).toBeHidden();
  await expect(sceneOf(page)).not.toHaveAttribute('data-scene-painted');
  await expect(sceneOf(page)).not.toHaveAttribute('data-scene-range');
  // The canvas was never sized for a paint: it keeps the element's default bitmap.
  expect(
    await sceneOf(page)
      .locator('canvas')
      .evaluate((canvas: HTMLCanvasElement) => canvas.width),
  ).toBe(300);
  // The filter toolbar keeps its opaque canvas fill by day.
  const toolbar = page.locator('[data-dashboard-filter-stack]');
  await expect(toolbar).toHaveCSS('backdrop-filter', 'none');
  const fill = await toolbar.evaluate((element) => getComputedStyle(element).backgroundColor);
  expect((await resolvedColour(page, fill))[3]).toBe(255);
});

test('a pinned light theme over an OS-dark preference keeps the contours', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await pinTheme(page, 'light');
  await openHydratedReport(page);
  await frames(page, 3);
  await expect(page.locator('[data-workspace-atmosphere]')).toBeVisible();
  await expect(sceneOf(page)).toBeHidden();
  await expect(sceneOf(page)).not.toHaveAttribute('data-scene-painted');
});

/** A publication that failed: Sources draws it as the prominent card. */
const openFailedPublication = async (page: Page): Promise<void> => {
  const snapshot = {
    generatedAt: '2026-07-16T10:00:00.000Z',
    generation: 12,
    instanceId: 'e2e-scene-publication',
    publication: {
      acknowledgedRequestGeneration: 1,
      dirty: true,
      dirtyGeneration: 2,
      lastOutcome: 'failed',
      pendingDemand: true,
      publishedGeneration: 1,
      queued: false,
      requestedGeneration: 3,
      revision: 'e2e-scene-publication-revision',
      rtkCompletedGeneration: 1,
      rtkRequiredGeneration: 2,
      running: false,
    },
    queueDepth: 0,
    runningCount: 0,
    sources: collectionSourceDefinitions.map((definition) => ({
      availability: 'detected',
      cadenceMs: definition.cadenceMs,
      id: definition.id,
      label: definition.label,
      lastOutcome: 'success',
      lifecycle: 'scheduled',
      policy: 'enabled',
      reason: { code: 'none' },
      warnings: [],
    })),
  };
  await page.route('**/api/source-control', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    await route.fulfill({
      body: `event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`,
      contentType: 'text/event-stream',
      status: 200,
    });
  });
  await page.goto('/sources');
  await expect(page.locator('main[data-hydrated="true"]')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-publication-treatment="prominent"]')).toBeVisible();
};

for (const colorScheme of ['dark', 'light'] as const) {
  test(`a failed publication keeps its accent tint over the glass panels (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await openFailedPublication(page);
    const card = page.locator('[data-publication-treatment="prominent"]');
    const painted = await card.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        backdrop: style.backdropFilter,
        fill: style.backgroundColor,
        image: style.backgroundImage,
        tint: getComputedStyle(document.documentElement).getPropertyValue('--colors-accent-tint').trim(),
      };
    });
    expect(painted.tint).not.toBe('');
    expect(painted.backdrop).toBe('none');
    expect(painted.image).toBe('none');
    expect(await resolvedColour(page, painted.fill)).toEqual(await resolvedColour(page, painted.tint));
  });
}

interface Legibility {
  /** The WCAG floor of the worst run: 3 for large text, 4.5 otherwise. */
  readonly floor: number;
  readonly runs: number;
  readonly worst: number;
  readonly worstText: string;
}

interface TextRun {
  readonly box: { readonly left: number; readonly top: number; readonly width: number; readonly height: number };
  readonly floor: number;
  readonly ink: number[];
  readonly text: string;
}

/**
 * Every bare text run inside the scene's height, found from the whole document (not from the
 * scene's own scan): visible text whose ancestors up to the body paint no background of their own.
 * Each run's owner is recorded so its ink can be hidden for the backdrop capture.
 */
const bareTextRuns = (page: Page): Promise<TextRun[]> =>
  page.evaluate(() => {
    const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const scene = document.querySelector('[data-ridgeline-scene]');
    if (!(probe && scene)) {
      throw new Error('Expected the scene and a 2D context');
    }
    const parse = (value: string): number[] => {
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = value;
      probe.fillRect(0, 0, 1, 1);
      const [red = 0, green = 0, blue = 0, alpha = 0] = probe.getImageData(0, 0, 1, 1).data;
      return [red, green, blue, alpha / 255];
    };
    const bare = (element: Element): boolean => {
      for (let node: Element | null = element; node && node !== document.body; node = node.parentElement) {
        const style = getComputedStyle(node);
        const box = node.getBoundingClientRect();
        // The visually-hidden pattern: a hairline box that clips its text away paints nothing.
        const clipped =
          (box.width <= 3 || box.height <= 3) &&
          (style.overflowX !== 'visible' ||
            style.overflowY !== 'visible' ||
            style.clip !== 'auto' ||
            style.clipPath !== 'none');
        if (
          clipped ||
          style.backgroundImage !== 'none' ||
          (style.backdropFilter !== 'none' && style.backdropFilter !== '') ||
          parse(style.backgroundColor)[3] !== 0 ||
          Number(style.opacity) === 0
        ) {
          return false;
        }
      }
      return true;
    };
    const bottom = scene.getBoundingClientRect().bottom;
    const runs: TextRun[] = [];
    const range = document.createRange();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let owners = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const owner = node.parentElement;
      if (!(owner && node.textContent?.trim()) || owner.closest('[data-ridgeline-scene], [data-scene-ambient]')) {
        continue;
      }
      const style = getComputedStyle(owner);
      if (style.visibility === 'hidden' || !bare(owner)) {
        continue;
      }
      range.selectNodeContents(node);
      const boxes = [...range.getClientRects()].filter(
        (box) => box.width > 3 && box.height > 3 && box.top < bottom && box.bottom > 0 && box.left < innerWidth,
      );
      if (boxes.length === 0) {
        continue;
      }
      owner.dataset.sceneLegibilityOwner = String(owners);
      owners += 1;
      const size = Number.parseFloat(style.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      for (const box of boxes) {
        runs.push({
          box: { height: box.height, left: box.left, top: box.top, width: box.width },
          floor: large ? 3 : 4.5,
          ink: parse(style.color),
          text: node.textContent.trim().slice(0, 24),
        });
      }
    }
    return runs;
  });

/**
 * The worst contrast between each bare text run and what is really painted behind it (ambient glow,
 * grain, scene, everything): the runs' ink is made transparent through the CSSOM, the viewport is
 * captured, and each run is checked against the captured pixels under its box.
 */
const measureLegibility = async (page: Page): Promise<Legibility> => {
  // The scene starts at the top of the document: measure the page as it first shows.
  await page.evaluate(() => window.scrollTo(0, 0));
  await frames(page, 2);
  const runs = await bareTextRuns(page);
  await page.evaluate(() => {
    for (const owner of document.querySelectorAll<HTMLElement>('[data-scene-legibility-owner]')) {
      owner.style.setProperty('color', 'transparent', 'important');
      owner.style.setProperty('-webkit-text-fill-color', 'transparent', 'important');
    }
  });
  await frames(page, 2);
  const capture = await page.screenshot({ animations: 'disabled', caret: 'hide' });
  await page.evaluate(() => {
    for (const owner of document.querySelectorAll<HTMLElement>('[data-scene-legibility-owner]')) {
      owner.style.removeProperty('color');
      owner.style.removeProperty('-webkit-text-fill-color');
      delete owner.dataset.sceneLegibilityOwner;
    }
  });
  return await page.evaluate(
    async ({ image, measured }) => {
      const bytes = Uint8Array.from(atob(image), (character) => character.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d');
      if (!context) {
        throw new Error('Expected a 2D context to read the capture');
      }
      context.drawImage(bitmap, 0, 0);
      const scale = bitmap.width / innerWidth;
      const luminance = (red: number, green: number, blue: number): number => {
        const channel = (value: number): number => {
          const normal = value / 255;
          return normal <= 0.040_45 ? normal / 12.92 : ((normal + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue);
      };
      let worst = Number.POSITIVE_INFINITY;
      let worstFloor = 4.5;
      let worstText = '';
      for (const run of measured) {
        const left = Math.max(0, Math.floor(run.box.left * scale));
        const top = Math.max(0, Math.floor(run.box.top * scale));
        const width = Math.max(1, Math.min(bitmap.width - left, Math.ceil(run.box.width * scale)));
        const height = Math.max(1, Math.min(bitmap.height - top, Math.ceil(run.box.height * scale)));
        const data = context.getImageData(left, top, width, height).data;
        const [inkRed = 0, inkGreen = 0, inkBlue = 0, inkAlpha = 1] = run.ink;
        let lowest = Number.POSITIVE_INFINITY;
        for (let index = 0; index < data.length; index += 4) {
          const red = data[index] ?? 0;
          const green = data[index + 1] ?? 0;
          const blue = data[index + 2] ?? 0;
          const back = luminance(red, green, blue);
          const text = luminance(
            inkRed * inkAlpha + red * (1 - inkAlpha),
            inkGreen * inkAlpha + green * (1 - inkAlpha),
            inkBlue * inkAlpha + blue * (1 - inkAlpha),
          );
          lowest = Math.min(lowest, (Math.max(back, text) + 0.05) / (Math.min(back, text) + 0.05));
        }
        if (lowest / run.floor < worst / worstFloor) {
          worst = lowest;
          worstFloor = run.floor;
          worstText = run.text;
        }
      }
      return { floor: worstFloor, runs: measured.length, worst, worstText };
    },
    { image: capture.toString('base64'), measured: runs },
  );
};

test.describe('legibility over the scene', () => {
  test.use({ colorScheme: 'dark' });
  const pages = [
    { name: 'Overview', open: (page: Page) => openHydratedReport(page, '/'), settle: waitForFocusedReportSettled },
    {
      name: 'Sessions',
      open: (page: Page) => openHydratedReport(page, '/?tab=sessions'),
      settle: waitForFocusedReportSettled,
    },
    { name: 'Work', open: (page: Page) => openWork(page), settle: async () => undefined },
  ] as const;
  for (const width of [1440, 390]) {
    for (const entry of pages) {
      test(`${entry.name} text on the scene stays legible at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await entry.open(page);
        await entry.settle(page);
        await page.evaluate(() => document.fonts.ready);
        await settledKey(page);
        if (width === 1440 && entry.name !== 'Sessions') {
          // The measurement runs with the activity range drawn.
          await expect(sceneOf(page)).toHaveAttribute('data-scene-range', DAYS_DRAWN);
        }
        const result = await measureLegibility(page);
        test.info().annotations.push({
          description: `${result.worst.toFixed(2)} against ${result.floor} (${result.worstText}) over ${result.runs} runs`,
          type: `worst contrast ${entry.name} ${width}`,
        });
        expect(result.runs).toBeGreaterThan(5);
        expect(result.worst, `the least legible text is "${result.worstText}"`).toBeGreaterThanOrEqual(result.floor);
      });
    }
  }
});
