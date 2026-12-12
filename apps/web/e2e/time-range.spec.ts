import type { Locator, Page } from '@playwright/test';
import {
  FOCUSED_REPORT_E2E_ENABLED_KEY,
  FOCUSED_REPORT_E2E_MODEL_TAIL_KEY,
  FOCUSED_REPORT_E2E_NINETY_DAY_COMPARISON_KEY,
  FOCUSED_REPORT_E2E_VISIBLE_TREND_KEY,
} from '../src/lib/features/report/composition/focused-report-e2e-fixture';
import { demoReportPayload } from '../src/lib/foundation/report-data';
import { expect, openHydratedReport, reportViewsFor, test, waitForFocusedReportSettled } from './browser-test';
import { createServerStateNetworkTrace } from './server-state-network';

const CALENDAR_NAME_PATTERN = /Daily activity calendar/;
const CHART_VIEW_PATTERN = /Chart view:/;
const DELEGATED_LEGEND_PATTERN = /^Delegated\b/;
const HUMAN_LEGEND_PATTERN = /^Human\b/;
const API_VALUE_BUCKET_PATTERN = /API value: \$/;
const PARTIALLY_MEASURED_BUCKET_PATTERN = /Partially measured\.$/;
const PROCESSED_TOKEN_BUCKET_PATTERN = /Processed tokens: [0-9,]+ tokens$/;
const PUNCHCARD_CELL_BUTTON_PATTERN = /^Filter report to /;
const PUNCHCARD_CELL_LABEL_PATTERN =
  /^Filter report to (Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday) ([0-9]{2}):00–[0-9]{2}:59, ([0-9,]+) sessions?$/;
const SESSION_SUMMARY_PATTERN = / sessions$/;

const SESSION_COUNT_PATTERN = /^[0-9,]+ sessions$/;
const RANGE_DAYS_PATTERN = /·\s*(\d+)\s*days?/;
const READABLE_CUSTOM_RANGE_PATTERN = /^\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}$/;
// The bug this guards against bound the class to the `'start' | 'end'` edge
// name, so the generated style never applied. Assert the edge name itself never
// reaches the class list rather than pattern-matching a Panda atom, which a
// hyphenated domain value would also satisfy.
const HANDLE_EDGE_NAMES = ['start', 'end'] as const;
// WCAG 2.5.5 Target Size (Enhanced); `timeSliderThumb` is sized for it.
const HANDLE_MINIMUM_TARGET_PX = 44;
const BRUSH_GEOMETRY_VIEWPORTS = [
  { height: 1000, width: 1440 },
  { height: 900, width: 1024 },
  { height: 900, width: 768 },
  // The frozen narrow viewport the responsive suites use elsewhere.
  { height: 800, width: 361 },
] as const;

interface BrushHandleGeometry {
  centerX: number;
  classes: string[];
  height: number;
  label: string | null;
  position: string;
  role: string | null;
  valueText: string | null;
  width: number;
}

interface BrushGeometry {
  handles: BrushHandleGeometry[];
  offsets: number[];
}

const readBrushGeometry = (element: Element): BrushGeometry => {
  const selection = element.querySelector('[aria-label="Selected report window"]');
  if (!selection) {
    throw new Error('Expected the selected report window');
  }
  const selectionBox = selection.getBoundingClientRect();
  const handles = [...element.querySelectorAll('[role="slider"]')].map((handle) => {
    const box = handle.getBoundingClientRect();
    return {
      centerX: box.left + box.width / 2,
      classes: [...handle.classList],
      height: box.height,
      label: handle.getAttribute('aria-label'),
      position: getComputedStyle(handle).position,
      role: handle.getAttribute('role'),
      valueText: handle.getAttribute('aria-valuetext'),
      width: box.width,
    };
  });
  const edgeFor = (label: string): number => (label === 'Start date' ? selectionBox.left : selectionBox.right);
  return {
    handles,
    offsets: handles.map((handle) => Math.round(handle.centerX - edgeFor(handle.label ?? ''))),
  };
};

const reportRangeValue = (page: Page): string | null => new URL(page.url()).searchParams.get('range');
const brushMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const brushHandleDay = /^([A-Z][a-z]{2}) (\d{2}), (\d{4})$/;
// The ISO day a brush handle names in its `aria-valuetext` ("May 25, 2026" → "2026-05-25").
const isoDayOfHandleText = (text: string | null): string => {
  const match = brushHandleDay.exec(text ?? '');
  const month = match ? brushMonths.indexOf(match[1] ?? '') + 1 : 0;
  if (!match || month === 0) {
    throw new Error(`A brush handle names no day: ${text}`);
  }
  return `${match[3]}-${String(month).padStart(2, '0')}-${match[2]}`;
};
// The custom range parameter that holds both endpoints a test expects.
const customRangeOf = (start: string | null, end: string | null): string =>
  `${isoDayOfHandleText(start)}..${isoDayOfHandleText(end)}`;
const ninetyDayReportUrl = (): string => `/?${new URLSearchParams({ range: JSON.stringify({ mode: '90d' }) })}`;

// SvelteKit 3 keeps `page.state` devalue-serialised in `history.state['sveltekit:metadata'].state`:
// a JSON array whose first item maps each property to the index of its value.
const navigationEntryKey = async (page: Page): Promise<string | null> =>
  await page.evaluate(() => {
    const metadata = Reflect.get(history.state ?? {}, 'sveltekit:metadata');
    const serialized = metadata && typeof metadata === 'object' ? Reflect.get(metadata, 'state') : undefined;
    if (typeof serialized !== 'string') {
      return null;
    }
    const flattened: unknown = JSON.parse(serialized);
    const root: unknown = Array.isArray(flattened) ? flattened[0] : undefined;
    if (!(Array.isArray(flattened) && root && typeof root === 'object')) {
      return null;
    }
    const index = Reflect.get(root, 'aiUsageNavigationKey');
    const key: unknown = typeof index === 'number' ? flattened[index] : undefined;
    return typeof key === 'string' ? key : null;
  });

// The shell seeds a new history entry's key just after its navigation settles, through SvelteKit's
// asynchronous `replaceState`. Wait for the seeded key instead of reading the entry before it.
const nextNavigationEntryKey = async (page: Page, previous: string | null): Promise<string> => {
  await expect
    .poll(async () => {
      const key = await navigationEntryKey(page);
      return key !== null && key !== previous;
    })
    .toBe(true);
  const key = await navigationEntryKey(page);
  if (key === null) {
    throw new Error('The seeded history entry key disappeared.');
  }
  return key;
};

const openReportPeriod = async (page: Page, options?: { readonly keepFocus: boolean }): Promise<Locator> => {
  const menu = page.locator('[data-dashboard-filter-stack] .period');
  if ((await menu.getAttribute('open')) === null) {
    const trigger = menu.locator('summary');
    if (options?.keepFocus) {
      // Activate the disclosure without stealing focus or sending a second pointer press mid-gesture.
      await trigger.evaluate((element: HTMLElement) => element.click());
    } else {
      await trigger.click();
    }
  }
  return page.getByRole('region', { name: 'Report period' });
};
const activityFor = (page: Page): Locator => page.getByRole('region', { name: 'Activity' });
const activityMetricFor = (page: Page): Locator => activityFor(page).getByRole('group', { name: 'Activity metric' });
const activityExplorerFor = (page: Page): Locator =>
  activityFor(page).locator('details[aria-label="Explore activity"]');
const openActivityExplorer = async (page: Page): Promise<Locator> => {
  const explorer = activityExplorerFor(page);
  if ((await explorer.getAttribute('open')) === null) {
    await explorer.locator('summary').click();
  }
  await expect(explorer).toHaveAttribute('open', '');
  return explorer;
};
const openCustomPeriod = async (page: Page): Promise<{ from: Locator; to: Locator }> => {
  await (await openReportPeriod(page)).getByRole('button', { name: 'Choose a custom report period' }).click();
  return {
    from: page.getByLabel('From', { exact: true }),
    to: page.getByLabel('To', { exact: true }),
  };
};

test('uses one report range for the dashboard and activity chart', async ({ page }) => {
  await page.addInitScript(
    ({ enabledKey, trendKey }) => {
      Reflect.set(globalThis, enabledKey, true);
      Reflect.set(globalThis, trendKey, true);
    },
    { enabledKey: FOCUSED_REPORT_E2E_ENABLED_KEY, trendKey: FOCUSED_REPORT_E2E_VISIBLE_TREND_KEY },
  );
  await openHydratedReport(page);
  await waitForFocusedReportSettled(page);

  const period = await openReportPeriod(page);
  const activity = activityFor(page);
  await expect(period.getByRole('button', { exact: true, name: 'All time' })).toBeVisible();
  await expect(period.getByRole('button', { exact: true, name: 'Today' })).toBeVisible();
  await expect(period.getByRole('button', { exact: true, name: '7d' })).toBeVisible();
  await expect(period.getByRole('button', { exact: true, name: '30d' })).toBeVisible();
  await expect(period.getByRole('button', { exact: true, name: '90d' })).toBeVisible();
  await expect(period.getByRole('button', { name: 'Choose a custom report period' })).toBeVisible();
  await expect(period.getByRole('button', { exact: true, name: '30d' })).toHaveAttribute('aria-pressed', 'true');
  await expect(period.getByText('May 12 → Jun 11, 2026 · 31 days', { exact: true })).toBeVisible();
  await expect(period.getByText('Filters the entire report', { exact: true })).toHaveCount(0);
  await expect(activity.getByTitle('Filter by Codex')).toHaveCount(1);
  expect(
    await period
      .locator('[data-report-range-part]')
      .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-report-range-part'))),
  ).toEqual(['summary']);
  expect(
    await activity
      .locator('[data-report-range-part]')
      .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-report-range-part'))),
  ).toEqual(['total-legend', 'chart', 'chart-axis', 'activity-explorer', 'brush', 'brush-axis']);
  await expect(activity.getByText(CHART_VIEW_PATTERN)).toHaveCount(0);
  await expect(activity.getByRole('button', { name: 'Zoom chart' })).toHaveCount(0);
  await expect(activity.getByRole('slider', { name: 'Graph view start' })).toHaveCount(0);

  const chartOptions = activityExplorerFor(page);
  await expect(chartOptions).not.toHaveAttribute('open', '');
  await expect(
    activityFor(page).getByText('Harness · Day · Estimated API-equivalent value', { exact: true }),
  ).toBeVisible();
  // Grouping is a toolbar question, answered without opening the explorer.
  await expect(page.getByLabel('Group by', { exact: true })).toBeVisible();

  await chartOptions.locator('summary').click();

  await expect(chartOptions).toHaveAttribute('open', '');
  await expect(chartOptions.getByText('Group by', { exact: true })).toHaveCount(0);
  await expect(chartOptions.getByText('Interval', { exact: true })).toBeVisible();
  await expect(chartOptions.getByText('Metric', { exact: true })).toHaveCount(0);
  await expect(chartOptions.locator('[data-brush-tick]')).toHaveText(['May', 'Jun']);

  const timeline = activity.getByRole('button', {
    name: 'Inspect activity timeline. Use arrow keys to inspect days.',
  });
  await timeline.focus();
  await timeline.press('End');
  // Keyboard inspection fills a polite status readout with the inspected day.
  const readout = activity.locator('[data-timeline-readout]');
  await expect(readout).toHaveAttribute('role', 'status');
  await expect(readout).toHaveAttribute('aria-live', 'polite');
  const trend = activity.locator('[data-timeline-trend]');
  await expect(trend).toBeVisible();
  await expect(trend).toHaveText('▲ 100%');
});

test('switches API value and processed tokens locally without changing report identity', async ({ page }) => {
  await openHydratedReport(page);
  await waitForFocusedReportSettled(page);

  const activity = activityFor(page);
  const metricControl = activityMetricFor(page);
  const apiValue = metricControl.getByRole('button', { exact: true, name: 'API value' });
  const tokens = metricControl.getByRole('button', { exact: true, name: 'Tokens' });
  const sessions = metricControl.getByRole('button', { exact: true, name: 'Sessions' });
  const share = metricControl.getByRole('button', { exact: true, name: 'Share' });
  const chart = activity.locator('[data-report-range-part="chart"]');
  const firstBucket = chart.getByRole('img').first();
  await expect(metricControl.getByRole('button')).toHaveCount(4);
  await expect(apiValue).toHaveAttribute('aria-pressed', 'true');
  await expect(firstBucket).toHaveAccessibleName(API_VALUE_BUCKET_PATTERN);
  const costLabel = await firstBucket.getAttribute('aria-label');
  const initialUrl = page.url();

  const serverStateTrace = createServerStateNetworkTrace(page);
  serverStateTrace.checkpoint('activity-metric-toggle');
  await tokens.click();
  await expect(tokens).toHaveAttribute('aria-pressed', 'true');
  await expect(activity.locator('[data-timeline-metric="tokens"]')).toBeVisible();
  await expect(firstBucket).toHaveAccessibleName(PROCESSED_TOKEN_BUCKET_PATTERN);
  expect(await firstBucket.getAttribute('aria-label')).not.toBe(costLabel);

  await apiValue.click();
  await expect(apiValue).toHaveAttribute('aria-pressed', 'true');
  await expect(activity.locator('[data-timeline-metric="cost"]')).toBeVisible();
  await expect(firstBucket).toHaveAttribute('aria-label', costLabel ?? '');

  const explorer = await openActivityExplorer(page);
  await expect(explorer.getByRole('radiogroup', { name: 'Metric' })).toHaveCount(0);
  await sessions.click();
  await expect(apiValue).toHaveAttribute('aria-pressed', 'false');
  await expect(tokens).toHaveAttribute('aria-pressed', 'false');
  await expect(sessions).toHaveAttribute('aria-pressed', 'true');
  await share.click();
  await expect(share).toHaveAttribute('aria-pressed', 'true');
  await expect(metricControl.locator('[aria-pressed="true"]')).toHaveCount(1);
  await tokens.focus();
  await page.keyboard.press('Space');
  await expect(tokens).toBeFocused();
  await expect(tokens).toHaveAttribute('aria-pressed', 'true');
  await apiValue.click();
  await expect(apiValue).toHaveAttribute('aria-pressed', 'true');

  expect(page.url()).toBe(initialUrl);
  expect(serverStateTrace.counts('activity-metric-toggle')).toEqual({
    operations: {},
    owners: {},
    routeData: 0,
    totalRpc: 0,
  });
  serverStateTrace.dispose();
});

test('keeps period targets tactile and wraps chart options below the narrow viewport', async ({ page }) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await openHydratedReport(page);
  await waitForFocusedReportSettled(page);

  const period = await openReportPeriod(page);
  const periodButtons = period.getByRole('button');
  await expect(periodButtons).toHaveCount(6);
  for (const button of await periodButtons.all()) {
    expect(Math.round((await button.boundingBox())?.height ?? 0)).toBeGreaterThanOrEqual(44);
  }
  const activityMetricButtons = activityMetricFor(page).getByRole('button');
  await expect(activityMetricButtons).toHaveCount(4);
  for (const button of await activityMetricButtons.all()) {
    expect(Math.round((await button.boundingBox())?.height ?? 0)).toBeGreaterThanOrEqual(44);
  }

  await period.getByRole('button', { name: 'Choose a custom report period' }).click();
  await waitForFocusedReportSettled(page);
  const customFields = period.locator('[data-report-range-part="adjustments"]');
  const customInputs = customFields.getByRole('textbox');
  await expect(customInputs).toHaveCount(2);
  await expect(customFields.locator('input[title="Date as YYYY-MM-DD"]')).toHaveCount(2);
  const customGeometry = await customFields.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return {
      clientWidth: element.clientWidth,
      left: bounds.left,
      right: bounds.right,
      scrollWidth: element.scrollWidth,
      viewportWidth: document.documentElement.clientWidth,
    };
  });
  expect(customGeometry.scrollWidth).toBeLessThanOrEqual(customGeometry.clientWidth);
  expect(customGeometry.left).toBeGreaterThanOrEqual(0);
  expect(customGeometry.right).toBeLessThanOrEqual(customGeometry.viewportWidth);
  for (const input of await customInputs.all()) {
    const bounds = await input.boundingBox();
    expect(bounds?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((bounds?.x ?? 0) + (bounds?.width ?? customGeometry.viewportWidth + 1)).toBeLessThanOrEqual(
      customGeometry.viewportWidth,
    );
  }

  await page.setViewportSize({ height: 844, width: 320 });
  const summary = activityExplorerFor(page).locator('summary');
  const geometry = await summary.evaluate((element) => {
    const current = element.querySelector('span:last-child');
    if (!(current instanceof HTMLElement)) {
      throw new Error('Expected the current chart-options summary');
    }
    const currentStyle = getComputedStyle(current);
    return {
      clientWidth: element.clientWidth,
      currentMinWidth: currentStyle.minWidth,
      currentWhiteSpace: currentStyle.whiteSpace,
      scrollWidth: element.scrollWidth,
    };
  });

  expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth);
  expect(geometry.currentMinWidth).toBe('0px');
  expect(geometry.currentWhiteSpace).toBe('normal');
});

test('restores a bounded 90d period from a mobile deep link, reload, and history', async ({ page }) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await openHydratedReport(page, ninetyDayReportUrl());
  await waitForFocusedReportSettled(page);

  let period = await openReportPeriod(page);
  await expect(period.getByRole('button', { exact: true, name: '90d' })).toHaveAttribute('aria-pressed', 'true');
  await expect(
    (await openReportPeriod(page)).getByText('Mar 13 → Jun 11, 2026 · 91 days', { exact: true }),
  ).toBeVisible();
  const executiveValue = page.getByRole('region', { name: 'Estimated API-equivalent value' });
  await expect(executiveValue).toContainText('last 90 days');
  await expect(executiveValue).toContainText('No previous period exists before the full recorded range.');

  await page.reload();
  await waitForFocusedReportSettled(page);
  period = await openReportPeriod(page);
  await expect(period.getByRole('button', { exact: true, name: '90d' })).toHaveAttribute('aria-pressed', 'true');

  await page.goto('/?range=90d');
  await waitForFocusedReportSettled(page);
  await expect((await openReportPeriod(page)).getByRole('button', { exact: true, name: '90d' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await period.getByRole('button', { exact: true, name: '7d' }).click();
  await waitForFocusedReportSettled(page);
  await expect.poll(() => reportRangeValue(page)).toContain('7d');

  await page.goBack();
  await waitForFocusedReportSettled(page);
  await expect.poll(() => reportRangeValue(page)).toContain('90d');
  await expect((await openReportPeriod(page)).getByRole('button', { exact: true, name: '90d' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await page.goForward();
  await waitForFocusedReportSettled(page);
  await expect.poll(() => reportRangeValue(page)).toContain('7d');
  await expect((await openReportPeriod(page)).getByRole('button', { exact: true, name: '7d' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('compares 90d with the previous equal-length period when that boundary has data', async ({ page }) => {
  await page.addInitScript(
    ({ comparisonKey, enabledKey }) => {
      Reflect.set(globalThis, enabledKey, true);
      Reflect.set(globalThis, comparisonKey, true);
    },
    {
      comparisonKey: FOCUSED_REPORT_E2E_NINETY_DAY_COMPARISON_KEY,
      enabledKey: FOCUSED_REPORT_E2E_ENABLED_KEY,
    },
  );
  await openHydratedReport(page);

  await (await openReportPeriod(page)).getByRole('button', { exact: true, name: '90d' }).click();
  await waitForFocusedReportSettled(page);

  const executiveValue = page.getByRole('region', { name: 'Estimated API-equivalent value' });
  await expect(executiveValue.locator('strong').first()).toHaveText('$3.54');
  await expect(executiveValue).toContainText('321% higher than the previous equal-length period.');
  await expect(executiveValue).not.toContainText('Partially measured');
  await expect(executiveValue).not.toContainText('No previous period');
  await expect(page.locator('[data-period-insight]')).toHaveCount(1);
});

test('uses clickable heatmap days as Rhythm activity-day controls without a native date input', async ({ page }) => {
  await openHydratedReport(page);

  const calendar = page.getByRole('toolbar', { name: CALENDAR_NAME_PATTERN });
  const rhythm = page.locator('section').filter({ has: calendar });
  const heatmapDays = calendar.locator('button[data-heatmap-day]');
  await expect(rhythm.getByRole('heading', { exact: true, name: 'Rhythm' })).toBeVisible();
  await expect(rhythm.locator('input[type="date"]')).toHaveCount(0);
  expect(await heatmapDays.count()).toBeGreaterThan(0);

  await heatmapDays.first().click();
  await waitForFocusedReportSettled(page);
  await expect(reportViewsFor(page).getByRole('link', { exact: true, name: 'Sessions' })).toHaveAttribute(
    'aria-current',
    'page',
  );
});

test('filters the report from non-empty Punchcard cells with click and keyboard', async ({ page }) => {
  await openHydratedReport(page);

  const heading = page.getByRole('heading', { exact: true, name: 'Punchcard' });
  const punchcard = heading.locator('xpath=ancestor::section[1]');
  const timeCellButtons = punchcard.getByRole('button', { name: PUNCHCARD_CELL_BUTTON_PATTERN });
  await expect(heading).toBeVisible();
  expect(await timeCellButtons.count()).toBeGreaterThan(0);
  await expect(punchcard.locator('[data-punchcard-visual] [title]')).toHaveCount(0);
  await expect(punchcard.locator('button[aria-label$=", 0 sessions"]')).toHaveCount(0);

  const ariaLabel = await timeCellButtons.first().getAttribute('aria-label');
  if (ariaLabel === null) {
    throw new Error('Expected a Punchcard cell label');
  }
  const match = ariaLabel.match(PUNCHCARD_CELL_LABEL_PATTERN);
  if (!match) {
    throw new Error('Expected a canonical Punchcard cell label');
  }
  const weekday = match[1] ?? '';
  const hour = match[2] ?? '';
  const formattedCount = match[3] ?? '';
  const weekdayCodes = new Map<string, string>([
    ['Monday', 'MON'],
    ['Tuesday', 'TUE'],
    ['Wednesday', 'WED'],
    ['Thursday', 'THU'],
    ['Friday', 'FRI'],
    ['Saturday', 'SAT'],
    ['Sunday', 'SUN'],
  ]);
  const weekdayCode = weekdayCodes.get(weekday);
  if (!(weekdayCode && hour && formattedCount)) {
    throw new Error('Expected a complete Punchcard cell label');
  }
  const timeCellValue = `${weekdayCode}-${hour}`;
  const period = `${weekday} ${hour}:00–${hour}:59`;
  const timePill = page.getByTitle('Clear Time filter');
  const summary = page.locator('[data-active-filters] span[aria-live="polite"]').filter({
    hasText: SESSION_SUMMARY_PATTERN,
  });
  const firstTimeCell = punchcard.getByRole('button', { exact: true, name: ariaLabel });

  await firstTimeCell.focus();
  await firstTimeCell.press('Enter');
  await expect.poll(() => new URL(page.url()).searchParams.get('timeCell')).toBe(timeCellValue);
  await waitForFocusedReportSettled(page);
  await expect(timePill).toHaveText(`Time · ${period} ×`);
  await expect(summary).toContainText(`${formattedCount} / `);

  await timePill.click();
  await expect.poll(() => new URL(page.url()).searchParams.get('timeCell')).toBeNull();
  await waitForFocusedReportSettled(page);
  await expect(timePill).toHaveCount(0);

  await punchcard.getByRole('button', { exact: true, name: ariaLabel }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('timeCell')).toBe(timeCellValue);
  await waitForFocusedReportSettled(page);
  await expect(timePill).toHaveText(`Time · ${period} ×`);
  await timePill.click();
  await expect.poll(() => new URL(page.url()).searchParams.get('timeCell')).toBeNull();
  await waitForFocusedReportSettled(page);
});

test('changes every chart option from its segmented controls', async ({ page }) => {
  await openHydratedReport(page);

  const chartOptions = await openActivityExplorer(page);
  const groupBy = page.getByLabel('Group by', { exact: true });

  for (const option of ['Campaign', 'Machine', 'Origin', 'Model', 'Provider', 'Project', 'Harness']) {
    await groupBy.selectOption({ label: option });
    await expect(groupBy).toHaveValue(option.toLowerCase());
  }

  for (const option of ['Week', 'Month', 'Day']) {
    await chartOptions.getByRole('radio', { exact: true, name: option }).click();
    await expect(chartOptions.getByRole('radio', { exact: true, name: option })).toBeChecked();
  }
  await chartOptions.getByRole('radio', { exact: true, name: 'Auto (Day)' }).click();
  await expect(chartOptions.getByRole('radio', { exact: true, name: 'Auto (Day)' })).toBeChecked();

  for (const option of ['Share', 'Sessions', 'Tokens', 'API value']) {
    await activityMetricFor(page).getByRole('button', { exact: true, name: option }).click();
    await expect(activityMetricFor(page).getByRole('button', { exact: true, name: option })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  }
  await expect(
    activityFor(page).getByText('Harness · Day · Estimated API-equivalent value', { exact: true }),
  ).toBeVisible();
});

test('resolves Auto to Week for a long readable custom range and permits a Day override', async ({ page }) => {
  await openHydratedReport(page, '/?range=2026-01-01..2026-06-11');
  await waitForFocusedReportSettled(page);

  const activity = activityFor(page);
  const chartOptions = await openActivityExplorer(page);
  const buckets = activity.locator('[data-report-range-part="chart"] [role="img"]');
  await expect(chartOptions.getByRole('radio', { exact: true, name: 'Auto (Week)' })).toBeChecked();
  await expect(activity.getByText('Harness · Week · Estimated API-equivalent value', { exact: true })).toBeVisible();
  const weeklyBucketCount = await buckets.count();

  await chartOptions.getByRole('radio', { exact: true, name: 'Day' }).click();
  await waitForFocusedReportSettled(page);
  await expect(activity.getByText('Harness · Day · Estimated API-equivalent value', { exact: true })).toBeVisible();
  await expect.poll(() => buckets.count()).toBeGreaterThan(weeklyBucketCount);

  await page.goto('/?range=2024-01-01..2026-06-11');
  await waitForFocusedReportSettled(page);
  const monthActivity = activityFor(page);
  const monthOptions = await openActivityExplorer(page);
  await expect(monthOptions.getByRole('radio', { exact: true, name: 'Auto (Month)' })).toBeChecked();
  await expect(
    monthActivity.getByText('Harness · Month · Estimated API-equivalent value', { exact: true }),
  ).toBeVisible();
});

test('keeps readable open ranges ordered outside the known report domain', async ({ page }) => {
  await openHydratedReport(page, '/?range=..2025-01-01');
  await waitForFocusedReportSettled(page);
  await expect((await openReportPeriod(page)).getByText('Jan 1 → Jan 01, 2025 · 1 day', { exact: true })).toBeVisible();

  await page.goto('/?range=2027-01-01..');
  await waitForFocusedReportSettled(page);
  await expect((await openReportPeriod(page)).getByText('Jan 1 → Jan 01, 2027 · 1 day', { exact: true })).toBeVisible();
});

test('groups the timeline by campaign, machine, and origin with matching legends', async ({ page }) => {
  await openHydratedReport(page);

  const activity = activityFor(page);
  await openActivityExplorer(page);

  await page.getByLabel('Group by', { exact: true }).selectOption({ label: 'Campaign' });
  await expect(activity.getByText('Campaign · Day · Estimated API-equivalent value', { exact: true })).toBeVisible();
  await expect(activity.getByTitle('Build report UI', { exact: true })).toContainText('Build report UI');
  await expect(activity.getByTitle('Recover Claude history', { exact: true })).toContainText('Recover Claude history');
  // `Inspect OpenCode root` runs a free model, so it carries no API-equivalent value and the value
  // legend legitimately omits it. It has to reappear once the metric counts sessions instead.
  await expect(activity.getByTitle('Inspect OpenCode root', { exact: true })).toHaveCount(0);
  await activityMetricFor(page).getByRole('button', { exact: true, name: 'Sessions' }).click();
  await expect(activity.getByTitle('Inspect OpenCode root', { exact: true })).toContainText('Inspect OpenCode root');
  await activityMetricFor(page).getByRole('button', { exact: true, name: 'API value' }).click();

  await page.getByLabel('Group by', { exact: true }).selectOption({ label: 'Machine' });
  await expect(activity.getByText('Machine · Day · Estimated API-equivalent value', { exact: true })).toBeVisible();
  await expect(activity.getByTitle('Filter by Fixture Machine · Stale')).toContainText('Fixture Machine · Stale');
  // The unattributed session is the free-model one, so the value legend drops it for the same reason
  // as the campaign above. Counting sessions brings it back.
  await expect(activity.getByTitle('Unknown machine')).toHaveCount(0);

  await activityMetricFor(page).getByRole('button', { exact: true, name: 'Sessions' }).click();
  await expect(activity.getByTitle('Unknown machine')).toContainText('Unknown machine');
  await page.getByLabel('Group by', { exact: true }).selectOption({ label: 'Origin' });
  await expect(activity.getByText('Origin · Day · Sessions', { exact: true })).toBeVisible();
  await expect(activity.getByRole('button', { name: HUMAN_LEGEND_PATTERN })).toContainText('Human');
  await expect(activity.getByRole('button', { name: DELEGATED_LEGEND_PATTERN })).toContainText('Delegated');
});

test('a keyboard series on a brush handle commits one range', async ({ page }) => {
  // Paused page timers: the 600 ms keyboard settle elapses only when the test advances the clock.
  await page.clock.install();
  await openHydratedReport(page);
  const explorer = await openActivityExplorer(page);
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
  const startHandle = explorer.getByRole('slider', { name: 'Start date' });
  const seriesStart = Number(await startHandle.getAttribute('aria-valuenow'));
  const beforeUrl = page.url();
  const beforeKey = await navigationEntryKey(page);
  // One navigation emits several events for one address: count changes from the last seen one.
  const addresses: string[] = [];
  let lastAddress = beforeUrl;
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame() && frame.url() !== lastAddress) {
      lastAddress = frame.url();
      addresses.push(lastAddress);
    }
  });

  await startHandle.focus();
  for (let key = 0; key < 3; key += 1) {
    await page.keyboard.press('ArrowRight');
  }
  // The handle follows every key at once; the address waits for the series to settle.
  await expect(startHandle).toHaveAttribute('aria-valuenow', String(seriesStart + 3));
  await page.clock.runFor(500);
  await page.waitForTimeout(300);
  expect(page.url()).toBe(beforeUrl);

  await page.clock.runFor(100);
  await expect.poll(() => page.url()).not.toBe(beforeUrl);
  await page.waitForTimeout(300);
  expect(addresses).toHaveLength(1);
  await expect(startHandle).toHaveAttribute('aria-valuenow', String(seriesStart + 3));

  // One history entry for the whole series: Back returns to the range before it.
  await nextNavigationEntryKey(page, beforeKey);
  await page.goBack();
  await expect.poll(() => page.url()).toBe(beforeUrl);
});

test('a history traversal during a keyboard series drops the series', async ({ page }) => {
  await page.clock.install();
  await openHydratedReport(page);
  const restoredUrl = page.url();
  const period = await openReportPeriod(page);
  await period.getByRole('button', { exact: true, name: '90d' }).click();
  await expect.poll(() => reportRangeValue(page)).toContain('90d');
  await waitForFocusedReportSettled(page);
  const explorer = await openActivityExplorer(page);
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
  const startHandle = explorer.getByRole('slider', { name: 'Start date' });
  const seriesStart = Number(await startHandle.getAttribute('aria-valuenow'));

  await startHandle.focus();
  await page.keyboard.press('ArrowRight');
  await expect(startHandle).toHaveAttribute('aria-valuenow', String(seriesStart + 1));
  await page.goBack();
  await expect.poll(() => page.url()).toBe(restoredUrl);
  // Past the settle deadline: the dropped series must not commit over the restored entry.
  await page.clock.runFor(1000);
  await page.waitForTimeout(300);
  expect(page.url()).toBe(restoredUrl);
  expect(reportRangeValue(page)).toBeNull();
});

test('a dropped keyboard series retires its headline preview', async ({ page }) => {
  await page.clock.install();
  await openHydratedReport(page);
  const explorer = await openActivityExplorer(page);
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
  const startHandle = explorer.getByRole('slider', { name: 'Start date' });
  const hero = page.getByRole('region', { name: 'Estimated API-equivalent value' });

  // An earlier settled series: its commit leaves the explorer waiting for that commit to land.
  await startHandle.focus();
  await page.keyboard.press('ArrowRight');
  await page.clock.runFor(600);
  await expect.poll(() => reportRangeValue(page)).not.toBeNull();
  await waitForFocusedReportSettled(page);
  await expect(hero.locator('[aria-busy="true"]')).toHaveCount(0);
  const settledRange = reportRangeValue(page);

  // An edit that keeps the range, so Back restores an entry with the range already rendered.
  const query = page.getByRole('combobox', { name: 'Filter sessions by title, project, model, provider, or harness' });
  await query.click();
  await query.pressSequentially('a');
  await query.press('Enter');
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('a');
  await waitForFocusedReportSettled(page);

  await startHandle.focus();
  await page.keyboard.press('ArrowRight');
  await expect(hero.locator('[aria-busy="true"]').first()).toBeVisible();
  await page.goBack();
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBeNull();
  expect(reportRangeValue(page)).toBe(settledRange);
  // The dropped series' figure must not stay in the headline as a pending preview.
  await expect(hero.locator('[aria-busy="true"]')).toHaveCount(0);
});

test('a pointer gesture on one brush settles a keyboard series on the other', async ({ page }) => {
  await page.clock.install();
  await openHydratedReport(page);
  const explorer = await openActivityExplorer(page);
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
  // A custom period shows the period brush beside the Activity brush.
  await explorer.getByRole('slider', { name: 'Start date' }).focus();
  await page.keyboard.press('ArrowRight');
  await page.clock.runFor(600);
  await expect.poll(() => reportRangeValue(page)).not.toBeNull();
  await waitForFocusedReportSettled(page);
  const periodBrush = (await openReportPeriod(page)).locator('[data-report-range-part="period-brush"]');
  await expect(periodBrush).toBeVisible();
  const settledRange = reportRangeValue(page);
  const periodStart = periodBrush.getByRole('slider', { name: 'Start date' });
  // A pending series on the period brush, then a drag on the Activity brush before it settles.
  await periodStart.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  const keyedStart = await periodStart.getAttribute('aria-valuetext');
  const endHandle = explorer.getByRole('slider', { name: 'End date' });
  await endHandle.scrollIntoViewIfNeeded();
  const box = await endHandle.boundingBox();
  if (!box) {
    throw new Error('The Activity end handle has no box to drag');
  }
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  // The press settled the series: its range lands while the drag is still under way.
  await expect.poll(() => reportRangeValue(page)).not.toBe(settledRange);
  await page.mouse.move(box.x + box.width / 2 - 120, box.y + box.height / 2, { steps: 6 });
  const draggedEnd = await endHandle.getAttribute('aria-valuetext');
  // Every value the dragged handle shows from the release on: it must not jump back in between.
  await endHandle.evaluate((element) => {
    const shown: (string | null)[] = [];
    Reflect.set(globalThis, '__shownEnds', shown);
    new MutationObserver(() => shown.push(element.getAttribute('aria-valuetext'))).observe(element, {
      attributeFilter: ['aria-valuetext'],
    });
  });
  await page.mouse.up();
  await page.waitForTimeout(500);
  const afterDrag = reportRangeValue(page);
  expect(afterDrag).not.toBe(settledRange);
  await page.clock.runFor(1000);
  await page.waitForTimeout(500);
  // Past the settle deadline: the series settled at the press, so it cannot overwrite the drag.
  expect(reportRangeValue(page)).toBe(afterDrag);
  // Both edits survive: the keyed period start and the dragged Activity end.
  await waitForFocusedReportSettled(page);
  await openReportPeriod(page);
  await expect(periodStart).toHaveAttribute('aria-valuetext', keyedStart ?? '');
  await expect(explorer.getByRole('slider', { name: 'Start date' })).toHaveAttribute(
    'aria-valuetext',
    keyedStart ?? '',
  );
  await expect(endHandle).toHaveAttribute('aria-valuetext', draggedEnd ?? '');
  const otherShownEnds = await page.evaluate((expected) => {
    const shown: unknown = Reflect.get(globalThis, '__shownEnds');
    return Array.isArray(shown) ? shown.filter((value) => value !== expected) : ['no record'];
  }, draggedEnd);
  expect(otherShownEnds).toEqual([]);
});

test('a key on one brush during a pointer drag on the other edits nothing', async ({ page }) => {
  await page.clock.install();
  await openHydratedReport(page);
  const explorer = await openActivityExplorer(page);
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
  // A custom period shows the period brush beside the Activity brush.
  const activityStart = explorer.getByRole('slider', { name: 'Start date' });
  await activityStart.focus();
  await page.keyboard.press('ArrowRight');
  await page.clock.runFor(600);
  await expect.poll(() => reportRangeValue(page)).not.toBeNull();
  await waitForFocusedReportSettled(page);
  const periodBrush = (await openReportPeriod(page, { keepFocus: true })).locator(
    '[data-report-range-part="period-brush"]',
  );
  await expect(periodBrush).toBeVisible();
  const settledStart = await activityStart.getAttribute('aria-valuetext');
  // Focus stays on the Activity handle: a press on the period brush does not move it.
  const periodEnd = periodBrush.getByRole('slider', { name: 'End date' });
  await periodEnd.scrollIntoViewIfNeeded();
  const box = await periodEnd.boundingBox();
  if (!box) {
    throw new Error('The period end handle has no box to drag');
  }
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 60, box.y + box.height / 2, { steps: 4 });
  await expect(activityStart).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await page.mouse.move(box.x + box.width / 2 - 120, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  const draggedEnd = await periodEnd.getAttribute('aria-valuetext');
  await page.waitForTimeout(500);
  const afterDrag = reportRangeValue(page);
  await page.clock.runFor(1000);
  await page.waitForTimeout(500);
  // The key during the drag started no series: nothing commits over the drag after it.
  expect(reportRangeValue(page)).toBe(afterDrag);
  await waitForFocusedReportSettled(page);
  await expect(activityStart).toHaveAttribute('aria-valuetext', settledStart ?? '');
  await expect(explorer.getByRole('slider', { name: 'End date' })).toHaveAttribute('aria-valuetext', draggedEnd ?? '');
});

type BrushHandleName = 'End date' | 'Start date';

interface IntervalCrossing {
  /** Interval Auto resolves once the keyed range lands. */
  readonly crossedTo: 'Day' | 'Week';
  /** The brush that takes the keyboard series; the other one takes the pointer drag. */
  readonly keyed: 'activity' | 'period';
  /** The handle ArrowRight moves ten days; the drag moves the other endpoint inwards. */
  readonly keyedHandle: BrushHandleName;
  readonly startUrl: string;
}

// A keyboard series whose range crosses Auto's 120-day limit, then a drag on the other brush that
// starts before the series' navigation lands: the address then changes the interval as well as the
// range, which must not read as a range this brush neither holds nor adopted.
const expectBothEditsAcrossAnIntervalChange = async (page: Page, crossing: IntervalCrossing): Promise<void> => {
  await page.clock.install();
  await openHydratedReport(page, crossing.startUrl);
  await waitForFocusedReportSettled(page);
  const explorer = await openActivityExplorer(page);
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
  const startRange = reportRangeValue(page);
  const startInterval = crossing.crossedTo === 'Week' ? 'Day' : 'Week';
  await expect(explorer.getByRole('radio', { exact: true, name: `Auto (${startInterval})` })).toBeChecked();
  const periodBrush = (await openReportPeriod(page)).locator('[data-report-range-part="period-brush"]');
  await expect(periodBrush).toBeVisible();
  const keyedBrush = crossing.keyed === 'period' ? periodBrush : explorer;
  const draggedBrush = crossing.keyed === 'period' ? explorer : periodBrush;
  const draggedHandle: BrushHandleName = crossing.keyedHandle === 'Start date' ? 'End date' : 'Start date';
  const keyed = keyedBrush.getByRole('slider', { name: crossing.keyedHandle });
  await keyed.focus();
  for (let press = 0; press < 10; press += 1) {
    await page.keyboard.press('ArrowRight');
  }
  const keyedValue = await keyed.getAttribute('aria-valuetext');
  const dragged = draggedBrush.getByRole('slider', { name: draggedHandle });
  if (crossing.keyed === 'activity') {
    await openReportPeriod(page, { keepFocus: true });
  }
  await dragged.scrollIntoViewIfNeeded();
  const box = await dragged.boundingBox();
  if (!box) {
    throw new Error('The dragged handle has no box');
  }
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  // The press settled the series: its range lands, with the other interval, while the drag is under way.
  await expect.poll(() => reportRangeValue(page)).not.toBe(startRange);
  const seriesRange = reportRangeValue(page);
  await expect(explorer.getByRole('radio', { exact: true, name: `Auto (${crossing.crossedTo})` })).toBeChecked();
  const inwards = draggedHandle === 'Start date' ? 30 : -30;
  await page.mouse.move(box.x + box.width / 2 + inwards, box.y + box.height / 2, { steps: 4 });
  const draggedValue = await dragged.getAttribute('aria-valuetext');
  // Every value the dragged handle shows from the release on: it must not jump back in between.
  await dragged.evaluate((element) => {
    const shown: (string | null)[] = [];
    Reflect.set(globalThis, '__shownDragged', shown);
    new MutationObserver(() => shown.push(element.getAttribute('aria-valuetext'))).observe(element, {
      attributeFilter: ['aria-valuetext'],
    });
  });
  await page.mouse.up();
  // The drag's own range lands after the series' one, and the address holds both edits.
  const bothEdits =
    crossing.keyedHandle === 'End date'
      ? customRangeOf(draggedValue, keyedValue)
      : customRangeOf(keyedValue, draggedValue);
  expect(bothEdits).not.toBe(seriesRange);
  await expect.poll(() => reportRangeValue(page)).toBe(bothEdits);
  const afterDrag = reportRangeValue(page);
  await page.clock.runFor(1000);
  await page.waitForTimeout(500);
  expect(reportRangeValue(page)).toBe(afterDrag);
  await waitForFocusedReportSettled(page);
  // Both edits survive on both brushes: the keyed endpoint and the dragged one.
  await openReportPeriod(page);
  for (const brush of [periodBrush, explorer]) {
    await expect(brush.getByRole('slider', { name: crossing.keyedHandle })).toHaveAttribute(
      'aria-valuetext',
      keyedValue ?? '',
    );
    await expect(brush.getByRole('slider', { name: draggedHandle })).toHaveAttribute(
      'aria-valuetext',
      draggedValue ?? '',
    );
  }
  const otherShownValues = await page.evaluate((expected) => {
    const shown: unknown = Reflect.get(globalThis, '__shownDragged');
    return Array.isArray(shown) ? shown.filter((value) => value !== expected) : ['no record'];
  }, draggedValue);
  expect(otherShownValues).toEqual([]);
};

test('a period keyboard series that turns Auto from days to weeks keeps a drag on the Activity brush', async ({
  page,
}) => {
  await expectBothEditsAcrossAnIntervalChange(page, {
    crossedTo: 'Week',
    keyed: 'period',
    keyedHandle: 'End date',
    startUrl: '/?range=2026-01-20..2026-05-15',
  });
});

test('a period keyboard series that turns Auto from weeks to days keeps a drag on the Activity brush', async ({
  page,
}) => {
  await expectBothEditsAcrossAnIntervalChange(page, {
    crossedTo: 'Day',
    keyed: 'period',
    keyedHandle: 'Start date',
    startUrl: '/?range=2026-01-20..2026-05-25',
  });
});

test('an Activity keyboard series that turns Auto from days to weeks keeps a drag on the period brush', async ({
  page,
}) => {
  await expectBothEditsAcrossAnIntervalChange(page, {
    crossedTo: 'Week',
    keyed: 'activity',
    keyedHandle: 'End date',
    startUrl: '/?range=2026-01-20..2026-05-15',
  });
});

test('an Activity keyboard series that turns Auto from weeks to days keeps a drag on the period brush', async ({
  page,
}) => {
  await expectBothEditsAcrossAnIntervalChange(page, {
    crossedTo: 'Day',
    keyed: 'activity',
    keyedHandle: 'Start date',
    startUrl: '/?range=2026-01-20..2026-05-25',
  });
});

test('a drag released before the series it settled has landed keeps both edits', async ({ page }) => {
  await page.clock.install();
  await openHydratedReport(page, '/?range=2026-01-20..2026-05-15');
  await waitForFocusedReportSettled(page);
  const explorer = await openActivityExplorer(page);
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
  const startRange = reportRangeValue(page);
  const periodBrush = (await openReportPeriod(page)).locator('[data-report-range-part="period-brush"]');
  await expect(periodBrush).toBeVisible();
  const keyed = periodBrush.getByRole('slider', { name: 'End date' });
  await keyed.focus();
  for (let press = 0; press < 10; press += 1) {
    await page.keyboard.press('ArrowRight');
  }
  const keyedValue = await keyed.getAttribute('aria-valuetext');
  const dragged = explorer.getByRole('slider', { name: 'Start date' });
  await dragged.scrollIntoViewIfNeeded();
  const draggedBefore = await dragged.getAttribute('aria-valuetext');
  // Press, move and release in one task: no navigation can land before the release, so the drag's
  // own range is queued behind the series' range it adopted at the press.
  await dragged.evaluate((element) => {
    const shown: (string | null)[] = [];
    Reflect.set(globalThis, '__shownDragged', shown);
    new MutationObserver(() => shown.push(element.getAttribute('aria-valuetext'))).observe(element, {
      attributeFilter: ['aria-valuetext'],
    });
    const box = element.getBoundingClientRect();
    const clientY = box.top + box.height / 2;
    const pointer = (type: string, clientX: number): PointerEvent =>
      new PointerEvent(type, {
        bubbles: true,
        button: 0,
        buttons: type === 'pointerup' ? 0 : 1,
        cancelable: true,
        clientX,
        clientY,
        isPrimary: true,
        pointerId: 1,
        pointerType: 'mouse',
      });
    const startX = box.left + box.width / 2;
    element.dispatchEvent(pointer('pointerdown', startX));
    for (let step = 1; step <= 4; step += 1) {
      element.dispatchEvent(pointer('pointermove', startX + step * 10));
    }
    element.dispatchEvent(pointer('pointerup', startX + 40));
  });
  const draggedValue = await dragged.getAttribute('aria-valuetext');
  expect(draggedValue).not.toBe(draggedBefore);
  // The address ends on both edits: the series' end day and the dragged start day. Waiting for that
  // exact range also refuses an intermediate address that holds the series' range only.
  const bothEdits = customRangeOf(draggedValue, keyedValue);
  expect(bothEdits).not.toBe(startRange);
  await expect.poll(() => reportRangeValue(page)).toBe(bothEdits);
  await waitForFocusedReportSettled(page);
  const landed = reportRangeValue(page);
  // Past the settle deadline: nothing commits over the drag after it.
  await page.clock.runFor(1000);
  await page.waitForTimeout(500);
  expect(reportRangeValue(page)).toBe(landed);
  await openReportPeriod(page);
  for (const brush of [periodBrush, explorer]) {
    await expect(brush.getByRole('slider', { name: 'End date' })).toHaveAttribute('aria-valuetext', keyedValue ?? '');
    await expect(brush.getByRole('slider', { name: 'Start date' })).toHaveAttribute(
      'aria-valuetext',
      draggedValue ?? '',
    );
  }
  // From the release on, the dragged handle shows the dragged day only.
  const otherShownValues = await page.evaluate((expected) => {
    const shown: unknown = Reflect.get(globalThis, '__shownDragged');
    return Array.isArray(shown) ? shown.filter((value) => value !== expected) : ['no record'];
  }, draggedValue);
  expect(otherShownValues).toEqual([]);
});

for (const keyed of ['period', 'Activity'] as const) {
  test(`a ${keyed} commit back to the address before the first commit landed ends on that address`, async ({
    page,
  }) => {
    await openHydratedReport(page, '/?range=2026-01-20..2026-05-15');
    await waitForFocusedReportSettled(page);
    const explorer = await openActivityExplorer(page);
    const periodBrush = (await openReportPeriod(page)).locator('[data-report-range-part="period-brush"]');
    await expect(periodBrush).toBeVisible();
    const brush = keyed === 'period' ? periodBrush : explorer;
    const entriesBefore = await page.evaluate(() => window.history.length);
    // Two series in one task, each settled by its blur: the first commits May 18, the second commits
    // May 15 again before May 18 can land. The page is heading to May 18 then, so the second commit
    // is sent, and it aborts the first.
    await brush.getByRole('slider', { name: 'End date' }).evaluate((element: HTMLElement) => {
      for (const key of ['ArrowRight', 'ArrowLeft']) {
        element.focus();
        for (let press = 0; press < 3; press += 1) {
          element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key }));
        }
        element.blur();
      }
    });
    // Only the commit that was not aborted adds a history entry.
    await expect.poll(() => page.evaluate(() => window.history.length)).toBe(entriesBefore + 1);
    await waitForFocusedReportSettled(page);
    expect(reportRangeValue(page)).toBe('2026-01-20..2026-05-15');
    await openReportPeriod(page);
    for (const shown of [periodBrush, explorer]) {
      await expect(shown.getByRole('slider', { name: 'End date' })).toHaveAttribute('aria-valuetext', 'May 15, 2026');
    }
    // The aborted range is a new edit: committing it again is sent and lands.
    await brush.getByRole('slider', { name: 'End date' }).evaluate((element: HTMLElement) => {
      element.focus();
      for (let press = 0; press < 3; press += 1) {
        element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowRight' }));
      }
      element.blur();
    });
    await expect.poll(() => reportRangeValue(page)).toBe('2026-01-20..2026-05-18');
    await waitForFocusedReportSettled(page);
    await openReportPeriod(page);
    for (const shown of [periodBrush, explorer]) {
      await expect(shown.getByRole('slider', { name: 'End date' })).toHaveAttribute('aria-valuetext', 'May 18, 2026');
    }
  });
}

for (const [written, address] of [
  ['with its parameters in another order', '/?tab=sessions&range=2026-01-20..2026-05-15'],
  [
    'with its range written as JSON',
    `/?range=${encodeURIComponent(JSON.stringify({ from: '2026-01-20', mode: 'custom', to: '2026-05-15' }))}`,
  ],
] as const) {
  test(`a commit back to an address ${written} is sent and waited for`, async ({ page }) => {
    await openHydratedReport(page, address);
    await waitForFocusedReportSettled(page);
    const period = await openReportPeriod(page);
    const periodBrush = period.locator('[data-report-range-part="period-brush"]');
    await expect(periodBrush).toBeVisible();
    // All in one task, before anything lands: May 18, then May 15 again (the page is heading to May
    // 18, so this one is sent), then May 21, then May 18 typed in the To field. Each navigation
    // aborts the one before it, so the address lands on May 18.
    await period.evaluate((root: HTMLElement) => {
      const end = root.querySelector<HTMLElement>('[data-report-range-part="period-brush"] [aria-label="End date"]');
      const to = root.querySelector<HTMLInputElement>('#report-period-to');
      if (!(end && to)) {
        throw new Error('The period brush End handle or the To field is missing.');
      }
      for (const [key, presses] of [
        ['ArrowRight', 3],
        ['ArrowLeft', 3],
        ['ArrowRight', 6],
      ] as const) {
        end.focus();
        for (let press = 0; press < presses; press += 1) {
          end.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key }));
        }
        end.blur();
      }
      to.value = '2026-05-18';
      to.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await expect.poll(() => reportRangeValue(page)).toBe('2026-01-20..2026-05-18');
    await waitForFocusedReportSettled(page);
    // The commit back to May 15 was sent and superseded May 18 before it: May 18 reached by the To
    // field is a range the brush no longer waits for, so the brush draws it.
    await expect(periodBrush.getByRole('slider', { name: 'End date' })).toHaveAttribute(
      'aria-valuetext',
      'May 18, 2026',
    );
    expect(reportRangeValue(page)).toBe('2026-01-20..2026-05-18');
  });
}

for (const keyed of ['period', 'Activity'] as const) {
  test(`a Report views link clicked at once after a ${keyed} keyboard series keeps the committed range`, async ({
    page,
  }) => {
    await openHydratedReport(page, '/?range=2026-01-20..2026-05-15');
    await waitForFocusedReportSettled(page);
    const explorer = await openActivityExplorer(page);
    const periodBrush = (await openReportPeriod(page)).locator('[data-report-range-part="period-brush"]');
    await expect(periodBrush).toBeVisible();
    const brush = keyed === 'period' ? periodBrush : explorer;
    const sessionsLink = reportViewsFor(page).getByRole('link', { exact: true, name: 'Sessions' });
    await expect(sessionsLink).toBeVisible();
    // The series settled by its blur commits May 18; the link is clicked once the page has rendered
    // again (one microtask), long before May 18 can land.
    await brush.getByRole('slider', { name: 'End date' }).evaluate(
      async (element: HTMLElement, link) => {
        element.focus();
        for (let press = 0; press < 3; press += 1) {
          element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowRight' }));
        }
        element.blur();
        await Promise.resolve();
        (link as HTMLElement).click();
      },
      await sessionsLink.elementHandle(),
    );
    await expect.poll(() => new URL(page.url()).searchParams.get('tab')).toBe('sessions');
    await waitForFocusedReportSettled(page);
    expect(reportRangeValue(page)).toBe('2026-01-20..2026-05-18');
    await openReportPeriod(page);
    await expect(periodBrush.getByRole('slider', { name: 'End date' })).toHaveAttribute(
      'aria-valuetext',
      'May 18, 2026',
    );
  });
}

// A press on a Start handle held while a navigation the brush did not send aborts its commit of
// May 18 (from May 15) and lands. The release then either has no move, or moves and comes back,
// so the gesture ends on the range the brush drew: May 18.
const pressHeldWhileACommitIsAborted = async (
  page: Page,
  keyed: 'Activity' | 'period',
  abort: 'link' | 'traversal',
): Promise<{
  readonly brush: Locator;
  readonly release: (move: boolean) => Promise<void>;
  /** Every End date the brush showed from the release on. */
  readonly shownEndDates: () => Promise<unknown>;
}> => {
  await openHydratedReport(page, '/?range=2026-01-20..2026-05-15');
  await waitForFocusedReportSettled(page);
  const explorer = await openActivityExplorer(page);
  const period = await openReportPeriod(page);
  const periodBrush = period.locator('[data-report-range-part="period-brush"]');
  await expect(periodBrush).toBeVisible();
  const brush = keyed === 'period' ? periodBrush : explorer;
  const end = brush.getByRole('slider', { name: 'End date' });
  const start = brush.getByRole('slider', { name: 'Start date' });
  let presses = 3;
  if (abort === 'traversal') {
    // An earlier entry of the same view to go back to: May 12, then May 15 again by Back.
    await end.evaluate((element: HTMLElement) => {
      element.focus();
      for (let press = 0; press < 3; press += 1) {
        element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowLeft' }));
      }
      element.blur();
    });
    await expect.poll(() => reportRangeValue(page)).toBe('2026-01-20..2026-05-12');
    await waitForFocusedReportSettled(page);
    presses = 6;
  }
  const link = await reportViewsFor(page).getByRole('link', { exact: true, name: 'Sessions' }).elementHandle();
  // One task: the series settled by its blur commits May 18, the abort starts (a Report views link
  // clicked before its address could follow the heading, so it still names May 15, or Back to May
  // 15), and the Start handle is pressed before anything lands.
  await end.evaluate(
    async (element: HTMLElement, { abortWith, linkElement, pressCount, startElement }) => {
      element.focus();
      for (let press = 0; press < pressCount; press += 1) {
        element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowRight' }));
      }
      element.blur();
      let traversal: Promise<void> | undefined;
      if (abortWith === 'link') {
        (linkElement as HTMLElement).click();
      } else {
        // The address already says May 15 before Back. Wait for popstate to dismiss the menu
        // before reopening it, while still pressing the handle in the same task as Back.
        traversal = new Promise((resolve) => window.addEventListener('popstate', () => resolve(), { once: true }));
        window.history.back();
      }
      const box = (startElement as HTMLElement).getBoundingClientRect();
      startElement.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          button: 0,
          buttons: 1,
          cancelable: true,
          clientX: box.left + box.width / 2,
          clientY: box.top + box.height / 2,
          isPrimary: true,
          pointerId: 1,
          pointerType: 'mouse',
        }),
      );
      await traversal;
    },
    { abortWith: abort, linkElement: link, pressCount: presses, startElement: await start.elementHandle() },
  );
  // The abort has landed once the page renders its address: the Sessions view, or the period of May 15.
  if (abort === 'link') {
    await expect(page.getByRole('heading', { level: 1, name: 'Sessions' })).toBeVisible();
    await openReportPeriod(page, { keepFocus: true });
  } else {
    await openReportPeriod(page, { keepFocus: true });
    await expect(period.locator('[data-report-range-part="summary"]')).toHaveText('Jan 20 → May 15, 2026 · 116 days');
  }
  expect(reportRangeValue(page)).toBe('2026-01-20..2026-05-15');
  await expect(end).toHaveAttribute('aria-valuetext', 'May 18, 2026');
  const endElement = await end.elementHandle();
  return {
    brush,
    release: (move) =>
      start.evaluate(
        (element: HTMLElement, { endHandle, withMove }) => {
          const shown: (string | null)[] = [];
          Reflect.set(globalThis, '__shownEndDates', shown);
          const endDate = endHandle as HTMLElement;
          new MutationObserver(() => shown.push(endDate.getAttribute('aria-valuetext'))).observe(endDate, {
            attributeFilter: ['aria-valuetext'],
          });
          const box = element.getBoundingClientRect();
          const pointer = (type: string, clientX: number): PointerEvent =>
            new PointerEvent(type, {
              bubbles: true,
              button: 0,
              buttons: type === 'pointerup' ? 0 : 1,
              cancelable: true,
              clientX,
              clientY: box.top + box.height / 2,
              isPrimary: true,
              pointerId: 1,
              pointerType: 'mouse',
            });
          const x = box.left + box.width / 2;
          if (withMove) {
            element.dispatchEvent(pointer('pointermove', x + 40));
            element.dispatchEvent(pointer('pointermove', x));
          }
          element.dispatchEvent(pointer('pointerup', x));
        },
        { endHandle: endElement, withMove: move },
      ),
    shownEndDates: () => page.evaluate(() => Reflect.get(globalThis, '__shownEndDates')),
  };
};

for (const [keyed, abort] of [
  ['period', 'link'],
  ['period', 'traversal'],
  ['Activity', 'traversal'],
] as const) {
  test(`a press held while a ${abort} aborts a ${keyed} commit draws the address on a release with no move`, async ({
    page,
  }) => {
    const { brush, release } = await pressHeldWhileACommitIsAborted(page, keyed, abort);
    await release(false);
    await expect(brush.getByRole('slider', { name: 'End date' })).toHaveAttribute('aria-valuetext', 'May 15, 2026');
    await waitForFocusedReportSettled(page);
    expect(reportRangeValue(page)).toBe('2026-01-20..2026-05-15');
  });

  test(`a press held while a ${abort} aborts a ${keyed} commit sends the range it ends on`, async ({ page }) => {
    const { brush, release, shownEndDates } = await pressHeldWhileACommitIsAborted(page, keyed, abort);
    await release(true);
    await expect.poll(() => reportRangeValue(page)).toBe('2026-01-20..2026-05-18');
    await waitForFocusedReportSettled(page);
    await expect(brush.getByRole('slider', { name: 'End date' })).toHaveAttribute('aria-valuetext', 'May 18, 2026');
    // The range sent at the release is waited for alone: the address range is never drawn meanwhile.
    const shown = await shownEndDates();
    expect(Array.isArray(shown) ? shown.filter((value) => value !== 'May 18, 2026') : ['no record']).toEqual([]);
  });
}

test('commits preset, text, keyboard, and pointer report ranges to the URL', async ({ page }) => {
  await openHydratedReport(page);

  const period = await openReportPeriod(page);
  await period.getByRole('button', { exact: true, name: 'All time' }).click();
  await expect.poll(() => reportRangeValue(page)).not.toBeNull();
  await waitForFocusedReportSettled(page);
  await (await openReportPeriod(page)).getByRole('button', { exact: true, name: '30d' }).click();
  await expect.poll(() => reportRangeValue(page)).toBeNull();
  await waitForFocusedReportSettled(page);
  await (await openReportPeriod(page)).getByRole('button', { exact: true, name: '90d' }).click();
  await expect.poll(() => reportRangeValue(page)).toContain('90d');
  await waitForFocusedReportSettled(page);
  await expect(
    (await openReportPeriod(page)).getByText('Mar 13 → Jun 11, 2026 · 91 days', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('region', { name: 'Estimated API-equivalent value' })).toContainText('last 90 days');

  let custom = await openCustomPeriod(page);
  await expect(custom.from).toHaveValue('2026-03-13');
  await expect(custom.to).toHaveValue('2026-06-11');
  await expect.poll(() => reportRangeValue(page)).toContain('2026-03-13..');
  await waitForFocusedReportSettled(page);
  const urlBeforeInvalidDraft = page.url();
  await custom.from.fill('');
  await custom.from.press('Tab');
  await expect(custom.from).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('alert')).toHaveText('Enter a valid From date (YYYY-MM-DD).');
  // Both fields name the announced error as their description.
  const customError = await page.getByRole('alert').getAttribute('id');
  expect(customError).toBeTruthy();
  await expect(custom.from).toHaveAttribute('aria-describedby', customError ?? '');
  await expect(custom.to).toHaveAttribute('aria-describedby', customError ?? '');
  expect(page.url()).toBe(urlBeforeInvalidDraft);
  await custom.from.press('Escape');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(custom.from).toHaveValue('2026-03-13');

  const urlBeforeReversedDraft = page.url();
  await custom.from.fill('2026-06-12');
  await custom.from.press('Tab');
  await expect(custom.from).toHaveAttribute('aria-invalid', 'true');
  await expect(custom.to).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('alert')).toHaveText('From date must be on or before To date.');
  expect(page.url()).toBe(urlBeforeReversedDraft);
  await custom.from.press('Escape');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(custom.from).toHaveValue('2026-03-13');

  await custom.to.fill('2026-06-05');
  await custom.to.press('Tab');
  await expect.poll(() => reportRangeValue(page)).toContain('..2026-06-05');
  await custom.from.fill('2026-05-25');
  await custom.from.press('Tab');
  await expect.poll(() => reportRangeValue(page)).toContain('2026-05-25..');
  await waitForFocusedReportSettled(page);
  await expect(
    period.getByRole('button', { exact: true, name: 'Choose a custom report period, selected' }),
  ).toBeVisible();
  await expect(period.getByText('May 25 → Jun 05, 2026 · 12 days', { exact: true })).toBeVisible();

  // Keep the interaction checks on a non-empty window: moving the May 25
  // boundary by one day intentionally produces the filtered-zero state, where
  // Activity is no longer rendered.
  await (await openReportPeriod(page)).getByRole('button', { exact: true, name: '30d' }).click();
  await waitForFocusedReportSettled(page);

  const explorer = await openActivityExplorer(page);
  const startHandle = explorer.getByRole('slider', { name: 'Start date' });
  const selectedRange = explorer.getByRole('button', { name: 'Selected report window' });
  const textUrl = page.url();
  const keyboardStart = await startHandle.getAttribute('aria-valuenow');
  await startHandle.press('ArrowRight');
  await expect(startHandle).not.toHaveAttribute('aria-valuenow', keyboardStart ?? '');
  await expect(startHandle).toHaveAttribute('aria-valuetext', 'May 13, 2026');
  await expect.poll(() => page.url()).not.toBe(textUrl);

  const keyboardUrl = page.url();
  const pointerStart = await startHandle.getAttribute('aria-valuetext');
  const selectedRangeBox = await selectedRange.boundingBox();
  expect(selectedRangeBox).not.toBeNull();
  if (selectedRangeBox) {
    const startX = selectedRangeBox.x + selectedRangeBox.width / 2;
    const startY = selectedRangeBox.y + selectedRangeBox.height / 2;
    const hitTarget = await selectedRange.evaluate(
      (_selectedElement, { x, y }) => {
        const element = document.elementFromPoint(x, y);
        return {
          ariaLabel: element?.getAttribute('aria-label') ?? null,
          tagName: element?.tagName ?? null,
        };
      },
      { x: startX, y: startY },
    );
    expect(hitTarget).toEqual({ ariaLabel: 'Selected report window', tagName: 'BUTTON' });
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await expect(selectedRange).toHaveAttribute('data-dragging', 'true');
    await page.mouse.move(startX - 50, startY, { steps: 4 });
    await expect(selectedRange).toHaveAttribute('data-dragging', 'true');
    await page.mouse.up();
  }
  await expect(startHandle).not.toHaveAttribute('aria-valuetext', pointerStart ?? '');
  await expect.poll(() => page.url()).not.toBe(keyboardUrl);

  const committedPointerSummary = await (await openReportPeriod(page))
    .locator('[data-report-range-part="summary"]')
    .innerText();
  await page.reload();
  await waitForFocusedReportSettled(page);
  await expect((await openReportPeriod(page)).locator('[data-report-range-part="summary"]')).toHaveText(
    committedPointerSummary,
  );

  const beforeFirstBlurKey = await navigationEntryKey(page);
  custom = await openCustomPeriod(page);
  await custom.to.fill('2026-06-05');
  await custom.to.press('Tab');
  await expect.poll(() => reportRangeValue(page)).toContain('..2026-06-05');
  await custom.from.fill('2026-05-20');
  await custom.from.press('Tab');
  await expect.poll(() => reportRangeValue(page)).toContain('2026-05-20..');
  const firstBlurredEditKey = await nextNavigationEntryKey(page, beforeFirstBlurKey);
  const firstBlurredEditUrl = page.url();

  await custom.from.fill('2026-05-21');
  await custom.to.fill('2026-06-05');
  await custom.to.press('Tab');
  await expect.poll(() => reportRangeValue(page)).toContain('2026-05-21..');
  const secondBlurredEditKey = await nextNavigationEntryKey(page, firstBlurredEditKey);
  const secondBlurredEditUrl = page.url();
  expect(secondBlurredEditUrl).not.toBe(firstBlurredEditUrl);

  await page.goBack();
  await expect.poll(() => page.url()).toBe(firstBlurredEditUrl);
  await expect.poll(() => navigationEntryKey(page)).not.toBe(secondBlurredEditKey);
  await waitForFocusedReportSettled(page);
  await expect.poll(() => page.url()).toBe(firstBlurredEditUrl);
  await expect(
    (await openReportPeriod(page)).getByText('May 20 → Jun 05, 2026 · 17 days', { exact: true }),
  ).toBeVisible();
});

test('does not capture wheel scrolling over the activity chart', async ({ page }) => {
  await openHydratedReport(page);

  const timeline = activityFor(page).getByRole('button', {
    name: 'Inspect activity timeline. Use arrow keys to inspect days.',
  });
  const initialScrollY = await page.evaluate(() => window.scrollY);
  await timeline.hover({ position: { x: 20, y: 20 } });
  await page.mouse.wheel(0, 300);
  await expect.poll(async () => await page.evaluate(() => window.scrollY)).toBeGreaterThan(initialScrollY);
});

test('keeps the report range canonical across granularity and domain changes', async ({ page }) => {
  await openHydratedReport(page);

  const period = await openReportPeriod(page);
  const activity = activityFor(page);
  await period.getByRole('button', { exact: true, name: '7d' }).click();
  await waitForFocusedReportSettled(page);
  const selectedRange = reportRangeValue(page);

  const chartOptions = await openActivityExplorer(page);
  await chartOptions.getByRole('radio', { exact: true, name: 'Month' }).click();
  expect(reportRangeValue(page)).toBe(selectedRange);

  await activity.getByTitle('Filter by Codex').click();
  await waitForFocusedReportSettled(page);

  const reportStart = chartOptions.getByRole('slider', { name: 'Start date' });
  const reportEnd = chartOptions.getByRole('slider', { name: 'End date' });
  await expect(reportStart).toHaveAttribute('aria-valuemax', '7');
  await expect(reportStart).toHaveAttribute('aria-valuenow', '0');
  await expect(reportEnd).toHaveAttribute('aria-valuenow', '7');
  await expect(activity.getByRole('slider', { name: 'Graph view start' })).toHaveCount(0);
});

test('anchors the brush handles to the selected report window at every viewport', async ({ page }) => {
  await openHydratedReport(page);

  const brush = (await openActivityExplorer(page)).locator('[data-report-range-part="brush"]');
  const measureBrush = (): Promise<BrushGeometry> => brush.evaluate(readBrushGeometry);
  const track = brush.getByRole('button', { name: 'Selected report window' }).locator('..');
  const tickLabels = brush.locator('[data-report-range-part="brush-axis"] [data-brush-tick]');

  for (const viewport of BRUSH_GEOMETRY_VIEWPORTS) {
    await page.setViewportSize(viewport);

    // The handles are positioned from the same percentages as the selection, so
    // their centres must land on its edges however wide the track becomes.
    await expect.poll(async () => (await measureBrush()).offsets).toEqual([0, 0]);

    const geometry = await measureBrush();
    expect(geometry.handles).toHaveLength(2);
    for (const handle of geometry.handles) {
      // An edge name in the class list means a loop binding shadowed the Panda
      // class and the thumb silently lost its absolute positioning.
      expect(handle.classes.filter((token) => HANDLE_EDGE_NAMES.includes(token as 'end' | 'start'))).toEqual([]);
      expect(handle.position).toBe('absolute');
    }

    await expect(tickLabels).toHaveText(['May', 'Jun']);
    await expect(brush.locator('[data-brush-tick-mark]')).toHaveCount(2);
    const trackBox = await track.boundingBox();
    const tickGeometry = await tickLabels.evaluateAll((nodes) =>
      nodes.map((node) => {
        const box = node.getBoundingClientRect();
        return { center: box.left + box.width / 2, index: Number(node.getAttribute('data-brush-tick-index')) };
      }),
    );
    expect(trackBox).not.toBeNull();
    for (const tick of tickGeometry) {
      const expectedCenter = (trackBox?.x ?? 0) + (tick.index / 60) * (trackBox?.width ?? 0);
      expect(Math.abs(tick.center - expectedCenter)).toBeLessThanOrEqual(1);
    }
  }

  await page.setViewportSize(BRUSH_GEOMETRY_VIEWPORTS[0]);
  const startHandle = brush.getByRole('slider', { name: 'Start date' });
  const before = await measureBrush();
  await startHandle.press('ArrowRight');
  await expect.poll(async () => (await measureBrush()).offsets).toEqual([0, 0]);
  // One day later must move the thumb rightwards, not merely somewhere else.
  const afterKeyboard = await measureBrush();
  expect(afterKeyboard.handles[0]?.centerX ?? 0).toBeGreaterThan(before.handles[0]?.centerX ?? 0);
});

test('drags a brush handle with the pointer and keeps it on the selection edge', async ({ page }) => {
  await openHydratedReport(page);

  const brush = (await openActivityExplorer(page)).locator('[data-report-range-part="brush"]');
  const startHandle = brush.getByRole('slider', { name: 'Start date' });
  // `page.mouse` works in viewport coordinates and does not scroll, so the
  // handle has to be in view before its box is turned into a pointer position.
  await startHandle.scrollIntoViewIfNeeded();
  const before = await startHandle.boundingBox();
  const startedAt = await startHandle.getAttribute('aria-valuetext');
  expect(before).not.toBeNull();
  if (!before) {
    return;
  }

  // The handle became a `<button>`; prove pointer capture still drags it.
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width / 2 - 120, before.y + before.height / 2, { steps: 6 });
  await page.mouse.up();

  await expect(startHandle).not.toHaveAttribute('aria-valuetext', startedAt ?? '');
  await expect.poll(async () => (await brush.evaluate(readBrushGeometry)).offsets).toEqual([0, 0]);
  const after = await startHandle.boundingBox();
  expect(after?.x ?? 0).toBeLessThan(before.x);
  // Dragging must not leave the pointer captured on the thumb.
  await expect(brush.locator('[data-dragging="true"]')).toHaveCount(0);
});

test('ends a brush drag when the browser cancels the pointer or takes its capture away', async ({ page }) => {
  await openHydratedReport(page);
  const brush = (await openActivityExplorer(page)).locator('[data-report-range-part="brush"]');
  const startHandle = brush.getByRole('slider', { name: 'Start date' });
  await startHandle.scrollIntoViewIfNeeded();

  // Drag the handle, end the gesture without a pointerup, then keep moving across the handle: a
  // drag that is still live would follow the pointer.
  const dragThenEnd = async (endGesture: () => Promise<void>): Promise<void> => {
    const box = await startHandle.boundingBox();
    if (!box) {
      throw new Error('The start handle has no box to drag');
    }
    const y = box.y + box.height / 2;
    const startedAt = await startHandle.getAttribute('aria-valuetext');
    await page.mouse.move(box.x + box.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 60, y, { steps: 4 });
    await expect(startHandle).not.toHaveAttribute('aria-valuetext', startedAt ?? '');
    const endedAt = await startHandle.getAttribute('aria-valuetext');
    await endGesture();
    const endedBox = await startHandle.boundingBox();
    if (!endedBox) {
      throw new Error('The start handle has no box after the gesture ended');
    }
    await page.mouse.move(endedBox.x + endedBox.width / 2 + 2, y);
    await page.mouse.move(endedBox.x + endedBox.width / 2 + 80, y, { steps: 6 });
    await expect(startHandle).toHaveAttribute('aria-valuetext', endedAt ?? '');
    await page.mouse.up();
  };

  await dragThenEnd(() =>
    startHandle.dispatchEvent('pointercancel', { bubbles: true, isPrimary: true, pointerId: 1, pointerType: 'mouse' }),
  );
  await dragThenEnd(() =>
    startHandle.evaluate((element) => {
      element.releasePointerCapture(1);
    }),
  );

  // The selected window pans the same way, and a cancelled pan or a lost capture leaves no drag behind.
  // The browser delivers `lostpointercapture` before the next pointer event, so the pointer keeps moving.
  const selection = brush.getByRole('button', { name: 'Selected report window' });
  const panThenEnd = async (endGesture: () => Promise<void>): Promise<void> => {
    const selectionBox = await selection.boundingBox();
    if (!selectionBox) {
      throw new Error('The selected report window has no box to pan');
    }
    const x = selectionBox.x + selectionBox.width / 2;
    const y = selectionBox.y + selectionBox.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 30, y, { steps: 3 });
    await expect(selection).toHaveAttribute('data-dragging', 'true');
    await endGesture();
    await page.mouse.move(x - 34, y, { steps: 2 });
    await expect(brush.locator('[data-dragging="true"]')).toHaveCount(0);
    await page.mouse.up();
  };

  await panThenEnd(() =>
    selection.dispatchEvent('pointercancel', { bubbles: true, isPrimary: true, pointerId: 1, pointerType: 'mouse' }),
  );
  await panThenEnd(() =>
    selection.evaluate((element) => {
      element.releasePointerCapture(1);
    }),
  );
});

test('draws only the selected report range and never overflows the plot', async ({ page }) => {
  await openHydratedReport(page);

  const chart = activityFor(page).locator('[data-report-range-part="chart"]');
  const readChart = () =>
    chart.evaluate((element) => {
      const boundaryRow = document.querySelector('[data-timeline-boundary-row]');
      return {
        boundaries: [...(boundaryRow?.querySelectorAll('[data-timeline-boundary]') ?? [])].map((node) =>
          (node.textContent ?? '').trim(),
        ),
        buckets: element.querySelectorAll('[role="img"]').length,
        clientWidth: element.clientWidth,
        // A per-bucket minimum that ignores the container turned 249 days into
        // roughly a thousand pixels of overflow past the panel.
        scrollWidth: element.scrollWidth,
      };
    });

  for (const preset of ['30d', '7d', 'All time'] as const) {
    await (await openReportPeriod(page)).getByRole('button', { exact: true, name: preset }).click();
    await waitForFocusedReportSettled(page);

    const summary = await page.locator('[data-analysis-period] span').first().innerText();
    const days = Number(RANGE_DAYS_PATTERN.exec(summary)?.[1] ?? Number.NaN);
    expect(days, summary).not.toBeNaN();

    const geometry = await readChart();
    // One bucket per calendar day the range covers, inclusive of both ends.
    expect(geometry.buckets, preset).toBe(days);
    expect(geometry.scrollWidth, preset).toBeLessThanOrEqual(geometry.clientWidth);
    // The axis must report the window, not the domain the brush can address.
    const explorer = activityExplorerFor(page);
    const selectedStart = await explorer
      .locator('[role="slider"][aria-label="Start date"]')
      .getAttribute('aria-valuetext');
    const selectedEnd = await explorer.locator('[role="slider"][aria-label="End date"]').getAttribute('aria-valuetext');
    expect(geometry.boundaries[0], preset).toBe(selectedStart);
    expect(geometry.boundaries[1], preset).toBe(selectedEnd);
  }
});

test('holds the brush scale still while dragging a range that starts before the data', async ({ page }) => {
  await openHydratedReport(page);

  // A custom range opening before the first dated session makes the index origin
  // `selectedFrom` instead of the data start, so committing on every pointermove
  // used to move the origin — and the scale — underneath the drag.
  const custom = await openCustomPeriod(page);
  await waitForFocusedReportSettled(page);
  await custom.from.fill('2026-01-01');
  // The field commits on blur. Commit it here and wait for the URL, rather than letting the
  // explorer click below blur it and race the navigation against the scale read.
  await custom.from.press('Tab');
  await expect.poll(() => reportRangeValue(page)).toContain('2026-01-01..');
  await waitForFocusedReportSettled(page);

  const explorer = await openActivityExplorer(page);
  const startHandle = explorer.getByRole('slider', { name: 'Start date' });

  const scaleBefore = await startHandle.getAttribute('aria-valuemax');
  const initialValue = await startHandle.getAttribute('aria-valuetext');
  expect(scaleBefore).not.toBeNull();

  await startHandle.scrollIntoViewIfNeeded();
  const box = await startHandle.boundingBox();
  expect(box).not.toBeNull();
  if (!box) {
    return;
  }
  const originX = box.x + box.width / 2;
  const originY = box.y + box.height / 2;
  await page.mouse.move(originX, originY);
  await page.mouse.down();
  for (const step of [45, 90, 135, 180]) {
    await page.mouse.move(originX + step, originY);
    // The scale must not move while the handle's locally announced day follows the pointer.
    await expect(startHandle).toHaveAttribute('aria-valuemax', scaleBefore ?? '');
  }
  await expect(startHandle).not.toHaveAttribute('aria-valuetext', initialValue ?? '');
  await page.mouse.up();
  await waitForFocusedReportSettled(page);

  expect(reportRangeValue(page)).toMatch(READABLE_CUSTOM_RANGE_PATTERN);
});

test('lands the dragged range once on release while the headline follows the handle', async ({ page }) => {
  await openHydratedReport(page);

  const endHandle = (await openActivityExplorer(page)).getByRole('slider', { name: 'End date' });
  const hero = page.getByRole('region', { name: 'Estimated API-equivalent value' });
  const headline = hero.locator('strong').first();
  const urlBeforeDrag = page.url();

  await endHandle.scrollIntoViewIfNeeded();
  const box = await endHandle.boundingBox();
  expect(box).not.toBeNull();
  if (!box) {
    return;
  }
  const originX = box.x + box.width / 2;
  const originY = box.y + box.height / 2;
  await page.mouse.move(originX, originY);
  await page.mouse.down();
  for (const step of [30, 60, 90, 120]) {
    await page.mouse.move(originX - step, originY);
  }
  // The range is what a commit writes, so an unchanged URL is the drag having committed nothing.
  // Committing per pointermove refetched the report on every day boundary and made `pending`
  // flicker under the pointer, so the whole body dimmed and the counters above blinked.
  expect(page.url()).toBe(urlBeforeDrag);
  // The amount is summed locally from the buckets already drawn, so the headline stays live while
  // its qualifiers — which only the server knows — say they are lagging rather than mismatching.
  await expect(hero.locator('[aria-busy="true"]').first()).toBeVisible();
  // The section that wraps the report output keeps full opacity while the drag previews the range
  // and its qualifiers wait for the server: a preview commits nothing, so nothing may dim the report.
  await expect(page.locator('[data-report-complete-output]')).toHaveCSS('opacity', '1');

  const dragged = await headline.textContent();
  await page.mouse.up();
  // Whatever the gesture ended on must survive the release: the preview retires on commit, not on
  // pointerup, so the headline cannot rebound to the range that was left behind.
  expect(await headline.textContent()).toBe(dragged);
  await waitForFocusedReportSettled(page);

  // Exactly one commit, and it happened on release.
  expect(page.url()).not.toBe(urlBeforeDrag);
  expect(new URL(page.url()).searchParams.get('range')).not.toBeNull();
  await expect(hero.locator('[aria-busy="true"]')).toHaveCount(0);
});

test('reports legend shares and the range total over the selected window', async ({ page }) => {
  await openHydratedReport(page);

  const activity = activityFor(page);
  const legend = activity.locator('[data-report-range-part="total-legend"]');
  const readLegend = () =>
    legend.evaluate((element) => ({
      series: [...element.querySelectorAll('[data-series-key]')].map((node) =>
        (node.textContent ?? '').trim().replace(/\s+/g, ' '),
      ),
      total: element.querySelector('[data-report-range-total]')?.textContent?.trim() ?? null,
    }));

  const initial = await readLegend();
  // In value mode the total restated the hero verbatim, so only the shares remain here. The session
  // count is a different quantity the hero never states, so it keeps its slot — see below.
  expect(initial.total).toBeNull();
  // A series with nothing inside the window is noise, not information.
  expect(initial.series.filter((entry) => entry.endsWith('0.0%'))).toEqual([]);
  expect(initial.series.length).toBeGreaterThan(0);

  await (await openReportPeriod(page)).getByRole('button', { exact: true, name: 'Today' }).click();
  await waitForFocusedReportSettled(page);
  await expect(page.locator('[data-period-comparison-caveat]')).toHaveText(
    'This period is still in progress, so the comparison is provisional.',
  );

  const narrowed = await readLegend();
  expect(narrowed.total).toBeNull();
  expect(narrowed.series.length).toBeLessThanOrEqual(initial.series.length);
  const todayStack = activity.locator('[data-timeline-series-stack]');
  const todayBar = activity.locator('[data-report-range-part="chart"] [role="img"]');
  await expect(todayBar).toHaveCount(1);
  const [todayBarBox, todayStackBox] = await Promise.all([todayBar.boundingBox(), todayStack.boundingBox()]);
  expect(todayBarBox).not.toBeNull();
  expect(todayStackBox).not.toBeNull();
  expect(todayBarBox?.width ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(65);
  const todayBarCenter = (todayBarBox?.x ?? 0) + (todayBarBox?.width ?? 0) / 2;
  const todayStackCenter = (todayStackBox?.x ?? 0) + (todayStackBox?.width ?? 0) / 2;
  expect(Math.abs(todayBarCenter - todayStackCenter)).toBeLessThanOrEqual(1);
  const peakBox = await activity.locator('[data-timeline-peak-value]').boundingBox();
  expect(peakBox).not.toBeNull();
  const intersectsPeak =
    (todayBarBox?.x ?? 0) < (peakBox?.x ?? 0) + (peakBox?.width ?? 0) &&
    (todayBarBox?.x ?? 0) + (todayBarBox?.width ?? 0) > (peakBox?.x ?? 0) &&
    (todayBarBox?.y ?? 0) < (peakBox?.y ?? 0) + (peakBox?.height ?? 0) &&
    (todayBarBox?.y ?? 0) + (todayBarBox?.height ?? 0) > (peakBox?.y ?? 0);
  expect(intersectsPeak).toBe(false);

  await openActivityExplorer(page);
  await activityMetricFor(page).getByRole('button', { exact: true, name: 'Sessions' }).click();
  await waitForFocusedReportSettled(page);
  expect((await readLegend()).total).toMatch(SESSION_COUNT_PATTERN);

  await activityMetricFor(page).getByRole('button', { exact: true, name: 'Share' }).click();
  await waitForFocusedReportSettled(page);
  // Share mode made this a constant 100%.
  expect((await readLegend()).total).toBeNull();
});

test('totals exactly the selected days in the legend at Week granularity', async ({ page }) => {
  // Sunday 24 May to Tuesday 9 June: the first and last week buckets both reach outside the range.
  const from = '2026-05-24';
  const to = '2026-06-09';
  // The browser runs in UTC (playwright.config.ts), so the selected days are UTC days.
  const fromTime = Date.parse(`${from}T00:00:00.000Z`);
  const toTime = Date.parse(`${to}T23:59:59.999Z`);
  const expectedSessions = demoReportPayload.rows.filter((row) => {
    const time = Date.parse(row.activeDate ?? row.date ?? '');
    return time >= fromTime && time <= toTime;
  }).length;
  expect(expectedSessions).toBeGreaterThan(0);

  await openHydratedReport(page, `/?range=${from}..${to}`);
  await waitForFocusedReportSettled(page);
  const chartOptions = await openActivityExplorer(page);
  await chartOptions.getByRole('radio', { exact: true, name: 'Week' }).click();
  await waitForFocusedReportSettled(page);
  await expect(
    activityFor(page).getByText('Harness · Week · Estimated API-equivalent value', { exact: true }),
  ).toBeVisible();
  await activityMetricFor(page).getByRole('button', { exact: true, name: 'Sessions' }).click();
  await waitForFocusedReportSettled(page);

  const legend = activityFor(page).locator('[data-report-range-part="total-legend"]');
  await expect(legend.locator('[data-report-range-total]')).toHaveText(`${expectedSessions} sessions`);
  await expect(legend).not.toHaveAttribute('aria-busy', 'true');
});

test('fills harness series with their branded tokens rather than one hashed hue', async ({ page }) => {
  await openHydratedReport(page);

  const fills = await activityFor(page).evaluate((element) => {
    const swatchFill = (key: string): string | null => {
      const node = element.querySelector(`[data-report-range-part="total-legend"] [data-series-key="${key}"] span`);
      return node ? getComputedStyle(node).backgroundColor : null;
    };
    const keys = [...element.querySelectorAll('[data-report-range-part="total-legend"] [data-series-key]')].map(
      (node) => node.getAttribute('data-series-key') ?? '',
    );
    return Object.fromEntries(keys.map((key) => [key, swatchFill(key)]));
  });

  const values = Object.values(fills).filter((fill): fill is string => typeof fill === 'string');
  expect(values.length).toBeGreaterThan(1);
  // A hash-derived palette produced neighbouring tans that read as one colour;
  // every harness must resolve to its own semantic token instead.
  expect(new Set(values).size).toBe(values.length);
  for (const [key, fill] of Object.entries(fills)) {
    expect(fill, key).not.toBeNull();
    expect(fill, key).not.toBe('rgba(0, 0, 0, 0)');
  }
});

test('assigns each ranked model series a distinct palette token and keeps the grouped tail inline', async ({
  page,
}) => {
  await page.addInitScript(
    ({ enabledKey, modelTailKey }) => {
      Reflect.set(globalThis, enabledKey, true);
      Reflect.set(globalThis, modelTailKey, true);
    },
    { enabledKey: FOCUSED_REPORT_E2E_ENABLED_KEY, modelTailKey: FOCUSED_REPORT_E2E_MODEL_TAIL_KEY },
  );
  await openHydratedReport(page);

  const activity = activityFor(page);
  await page.getByLabel('Group by', { exact: true }).selectOption({ label: 'Model' });
  const entries = activity.locator('[data-report-range-part="total-legend"] [data-series-key]');
  await waitForFocusedReportSettled(page);
  await expect(entries).toHaveCount(12);
  const colors = await entries.evaluateAll((nodes) =>
    nodes.map((node) => {
      const swatch = node.querySelector('span');
      return swatch ? getComputedStyle(swatch).backgroundColor : '';
    }),
  );
  expect(colors.every((color) => color !== '' && color !== 'rgba(0, 0, 0, 0)')).toBe(true);
  expect(new Set(colors).size).toBe(colors.length);
  const aggregate = activity.locator('[data-timeline-legend-entry="aggregate"]');
  const [buttonBox, summaryBox] = await Promise.all([
    aggregate.getByRole('button', { name: 'Other' }).boundingBox(),
    aggregate.locator('details > summary').boundingBox(),
  ]);
  expect(buttonBox).not.toBeNull();
  expect(summaryBox).not.toBeNull();
  expect(Math.abs((summaryBox?.y ?? 0) - (buttonBox?.y ?? 0))).toBeLessThan(buttonBox?.height ?? 0);
  expect(summaryBox?.x ?? 0).toBeGreaterThanOrEqual((buttonBox?.x ?? 0) + (buttonBox?.width ?? 0) - 1);
});

test('announces each brush handle as a slider over the day it selects', async ({ page }) => {
  await openHydratedReport(page);

  const brush = (await openActivityExplorer(page)).locator('[data-report-range-part="brush"]');
  const handles = (await brush.evaluate(readBrushGeometry)).handles;

  expect(handles.map((handle) => handle.label)).toEqual(['Start date', 'End date']);
  for (const handle of handles) {
    expect(handle.role).toBe('slider');
    // A raw bucket index announces nothing useful, so the resolved day must be
    // exposed, and the pointer target must stay reachable on touch.
    expect(handle.valueText).toBe(handle.label === 'Start date' ? 'May 12, 2026' : 'Jun 11, 2026');
    expect(handle.width).toBeGreaterThanOrEqual(HANDLE_MINIMUM_TARGET_PX);
    expect(handle.height).toBeGreaterThanOrEqual(HANDLE_MINIMUM_TARGET_PX);
  }

  await brush.getByRole('slider', { name: 'Start date' }).press('ArrowRight');
  await expect(brush.getByRole('slider', { name: 'Start date' })).toHaveAttribute('aria-valuetext', 'May 13, 2026');
});

// Hovers the fixture's one partially priced day and returns its readout, the readout's marker, and
// the pointer column of an exactly measured day.
const inspectPartiallyMeasuredDay = async (page: Page) => {
  // The fixture's one partially priced day lies outside the default 30-day range.
  await openHydratedReport(page, '/?range=all');
  await waitForFocusedReportSettled(page);
  const activity = activityFor(page);
  const chart = activity.locator('[data-report-range-part="chart"]');
  await expect(chart.getByRole('img', { name: PARTIALLY_MEASURED_BUCKET_PATTERN })).toHaveCount(1);
  const bars = await chart
    .getByRole('img')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('aria-label') ?? ''));
  const partialIndex = bars.findIndex((label) => PARTIALLY_MEASURED_BUCKET_PATTERN.test(label));
  const exactIndex = bars.findIndex((label) => API_VALUE_BUCKET_PATTERN.test(label));
  const hoverLayer = activity.getByRole('button', {
    name: 'Inspect activity timeline. Use arrow keys to inspect days.',
  });
  await hoverLayer.scrollIntoViewIfNeeded();
  const layerBox = await hoverLayer.boundingBox();
  if (!layerBox || exactIndex < 0) {
    throw new Error('The inspection layer must expose geometry, and the fixture an exactly priced day');
  }
  const columnX = (index: number): number => layerBox.x + (layerBox.width * (index + 0.5)) / bars.length;
  const layerY = layerBox.y + layerBox.height / 2;
  // Its value is unknown, so the bar has no height: inspection follows the pointer's column.
  await page.mouse.move(columnX(partialIndex), layerY);
  const readout = activity.locator('[data-timeline-readout]');
  const marker = readout.getByRole('button', { exact: true, name: 'Partially measured' });
  await expect(marker).toBeVisible();
  return {
    chart,
    exactColumn: { x: columnX(exactIndex), y: layerY },
    explanation: page.getByRole('dialog', { name: 'Partially measured' }),
    hoverLayer,
    marker,
    partialColumnX: columnX(partialIndex),
    partialIndex,
    readout,
  };
};

test('keeps a partially measured day inspected while the pointer reaches its provenance marker', async ({ page }) => {
  const { explanation, marker, partialColumnX, readout } = await inspectPartiallyMeasuredDay(page);
  const [readoutBox, markerBox] = await Promise.all([readout.boundingBox(), marker.boundingBox()]);
  if (!(readoutBox && markerBox)) {
    throw new Error('The readout and its marker must expose geometry');
  }
  // Straight down out of the chart, across the axis rows, then along the readout to its marker: the
  // inspected day survives the trip.
  await page.mouse.move(partialColumnX, readoutBox.y + readoutBox.height / 2, { steps: 5 });
  await page.mouse.move(markerBox.x + markerBox.width / 2, markerBox.y + markerBox.height / 2, { steps: 5 });
  await marker.click();
  await expect(explanation).toContainText('come from models with no published price');
  // The explanation states its label once.
  await expect(explanation).not.toContainText('Partially measured: Partially measured');
  // An open explanation holds the inspection after the pointer leaves the chart; an outside click
  // closes it and, with neither pointer nor focus left on the chart, ends the inspection.
  await page.mouse.move(2, 2, { steps: 5 });
  await expect(explanation).toBeVisible();
  await expect(readout).toHaveCount(1);
  await page.mouse.click(2, 2);
  await expect(explanation).toHaveCount(0);
  await expect(readout).toHaveCount(0);
});

test('keeps keyboard focus on the readout marker when the pointer leaves or moves across the chart', async ({
  page,
}) => {
  const { exactColumn, explanation, marker, readout } = await inspectPartiallyMeasuredDay(page);
  await marker.focus();
  await page.mouse.move(2, 2, { steps: 5 });
  await expect(readout).toHaveCount(1);
  await expect(marker).toBeFocused();

  // With its explanation open, hovering an exactly measured day does not unmount the focused marker.
  await page.keyboard.press('Enter');
  await expect(explanation).toBeVisible();
  await page.mouse.move(exactColumn.x, exactColumn.y, { steps: 5 });
  await expect(explanation).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(explanation).toHaveCount(0);
  await expect(marker).toBeFocused();
});

test('ends the inspection when the pointer and focus leave the readout marker popover', async ({ page }) => {
  const { explanation, marker, readout } = await inspectPartiallyMeasuredDay(page);
  await marker.focus();
  await page.keyboard.press('Enter');
  await expect(explanation).toBeVisible();
  const explanationBox = await explanation.boundingBox();
  if (!explanationBox) {
    throw new Error('The explanation must expose geometry');
  }
  // Into the portalled popover, then out of it to the page, then focus elsewhere on the page.
  await page.mouse.move(explanationBox.x + explanationBox.width / 2, explanationBox.y + explanationBox.height / 2, {
    steps: 5,
  });
  await page.mouse.move(2, 2, { steps: 5 });
  await expect(readout).toHaveCount(1);
  await reportViewsFor(page).getByRole('link', { exact: true, name: 'Overview' }).focus();
  await expect(explanation).toHaveCount(0);
  await expect(readout).toHaveCount(0);
});

test('keeps the inspected day while keyboard focus moves between the inspection layer and the readout marker', async ({
  page,
}) => {
  const { chart, hoverLayer, marker, partialIndex, readout } = await inspectPartiallyMeasuredDay(page);
  // From here on the keyboard drives: focus the layer on the inspected day, then take the pointer away.
  await hoverLayer.focus();
  await page.mouse.move(2, 2, { steps: 5 });
  await expect(readout).toHaveCount(1);
  await expect(chart).toHaveAttribute('data-bucket-index', String(partialIndex));

  await page.keyboard.press('Tab');
  await expect(marker).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(hoverLayer).toBeFocused();
  // The release is judged one frame after focus settles; give it that frame before asserting.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(readout).toHaveCount(1);
  await expect(chart).toHaveAttribute('data-bucket-index', String(partialIndex));
  await expect(marker).toBeVisible();
  // The next arrow key continues from the inspected day.
  await page.keyboard.press('ArrowRight');
  await expect(chart).toHaveAttribute('data-bucket-index', String(partialIndex + 1));
});

test('inspects the chart under the pointer while an unrelated explanation holds focus', async ({ page }) => {
  const { hoverLayer, readout } = await inspectPartiallyMeasuredDay(page);
  await page.mouse.move(2, 2, { steps: 5 });
  await expect(readout).toHaveCount(0);
  // A visible popover trigger above the activity region (its explanation opens away from the chart),
  // so the explanation it opens is not the readout's.
  const triggers = page.locator('main [data-scope="popover"][data-part="trigger"]');
  const activityTop = (await activityFor(page).boundingBox())?.y ?? 0;
  const unrelatedIndex = await triggers.evaluateAll(
    (elements, top) =>
      elements.findIndex((element) => {
        const box = element.getBoundingClientRect();
        return box.width > 0 && box.bottom + window.scrollY < top;
      }),
    activityTop + (await page.evaluate(() => window.scrollY)),
  );
  expect(unrelatedIndex).toBeGreaterThanOrEqual(0);
  const trigger = triggers.nth(unrelatedIndex);
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-scope="popover"][data-part="content"][data-state="open"]')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => document.activeElement?.closest('[data-scope="popover"][data-part="content"]') !== null),
    )
    .toBe(true);

  // The pointer still inspects the chart while that unrelated explanation holds focus.
  await hoverLayer.scrollIntoViewIfNeeded();
  const layerBox = await hoverLayer.boundingBox();
  if (!layerBox) {
    throw new Error('The inspection layer must expose geometry');
  }
  await page.mouse.move(layerBox.x + layerBox.width / 2, layerBox.y + layerBox.height / 2, { steps: 5 });
  await expect(readout).toHaveCount(1);
  // The explanation stayed open with focus inside it the whole time.
  await expect(page.locator('[data-scope="popover"][data-part="content"][data-state="open"]')).toBeVisible();
  expect(
    await page.evaluate(() => document.activeElement?.closest('[data-scope="popover"][data-part="content"]') !== null),
  ).toBe(true);
});
