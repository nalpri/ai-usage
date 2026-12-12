import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { expect, test, waitForFocusedReportSettled, waitForHydratedReport } from './browser-test';
import { settleAnimations } from './settle-animations';

/**
 * The synthetic report is generated on 11 June 2026 and its history starts on 12 April 2026.
 * Today holds one 203,500-token session worth $3.20; the day before holds one 76,600-token
 * session worth $0.17. OpenCode recorded its first session on 24 May and a second on 25 May.
 */
const TODAY_API_VALUE_STATEMENT = '1,782% higher than the previous equal-length period.';
const IN_PROGRESS_CAVEAT = 'This period is still in progress, so the comparison is provisional.';
const NO_PREVIOUS_PERIOD = 'No previous period exists before the full recorded range.';
const NO_PREVIOUS_SESSIONS = 'No sessions exist in the previous period.';
const PARTLY_RECORDED = 'No percentage: the previous period is only partly recorded.';
const PROCESSED_TOKENS_EXPLANATION = [
  'Previous period, same filters: Jun 10, 2026 · 76,600 processed tokens',
  IN_PROGRESS_CAVEAT,
];
const DEFAULT_PERIOD_EXPLANATION = [
  'Recorded history starts Apr 12, 2026.',
  'Previous period, same filters: Apr 11, 2026 – May 11, 2026',
];
/** Each marker has a short name; the explanation is the content of the popover it opens. */
const API_VALUE_MARKER = 'About the API-equivalent value comparison';
const PROCESSED_TOKENS_MARKER = 'About the processed tokens comparison';
/** Anchored at the start: a signed change such as "+10%" or "−20%" must not satisfy an unchanged volume. */
const TODAY_PROCESSED_TOKENS_DELTA = /^\+166%\s+vs previous period\b/;
const UNCHANGED_PROCESSED_TOKENS_DELTA = /^0%\s+vs previous period\b/;
/** 25 May to 11 June: the previous window of equal length ends on 24 May and holds OpenCode's first session. */
const SINCE_MAY_25 = '/?range=2026-05-25..2026-06-11';
const MAX_TAB_STOPS = 60;
/** WCAG 1.4.10 reflow: content must not need horizontal scrolling at a width of 320 CSS pixels. */
const REFLOW_WIDTH = 320;
/**
 * An open popover is portalled to the document body, outside every landmark, which the
 * best-practice `region` rule reports for any overlay of the design system. The open state is
 * therefore checked against the WCAG A and AA rules; the settled page runs every default rule.
 */
const WCAG_RULE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21aa'];

const heroFor = (page: Page): Locator => page.getByRole('region', { name: 'Estimated API-equivalent value' });
const comparisonFor = (page: Page): Locator => heroFor(page).locator('[data-period-comparison]');
const processedTokensDeltaFor = (page: Page): Locator =>
  page.locator('[data-executive-metrics] > div').filter({ hasText: 'Processed tokens' }).locator('[data-period-delta]');
const sessionFilterFor = (page: Page): Locator =>
  page.getByRole('combobox', { name: 'Filter sessions by title, project, model, provider, or harness' });
const markerFor = (scope: Locator, name: string): Locator => scope.getByRole('button', { exact: true, name });
const explanationFor = (page: Page, name: string): Locator => page.getByRole('dialog', { exact: true, name });
/** Each line of an open explanation, in order. */
const explanationLinesFor = (page: Page, name: string): Locator =>
  explanationFor(page, name).locator('[data-explanation-line]');

/** Opens an explanation from the pointer, checks every line, and closes it again with Escape. */
const expectExplanation = async (page: Page, marker: Locator, name: string, lines: readonly string[]) => {
  await marker.click();
  await expect(explanationLinesFor(page, name)).toHaveText(lines);
  await page.keyboard.press('Escape');
  await expect(explanationFor(page, name)).toHaveCount(0);
  await expect(marker).toBeFocused();
};

const selectPeriod = async (page: Page, name: string): Promise<void> => {
  await page.locator('[data-dashboard-filter-stack] summary').first().click();
  await page.getByRole('region', { name: 'Report period' }).getByRole('button', { exact: true, name }).click();
  await waitForFocusedReportSettled(page);
};

const openOverview = async (page: Page, url = '/'): Promise<void> => {
  await page.goto(url);
  await waitForHydratedReport(page);
  await waitForFocusedReportSettled(page);
};

const tabTo = async (page: Page, target: Locator): Promise<void> => {
  for (let stop = 0; stop < MAX_TAB_STOPS; stop += 1) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((element) => element === document.activeElement)) {
      return;
    }
  }
  throw new Error('The keyboard never reached the comparison explanation');
};

test('compares each period with the previous one, or says why it cannot', async ({ page }) => {
  await openOverview(page);
  const comparison = comparisonFor(page);
  const delta = processedTokensDeltaFor(page);

  // Default 30 days: recorded history starts inside the previous 30 days.
  await expect(comparison).toHaveAttribute('data-period-comparison', 'history-shorter-than-window');
  await expect(comparison).toContainText(PARTLY_RECORDED);
  await expectExplanation(page, markerFor(comparison, API_VALUE_MARKER), API_VALUE_MARKER, DEFAULT_PERIOD_EXPLANATION);
  await expect(delta).toHaveCount(0);

  await selectPeriod(page, 'Today');
  await expect(comparison).toHaveAttribute('data-period-comparison', 'change');
  await expect(comparison).toContainText(TODAY_API_VALUE_STATEMENT);
  await expect(comparison.locator('[data-period-comparison-caveat]')).toHaveText(IN_PROGRESS_CAVEAT);
  await expectExplanation(page, markerFor(comparison, API_VALUE_MARKER), API_VALUE_MARKER, [
    'Previous period, same filters: Jun 10, 2026 · $0.17 API-equivalent value',
  ]);
  await expect(delta).toHaveText(TODAY_PROCESSED_TOKENS_DELTA);
  await expect(page.locator('[data-period-delta]')).toHaveCount(1);

  // The comparison follows the filter set: this title only matches the session of today. Recorded
  // history still covers yesterday, so yesterday simply holds no matching session.
  await sessionFilterFor(page).fill('Build report UI');
  await sessionFilterFor(page).press('Enter');
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('Build report UI');
  await waitForFocusedReportSettled(page);
  await expect(comparison).toHaveAttribute('data-period-comparison', 'no-previous-sessions');
  await expect(comparison).toContainText(NO_PREVIOUS_SESSIONS);
  await expect(delta).toHaveCount(0);
  await page.getByTitle('Clear Query filter').click();
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBeNull();
  await waitForFocusedReportSettled(page);
  await expect(delta).toHaveCount(1);

  await selectPeriod(page, '7d');
  await expect(comparison).toHaveAttribute('data-period-comparison', 'no-previous-sessions');
  await expect(comparison).toContainText(NO_PREVIOUS_SESSIONS);
  await expect(delta).toHaveCount(0);

  await selectPeriod(page, 'All time');
  await expect(comparison).toHaveAttribute('data-period-comparison', 'full-range');
  await expect(comparison).toContainText(NO_PREVIOUS_PERIOD);
  await expect(comparison.getByRole('button')).toHaveCount(0);
  await expect(delta).toHaveCount(0);
});

test('judges what was recorded from the harness history, never from the first match of another filter', async ({
  page,
}) => {
  const comparison = comparisonFor(page);

  // The first session that mentions OpenCode falls inside the previous window, but every harness was
  // recording long before: the window is fully recorded and the comparison is real.
  await openOverview(page, `${SINCE_MAY_25}&q=OpenCode`);
  await expect(comparison).toHaveAttribute('data-period-comparison', 'zero-baseline');
  await expect(comparison).toContainText('No percentage: the previous period has no API-equivalent value.');
  await expect(processedTokensDeltaFor(page)).toHaveText(UNCHANGED_PROCESSED_TOKENS_DELTA);

  // Under the OpenCode harness filter, OpenCode's own history decides, and it starts in that window.
  await openOverview(page, `${SINCE_MAY_25}&harness=OpenCode`);
  await expect(comparison).toHaveAttribute('data-period-comparison', 'history-shorter-than-window');
  await expect(comparison).toContainText(PARTLY_RECORDED);
  await expectExplanation(page, markerFor(comparison, API_VALUE_MARKER), API_VALUE_MARKER, [
    'Recorded OpenCode history starts May 24, 2026.',
    'Previous period, same filters: May 07, 2026 – May 24, 2026',
  ]);
  await expect(processedTokensDeltaFor(page)).toHaveCount(0);
});

test('explains the processed-token delta to keyboard, pointer and assistive technology alike', async ({ page }) => {
  await openOverview(page);
  await selectPeriod(page, 'Today');
  const marker = markerFor(processedTokensDeltaFor(page), PROCESSED_TOKENS_MARKER);
  const explanation = explanationFor(page, PROCESSED_TOKENS_MARKER);

  // A short name: the explanation is announced once, as the content of the popover, not as the name.
  await expect(marker).toHaveAccessibleName(PROCESSED_TOKENS_MARKER);
  await expect(marker).toHaveAttribute('aria-haspopup', 'dialog');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.locator('[data-dashboard-filter-stack] summary').first().click();
  await page.getByRole('region', { name: 'Report period' }).getByRole('button', { exact: true, name: 'Today' }).focus();
  await tabTo(page, marker);
  await expect(explanation).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(explanationLinesFor(page, PROCESSED_TOKENS_MARKER)).toHaveText(PROCESSED_TOKENS_EXPLANATION);
  expect((await new AxeBuilder({ page }).withTags(WCAG_RULE_TAGS).analyze()).violations).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(explanation).toHaveCount(0);
  await expect(marker).toBeFocused();

  await marker.click();
  await expect(explanationLinesFor(page, PROCESSED_TOKENS_MARKER)).toHaveText(PROCESSED_TOKENS_EXPLANATION);
  await heroFor(page).locator('strong').first().click();
  await expect(explanation).toHaveCount(0);
});

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true });

  test('opens the explanation with a tap', async ({ page }) => {
    await openOverview(page);
    await selectPeriod(page, 'Today');
    const marker = markerFor(processedTokensDeltaFor(page), PROCESSED_TOKENS_MARKER);

    await marker.tap();
    await expect(explanationLinesFor(page, PROCESSED_TOKENS_MARKER)).toHaveText(PROCESSED_TOKENS_EXPLANATION);
  });
});

test('keeps every explanation within a 320 px viewport', async ({ page }) => {
  await page.setViewportSize({ height: 800, width: REFLOW_WIDTH });
  const expectWithinViewport = async (marker: Locator, name: string, lines: readonly string[]): Promise<void> => {
    await marker.scrollIntoViewIfNeeded();
    await settleAnimations(page);
    await marker.click();
    await expect(explanationLinesFor(page, name)).toHaveText(lines);
    await settleAnimations(page);
    const box = await explanationFor(page, name).boundingBox();
    expect(box).not.toBeNull();
    expect(box?.x).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? Number.POSITIVE_INFINITY)).toBeLessThanOrEqual(REFLOW_WIDTH);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(REFLOW_WIDTH);
    await page.keyboard.press('Escape');
    await expect(explanationFor(page, name)).toHaveCount(0);
  };

  await openOverview(page);
  await expectWithinViewport(
    markerFor(comparisonFor(page), API_VALUE_MARKER),
    API_VALUE_MARKER,
    DEFAULT_PERIOD_EXPLANATION,
  );

  await selectPeriod(page, 'Today');
  await expectWithinViewport(
    markerFor(processedTokensDeltaFor(page), PROCESSED_TOKENS_MARKER),
    PROCESSED_TOKENS_MARKER,
    PROCESSED_TOKENS_EXPLANATION,
  );
});

test('keeps the Overview free of accessibility violations when no percentage can be shown', async ({ page }) => {
  await openOverview(page);
  await expect(comparisonFor(page)).toHaveAttribute('data-period-comparison', 'history-shorter-than-window');

  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});
