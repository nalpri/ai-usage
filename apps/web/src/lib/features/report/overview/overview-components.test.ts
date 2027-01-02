import { afterAll, describe, expect, test } from 'bun:test';
import { heatCellToday } from '@ai-usage/design-system/svelte';
import { projectFocusedBreakdown, projectFocusedOverview } from '@ai-usage/report-core/focused-report-query';
import type { ProviderLimitWindow } from '@ai-usage/report-core/provider-status';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import type { Component } from 'svelte';
import { createServer } from 'vite';
import { toDateInputValue } from '../../../foundation/date-range';
import { demoReportPayload } from '../../../foundation/report-data';
import type { ProviderStatusView } from '../provider-status-model';
import { overviewResultScope } from './overview-result-scope';

interface SvelteServerModule {
  render: (component: Component, options?: { props?: Record<string, unknown> }) => { body: string };
}

const TAG_PATTERN = /<[^>]*>/g;
const MONEY_CLAIM_PATTERN = /\b(?:actual spend|bill|billed|billing|invoice|invoiced|saving|savings|ROI)\b/i;
// An in-app disclosure (drawer or day jump) uses `→`; `↗` is reserved for links that leave the app.
const RECORD_DISCLOSURE_PATTERN = /aria-hidden="true" class="[^"]+">→<\/span>/;
const ACTIVITY_METRIC_FIELDSET_PATTERN = /<fieldset aria-label="Activity metric"[\s\S]*?<\/fieldset>/;
const ARIA_PRESSED_PATTERN = /aria-pressed="(?:true|false)"/g;
const HERO_VALUE_PATTERN = /<strong class="[^"]*white-space_nowrap[^"]*"[^>]*style="[^"]*--hero-chars:\s*\d+/;
/** The share `<span>` and value `<strong>` of one "API value by harness" row. */
const HARNESS_GROUP_SHARE_PATTERN = />([\d.]+%|—)<\/span> <strong/u;
// The value text runs up to the next tag: a non-exact value is followed by its provenance marker.
const HARNESS_GROUP_VALUE_PATTERN = /<strong[^>]*>([^<]+)</u;
const PROCESSED_TOKENS_DELTA_PATTERN = /<dt[^>]*>Processed tokens<\/dt>[\s\S]*?<dd[^>]*data-period-delta[\s\S]*?<\/dd>/;
const SIGNED_DELTA_PATTERN = />\s*[+−][\d.]+%\s+vs previous period\s*</;
/**
 * Each marker opens its explanation as a popover, so its name stays short and the explanation is not
 * announced twice; the explanation lines themselves are checked in demo-period-comparison.spec.ts.
 */
const PRIMARY_MARKER_LABEL = 'aria-label="About the API-equivalent value comparison"';
const DELTA_MARKER_LABEL = 'aria-label="About the processed tokens comparison"';
const SINGLE_SESSION_FIRST_PATTERN = / — 1 session · /;
const SESSION_FIRST_PATTERN = / — [\d,]+ sessions? · /;
const PARTIALLY_MEASURED_MARKER_PATTERN = /<button[^>]*aria-label="Partially measured"/;
const HERO_VALUE_TITLE_PATTERN = /<strong[^>]*title=/;
const TIMELINE_BUCKET_LABEL_PATTERN = /<span aria-label="([^"]* · API value: [^"]*)"[^>]*role="img"/;
const TIMELINE_BUCKET_LABELS_PATTERN = new RegExp(TIMELINE_BUCKET_LABEL_PATTERN, 'g');

const componentFrom = (loaded: unknown): Component => {
  if (typeof loaded !== 'object' || loaded === null || !('default' in loaded) || typeof loaded.default !== 'function') {
    throw new Error('Overview fixture did not expose a Svelte component');
  }
  return loaded.default as Component;
};

const rendererFrom = (loaded: unknown): SvelteServerModule => {
  if (typeof loaded !== 'object' || loaded === null || !('render' in loaded) || typeof loaded.render !== 'function') {
    throw new Error('svelte/server did not expose render');
  }
  return loaded as SvelteServerModule;
};

const repositoryDirectory = new URL('../../../../../../../', import.meta.url).pathname;
// The range brushes listen to SvelteKit landings; outside SvelteKit they render without one.
const navigationFixture = new URL('../core/report-ssr-navigation.fixture.ts', import.meta.url).pathname;
const viteServer = await createServer({
  appType: 'custom',
  configFile: false,
  optimizeDeps: { exclude: ['svelte'], noDiscovery: true },
  plugins: [...svelte()],
  resolve: { alias: { '$app/navigation': navigationFixture }, conditions: ['svelte'], dedupe: ['svelte'] },
  root: repositoryDirectory,
  server: { hmr: false, middlewareMode: true, watch: null, ws: false },
  ssr: { noExternal: true },
});
const closeViteServer = (): Promise<void> => viteServer.close();
afterAll(closeViteServer);
const [fixtureModule, harnessPanelModule, recordsModule, serverModule] = await Promise.all([
  viteServer.ssrLoadModule('/apps/web/src/lib/features/report/overview/overview-page.fixture.svelte'),
  viteServer.ssrLoadModule('/apps/web/src/lib/features/report/breakdown/harness-provider-panel.svelte'),
  viteServer.ssrLoadModule('/apps/web/src/lib/features/report/overview/records.svelte'),
  viteServer.ssrLoadModule('svelte/server'),
]);
const fixture = componentFrom(fixtureModule);
const harnessPanel = componentFrom(harnessPanelModule);
const records = componentFrom(recordsModule);
const { render } = rendererFrom(serverModule);

const focusedOverview = (
  range: { readonly from: string; readonly to: string } = {
    from: '2026-05-12T00:00:00.000Z',
    to: '2026-06-11T23:59:59.999Z',
  },
) => {
  const { rows, tableRows: _tableRows, ...support } = demoReportPayload;
  return projectFocusedOverview(rows, support, {
    includeAdvanced: true,
    query: {
      filters: { fields: {}, harness: [], machine: [], origin: [], query: '' },
      range,
      revision: 'p2-fixture-revision',
    },
    timeline: { dimension: 'campaign', granularity: 'day' },
  });
};

describe('decision-first Overview Svelte surfaces', () => {
  test('uses the singular noun for a one-session busiest day', () => {
    const body = render(records, {
      props: {
        records: {
          busiest: { cost: 1.5, date: '2026-08-04T00:00:00.000Z', sessions: 1 },
          longest: null,
          streak: 0,
          streakEnd: null,
          topCost: null,
        },
        topSessions: [],
      },
    }).body;

    expect(body).toContain('· 1 session<');
    expect(body).not.toContain('1 sessions');
  });

  test('explains a non-exact Top session value inside its button instead of nesting a marker', () => {
    const item = (rowId: string, costKnown: boolean) => ({
      costApprox: 2,
      costKnown,
      durationMs: 60_000,
      harness: 'Codex',
      kind: 'session',
      label: `Synthetic session ${rowId}`,
      row: { date: '2026-08-04T00:00:00.000Z', projectLabel: 'synthetic-project', rowId },
      sessionCount: 1,
    });
    const body = render(records, {
      props: {
        records: { busiest: null, longest: null, streak: 0, streakEnd: null, topCost: item('top', false) },
        topSessions: [item('first', false), item('second', true)],
      },
    }).body;
    const buttons = body.split('<button').slice(1);
    expect(buttons).toHaveLength(3);
    for (const button of buttons) {
      const markup = button.slice(0, button.indexOf('</button>'));
      expect(markup).not.toContain('title=');
      expect(markup).not.toContain('data-scope="popover"');
    }
    const explanation = 'This is a known subtotal; one or more model prices are unavailable.';
    expect(buttons[0]).toContain(explanation);
    expect(buttons[1]).toContain(explanation);
    expect(buttons[2]).not.toContain(explanation);
  });

  test('renders exact ISO guidance on both custom period fields', () => {
    const body = render(fixture, {
      props: {
        range: { from: '2026-05-12', mode: 'custom', to: '2026-06-11' },
        result: focusedOverview(),
      },
    }).body;

    expect(body.match(/title="Date as YYYY-MM-DD"/g)).toHaveLength(2);
  });

  test('renders the provisional comparison caveat only for a period still in progress', () => {
    const today = focusedOverview({
      from: '2026-06-11T00:00:00.000Z',
      to: '2026-06-11T23:59:59.999Z',
    });
    const todayBody = render(fixture, { props: { range: { mode: 'today' }, result: today } }).body;
    const completeBody = render(fixture, { props: { result: focusedOverview() } }).body;

    expect(today.view.previousSummary?.totalCost).toBeGreaterThan(0);
    expect(todayBody).toContain('data-period-comparison-caveat');
    expect(todayBody).toContain('This period is still in progress, so the comparison is provisional.');
    expect(completeBody).not.toContain('data-period-comparison-caveat');
  });

  test('shows a processed-token delta beside its on-demand explanation only when a percentage exists', () => {
    const today = focusedOverview({
      from: '2026-06-11T00:00:00.000Z',
      to: '2026-06-11T23:59:59.999Z',
    });
    const todayBody = render(fixture, { props: { range: { mode: 'today' }, result: today } }).body;
    const thirtyDayBody = render(fixture, { props: { result: focusedOverview() } }).body;
    const delta = PROCESSED_TOKENS_DELTA_PATTERN.exec(todayBody)?.[0] ?? '';

    expect(todayBody).toContain('data-period-comparison="change"');
    expect(delta).toMatch(SIGNED_DELTA_PATTERN);
    expect(delta).toContain(DELTA_MARKER_LABEL);
    expect(delta).toContain('aria-haspopup="dialog"');
    expect(todayBody.match(/data-period-delta/g)).toHaveLength(1);
    // Closed explanations are not in the document: only an opened popover holds them.
    expect(todayBody).not.toContain('Previous period, same filters:');
    expect(todayBody).not.toContain('data-explanation-line');

    // The demonstration history starts inside the window that precedes the default 30 days.
    expect(thirtyDayBody).toContain('data-period-comparison="history-shorter-than-window"');
    expect(thirtyDayBody).toContain('No percentage: the previous period is only partly recorded.');
    expect(thirtyDayBody).toContain(PRIMARY_MARKER_LABEL);
    expect(thirtyDayBody).not.toContain(DELTA_MARKER_LABEL);
    expect(thirtyDayBody).not.toContain('data-period-delta');
    expect(thirtyDayBody).not.toContain('than the previous equal-length period.');
  });

  test('judges the result on screen, not the period the URL requests while that period loads', () => {
    // The URL already asks for Today, whose comparison would show a percentage, while the result of
    // the earlier selection is still the one on screen.
    const earlierRange = { from: '2026-05-12T00:00:00.000Z', to: '2026-06-11T23:59:59.999Z' };
    const earlier = focusedOverview(earlierRange);
    const requestedToday = { from: '2026-06-11T00:00:00.000Z', to: '2026-06-11T23:59:59.999Z' };
    const body = render(fixture, {
      props: {
        range: { mode: 'today' },
        result: earlier,
        resultScope: overviewResultScope({
          answered: { filters: { fields: {}, harness: [], machine: [], origin: [], query: '' }, range: earlierRange },
          queryGeneratedAt: earlier.metadata.generatedAt,
          requested: { range: requestedToday, selection: { mode: 'today' } },
          revisionDateDomain: earlier.dateDomain,
        }),
      },
    }).body;

    expect(body).toContain('data-period-comparison="history-shorter-than-window"');
    expect(body).not.toContain('data-period-delta');
    expect(body).not.toContain('data-period-comparison-caveat');
    expect(body).toContain('This estimate covers work in the selected custom period.');
    // The explanation opens on demand, so its previous window is not in the document: the bounds the
    // result on screen is judged against are checked in overview-result-scope.test.ts.
    expect(body).toContain(PRIMARY_MARKER_LABEL);
  });

  test('renders the executive answer before evidence and investigation during SSR', () => {
    const result = focusedOverview();
    const { body } = render(fixture, { props: { result } });

    expect(body).toContain('data-report-overview');
    expect(body).toContain('data-report-revision="p2-fixture-revision"');
    expect(body).toContain('data-executive-kpi');
    expect(body).toMatch(HERO_VALUE_PATTERN);
    expect(body).toContain('data-executive-chart');
    expect(body).toContain('data-executive-metrics');
    expect(body).toContain('Estimated API-equivalent value');
    expect(body).toContain('This estimate covers work in the last 30 days.');
    expect(body).toContain('API value by harness');
    expect(body).toContain('Processed tokens');
    expect(body).toContain('Cache volume');
    expect(body).toContain('Output tokens');
    expect(body).toContain('Pricing coverage');
    expect(body).toContain('Open Analysis');
    expect(body).not.toContain('Value bases');
    expect(body).not.toContain('Reported actual spend');
    expect(body).not.toContain('Actual recorded cost');
    expect(body).not.toContain('Subscription value');
    // API value is a legibility proxy for work volume, never a money claim (docs/product thesis).
    expect(body.replaceAll(TAG_PATTERN, ' ')).not.toMatch(MONEY_CLAIM_PATTERN);
    expect(body).toContain('Token anatomy');
    expect(body).not.toContain('Provider status');
    expect(body).toContain('Rhythm');
    expect(body).toContain('Punchcard');
    expect(body).toContain('Campaign · Day · Estimated API-equivalent value');
    expect(body).toContain('aria-label="Activity metric"');
    const activityMetric = body.match(ACTIVITY_METRIC_FIELDSET_PATTERN)?.[0] ?? '';
    expect(activityMetric.match(ARIA_PRESSED_PATTERN)).toHaveLength(4);
    expect(body).not.toContain('aria-label="Metric"');
    expect(body).toContain('Interval, exact dates');
    expect(body).toContain('data-report-range-part="brush-axis"');
    expect(body).toContain('data-brush-tick');
    expect(body).toContain('data-series-key="');
    expect(body).toContain('background: hsl(');
    expect(body).toContain('data-punchcard-cell-fill');
    expect(body).toContain('Campaign · 3 sessions');
    expect(body).not.toContain('3 campaign sessions');
    expect(body).not.toContain('Loading report');

    const readingOrder = [
      'data-executive-kpi',
      'data-executive-metrics',
      'data-executive-chart',
      'Open Analysis',
      'Investigate',
      'Top sessions',
      'Rhythm',
      'Token anatomy',
      'Advanced analysis',
    ].map((marker) => body.indexOf(marker));
    expect(readingOrder.every((position) => position >= 0)).toBe(true);
    expect(readingOrder).toEqual([...readingOrder].sort((left, right) => left - right));
    expect(body).not.toContain('>Top session</span>');
    expect(body).toContain('data-record-count="3"');
    for (const item of result.view.topSessions) {
      expect(body).toContain(`Open details for ${item.label}.`);
    }
    const firstTopSession = result.view.topSessions[0];
    if (!firstTopSession) {
      throw new Error('Expected the Overview fixture to include a top session');
    }
    expect(body.split(`Open details for ${firstTopSession.label}.`).length - 1).toBe(1);
    expect(body).toContain('Open activity for');
    expect(body).not.toContain('aria-label="Open details for');
    expect(body).toMatch(RECORD_DISCLOSURE_PATTERN);
    expect(body).not.toContain('↗');

    // "Longest session" is a recorded duration whose meaning is harness-specific and,
    // for a campaign, root-session only (plan 052). The card must say which.
    const longest = result.view.records?.longest;
    if (!longest) {
      throw new Error('Expected the Overview fixture to include a longest session');
    }
    const expectedSemantic =
      longest.kind === 'campaign' && longest.sessionCount > 1 ? 'Root task-open time' : 'Task-open time';
    expect(body).toContain('data-longest-session-semantic');
    const normalizedBody = body.replaceAll(/\s+/g, ' ');
    expect(normalizedBody).toContain(`${longest.label} · ${expectedSemantic}`);
    expect(normalizedBody).toContain('Build report UI · Root task-open time');
    expect(body).toContain(
      'title="Campaign time uses the root session only. Sum of recorded Codex task-open spans. This includes time waiting for tools and subagents; it is not model runtime."',
    );
  });

  test('distinguishes no local data from a filtered zero result', () => {
    const emptyResult = focusedOverview();
    const summary = {
      ...emptyResult.summary,
      cacheRead: 0,
      cacheWrite: 0,
      fresh: 0,
      meanCost: 0,
      pricedSessions: 0,
      priceMeasurement: { knownCost: 0, state: 'measured' as const, unpricedFreshTokens: 0 },
      sessionCount: 0,
      tokIn: 0,
      tokOut: 0,
      tools: 0,
      totalCost: 0,
      turns: 0,
    };
    const result = {
      ...emptyResult,
      summary,
      view: {
        ...emptyResult.view,
        executive: { harnesses: [], models: [] },
        topSessions: [],
      },
    };

    const noLocal = render(fixture, { props: { result, totalSessionCount: 0 } }).body;
    const filtered = render(fixture, { props: { result, totalSessionCount: 12 } }).body;

    expect(noLocal).toContain('No local usage yet');
    expect(noLocal).toContain('Open Sources');
    expect(noLocal).not.toContain('Clear filters');
    expect(filtered).toContain('No sessions match these filters');
    expect(filtered).toContain('Clear filters');
    expect(filtered).not.toContain('Open Sources');
  });

  test('retains campaign-shaped series identities and does not relabel human roots as subagents', () => {
    const result = focusedOverview();
    expect(result.timeline?.dimension).toBe('campaign');
    expect(result.timeline?.series.some((series) => series.label === 'Build report UI')).toBe(true);
    expect(result.timeline?.series.some((series) => series.label === 'Human')).toBe(false);
    expect(result.view.topSessions.some((item) => item.kind === 'campaign')).toBe(true);
  });
});

const quotaWindow = (overrides: Partial<ProviderLimitWindow> = {}): ProviderLimitWindow => ({
  blocked: false,
  group: 'weekly',
  id: 'weekly',
  label: 'Weekly',
  limitSeconds: 604_800,
  remainingPercent: 25,
  resetsAt: '2026-06-15T12:00:00.000Z',
  scope: 'provider',
  usedPercent: 75,
  ...overrides,
});

const providerView = (
  key: string,
  window: ProviderLimitWindow,
  overrides: Partial<ProviderStatusView> = {},
): ProviderStatusView => ({
  accountContext: 'Pro plan',
  creditsSummary: null,
  machineContext: null,
  nextResetAt: window.resetsAt,
  provider: {
    generatedAt: '2026-06-11T12:00:00.000Z',
    key,
    label: key === 'codex' ? 'Codex' : 'Claude',
    source: 'live-api',
    state: 'ok',
    windows: [window],
  },
  sourceLabel: 'Live status',
  tone: 'ok',
  windowGroups: [{ key: 'weekly', label: 'Weekly', windows: [window] }],
  worstUsedPercent: window.usedPercent,
  ...overrides,
});

describe('P2 corrected interactive SSR contracts', () => {
  test('renders all heatmap cells as one roving collection with today and price provenance', () => {
    const baseResult = focusedOverview();
    const heatmap = baseResult.view.heatmap;
    const todayDay = heatmap?.weeks.flatMap((week) => week.days).find((day) => day !== null);
    if (!(heatmap && todayDay)) {
      throw new Error('P2 fixture heatmap is missing a current-day candidate');
    }
    const todayKey = toDateInputValue(new Date(todayDay.date));
    const result = {
      ...baseResult,
      view: {
        ...baseResult.view,
        heatmap: {
          ...heatmap,
          todayKey,
          weeks: heatmap.weeks.map((week) => ({
            ...week,
            days: week.days.map((day) => (day?.date === todayDay.date ? { ...day, sessions: 1 } : day)),
          })),
        },
      },
    };
    const { body } = render(fixture, { props: { result } });
    const dayCount = body.match(/data-heatmap-day/g)?.length ?? 0;
    const rovingTargetCount = body.match(/data-heatmap-day[^>]*tabindex="0"/g)?.length ?? 0;
    const todayButton = body.match(new RegExp(`<button[^>]*data-heatmap-day="${todayKey}"[^>]*>`))?.[0] ?? '';

    expect(dayCount).toBeGreaterThan(20);
    expect(rovingTargetCount).toBe(1);
    expect(body.match(/aria-current="date"/g)).toHaveLength(1);
    expect(todayButton).toContain('tabindex="0"');
    expect(todayButton).toContain('aria-current="date"');
    // Today's marker, whose forced-colours outline is the palette's CanvasText (design-system overview).
    expect(todayButton).toContain(heatCellToday);
    expect(todayButton).toContain('1 session');
    expect(todayButton).not.toContain('1 sessions');
    expect(todayButton).toMatch(SINGLE_SESSION_FIRST_PATTERN);
    expect(body).toContain('data-price-state=');
    expect(body).toContain('data-heatmap-readout');
    const readout = body.slice(body.indexOf('data-heatmap-readout'));
    expect(readout.slice(0, readout.indexOf('</div>'))).toMatch(SESSION_FIRST_PATTERN);
  });

  test('preserves a local heatmap calendar day when its timestamp crosses the UTC boundary', () => {
    const baseResult = focusedOverview();
    const seedDay = baseResult.view.heatmap?.weeks.flatMap((week) => week.days).find((day) => day !== null);
    if (!seedDay) {
      throw new Error('P2 fixture heatmap is missing a local-day seed');
    }
    const serializedLocalMidnight = new Date(2026, 4, 25).toISOString();
    const expectedLocalDateKey = toDateInputValue(new Date(serializedLocalMidnight));
    const result = {
      ...baseResult,
      view: {
        ...baseResult.view,
        heatmap: {
          monthLabels: ['May'],
          todayKey: expectedLocalDateKey,
          weeks: [{ days: [{ ...seedDay, date: serializedLocalMidnight }] }],
        },
      },
    };
    const { body } = render(fixture, { props: { result } });

    expect(body).toContain(`data-heatmap-day="${expectedLocalDateKey}"`);
  });

  test('renders determined and indeterminate provider progress with reset copy and full aria semantics', () => {
    const determined = quotaWindow();
    const unknown = quotaWindow({
      id: 'unknown',
      label: 'Unknown window',
      remainingPercent: null,
      resetsAt: null,
      usedPercent: null,
    });
    const { body } = render(fixture, {
      props: {
        providers: [providerView('codex', determined), providerView('claude', unknown)],
        result: focusedOverview(),
      },
    });

    expect(body.match(/<progress/g)).toHaveLength(2);
    expect(body).toContain('value="75"');
    expect(body).toContain('Unknown usage');
    expect(body).not.toContain('Remaining unknown');
    expect(body).toContain('Reset time unknown');
    expect(body).toContain('unknown used percent, unknown remaining percent, reset time unknown');
  });

  test('renders Session Shape, advanced summary, and injected campaign language', () => {
    const baseResult = focusedOverview();
    const seed = baseResult.view.topSessions[0];
    if (!seed) {
      throw new Error('P2 fixture is missing a Session Shape seed');
    }
    const result = {
      ...baseResult,
      view: {
        ...baseResult.view,
        advancedSummary: { hasPunchcard: true, hasSessionShape: true, summary: 'Shape and rhythm ready' },
        sessionShape: {
          harnesses: [seed.harness],
          harnessSummaries: [],
          outliers: [seed],
          points: [{ ...seed, aggregateCount: 1 }],
          totalPoints: 1,
          xDomain: { max: 6, min: 0 },
          xTicks: [{ label: '1m', value: 60_000 }],
          yDomain: { max: 3, min: -3 },
          yTicks: [{ label: '00241', value: 1 }],
        },
      },
    };
    const { body } = render(fixture, {
      props: {
        presentCampaignSeries: (series: { key: string; label: string }) => ({
          ...series,
          label: `Renamed ${series.label}`,
        }),
        presentSessionItem: (item: { kind: string; label: string }) =>
          item.kind === 'campaign' ? { ...item, label: 'Renamed campaign' } : item,
        result,
      },
    });

    expect(body).toContain('Advanced analysis');
    expect(body).toContain('Session shape');
    expect(body).toContain('data-session-shape-point');
    expect(body).toContain('Renamed campaign');
    expect(body).toContain('Renamed Build report UI');
    expect(body.split('Shape and rhythm ready').length - 1).toBe(1);
    expect(body).not.toContain('data-advanced-summary');
    const shapeStart = body.indexOf('data-session-shape');
    const shapeKey = body.indexOf('data-session-shape-harness-key', shapeStart);
    const shapeSummary = body.indexOf('data-session-shape-summary', shapeStart);
    expect(shapeStart).toBeGreaterThanOrEqual(0);
    expect(shapeKey).toBeGreaterThanOrEqual(0);
    expect(shapeSummary).toBeGreaterThanOrEqual(0);
    const shapeMarkup = body.slice(shapeStart, shapeSummary);
    expect(shapeMarkup).toContain('data-session-shape-harness="Codex"');
    expect(shapeMarkup).toContain('fill_harness.codex.fg');
    expect(shapeMarkup).not.toContain('fill_accent');
    expect(shapeMarkup).toContain('data-session-shape-harness-key');
    expect(shapeMarkup).toContain('c_harness.codex.fg');
    expect(shapeKey).toBeLessThan(shapeSummary);
    expect(body).toContain('Standout sessions</h5>');
  });

  test('renders pressed legend filters and explicit stale/current machine presentation seam', () => {
    const result = focusedOverview();
    if (!result.timeline?.series[0]) {
      throw new Error('P2 fixture timeline is missing a series');
    }
    const key = result.timeline.series[0].key;
    const machineResult = {
      ...result,
      timeline: { ...result.timeline, dimension: 'machine' as const },
    };
    const { body } = render(fixture, {
      props: {
        activeSeriesKeys: [key],
        machineFreshnessStatus: 'Freshness unavailable',
        presentMachineSeries: (machineKey: string, label: string) => ({
          freshness: machineKey === key ? 'stale' : 'fresh',
          label: `${label} · ${machineKey === key ? 'Stale' : 'Current'}`,
        }),
        result: machineResult,
      },
    });

    expect(body).toContain('aria-pressed="true"');
    expect(body).toContain('data-machine-freshness="stale"');
    expect(body).toContain('· Stale');
    expect(body).toContain('Freshness unavailable');
  });
});

describe('U02 — one API-value total per harness across Overview and Analysis', () => {
  // The audit symptom: a harness whose sessions are partly priced showed a larger total on
  // Overview than in Harnesses & providers, because the breakdown counted only fully priced
  // sessions. Both surfaces must render the same known subtotal and the same share.
  const partiallyPricedFixture = (includePartial = true) => {
    const { rows: _rows, tableRows: _tableRows, ...support } = demoReportPayload;
    const base = {
      activeDate: '2026-06-05T10:00:00.000Z',
      calls: 1,
      costQuota: 0,
      date: '2026-06-05T09:00:00.000Z',
      durationMs: 60_000,
      endDate: '2026-06-05T10:00:00.000Z',
      harness: 'Codex',
      lineDelta: 0,
      linesAdded: 0,
      linesDeleted: 0,
      origin: 'human' as const,
      project: 'ai-usage',
      provider: 'Codex API',
      subagent: false,
      tokCw: 0,
      tools: 1,
      turns: 1,
    };
    const allRows = [
      {
        ...base,
        costActual: 3,
        costApprox: 3,
        costKnown: true,
        freshTokens: 100,
        model: 'gpt-5.3-codex',
        name: 'Fully priced session',
        sessionLabel: 'Fully priced session',
        source: {
          harnessKey: 'codex',
          machineId: 'fixture-machine',
          machineLabel: 'Fixture Machine',
          rootSourceSessionId: 'priced',
          sourceSessionId: 'priced',
        },
        tokCr: 0,
        tokIn: 100,
        tokOut: 0,
        tokenTotal: 100,
      },
      {
        ...base,
        // Partly priced: one segment has a known $2 subtotal, the other has no pricing at all.
        // Before the fix the breakdown dropped this $2 while the Overview kept it.
        costActual: null,
        costApprox: 2,
        costKnown: false,
        freshTokens: 200,
        model: 'gpt-5.3-codex',
        modelSegments: [
          { costApprox: 2, costKnown: true, model: 'gpt-5.3-codex', tokCr: 0, tokCw: 0, tokIn: 100, tokOut: 0 },
          { costApprox: 0, costKnown: false, model: 'mystery-model', tokCr: 0, tokCw: 0, tokIn: 100, tokOut: 0 },
        ],
        models: ['gpt-5.3-codex', 'mystery-model'],
        name: 'Partly priced session',
        sessionLabel: 'Partly priced session',
        source: {
          harnessKey: 'codex',
          machineId: 'fixture-machine',
          machineLabel: 'Fixture Machine',
          rootSourceSessionId: 'partial',
          sourceSessionId: 'partial',
        },
        tokCr: 0,
        tokIn: 200,
        tokOut: 0,
        tokenTotal: 200,
      },
      {
        // A second, fully priced harness so the two surfaces divide by different denominators
        // when they disagree — the 24% vs 23% half of U02.
        ...base,
        costActual: 5,
        costApprox: 5,
        costKnown: true,
        freshTokens: 100,
        harness: 'Claude',
        model: 'claude-opus-4-6',
        name: 'Claude session',
        provider: 'Anthropic',
        sessionLabel: 'Claude session',
        source: {
          harnessKey: 'claude',
          machineId: 'fixture-machine',
          machineLabel: 'Fixture Machine',
          rootSourceSessionId: 'claude-session',
          sourceSessionId: 'claude-session',
        },
        tokCr: 0,
        tokIn: 100,
        tokOut: 0,
        tokenTotal: 100,
      },
    ];
    const rows = includePartial ? allRows : allRows.filter((row) => row.costKnown);
    const query = {
      filters: { fields: {}, harness: [], machine: [], origin: [], query: '' },
      range: { from: null, to: null },
      revision: 'u02-fixture-revision',
    };
    return {
      breakdown: projectFocusedBreakdown(rows, support, { query }),
      overview: projectFocusedOverview(rows, support, {
        includeAdvanced: false,
        query,
        timeline: { dimension: 'harness', granularity: 'day' },
      }),
    };
  };

  /** The value and share the Overview's "API value by harness" list renders for one harness. */
  const overviewHarnessTotal = (body: string, harness: string): { share: string; value: string } => {
    const section = body.slice(body.indexOf('API value by harness'));
    const item = section
      .split('<li')
      .find((fragment) => fragment.includes(`>${harness}<`) && fragment.includes('<strong'));
    if (item === undefined) {
      throw new Error(`Expected the Overview to render an "API value by harness" row for ${harness}`);
    }
    const share = HARNESS_GROUP_SHARE_PATTERN.exec(item);
    const value = HARNESS_GROUP_VALUE_PATTERN.exec(item);
    if (!(share?.[1] && value?.[1])) {
      throw new Error(`Expected the Overview ${harness} row to render a value and a share`);
    }
    return { share: share[1], value: value[1] };
  };

  test('renders the same Codex total and share on Overview and in Harnesses & providers', () => {
    const { breakdown, overview } = partiallyPricedFixture();

    const overviewBody = render(fixture, { props: { result: overview } }).body;
    const breakdownBody = render(harnessPanel, {
      props: {
        generatedAt: overview.metadata.generatedAt,
        groups: breakdown.groups.harnesses,
        harnessProviderGroups: breakdown.groups.harnessProviders,
        onHarnessFilter: () => undefined,
        onProviderFilter: () => undefined,
        onSortChange: () => undefined,
        sort: 'value',
      },
    }).body;

    const overviewHarness = overviewHarnessTotal(overviewBody, 'Codex');
    const harnessSection = breakdownBody.slice(breakdownBody.indexOf('data-harness-total="Codex"'));
    if (!harnessSection.startsWith('data-harness-total="Codex"')) {
      throw new Error('Expected the harness breakdown to render a Codex section');
    }

    const codexRow = harnessSection.slice(0, harnessSection.indexOf('</section>'));

    // Codex is $3 fully priced + the $2 known subtotal of the partly priced session, so both
    // surfaces read >= $5.00. Before the fix the breakdown dropped the $2 and rendered >= $3.00.
    expect(overviewHarness.value).toBe('≥ $5.00');
    expect(codexRow).toContain('≥ $5.00');
    expect(codexRow).not.toContain('$3.00');

    // Both shares divide by the same known subtotal ($5 Codex + $5 Claude), so Codex is half of
    // it on both surfaces. Before the fix the breakdown divided $3 by a fully-priced-only $8.
    expect(overviewHarness.share).toBe('50%');
    expect(codexRow).toContain('50%');
    expect(codexRow).not.toContain('38%');
  });

  /** The markup of one "API value by harness" row. */
  const harnessRow = (body: string, harness: string): string =>
    body
      .slice(body.indexOf('API value by harness'))
      .split('<li')
      .find((fragment) => fragment.includes(`>${harness}<`) && fragment.includes('<strong')) ?? '';
  const heroMarkup = (body: string): string => {
    const start = body.indexOf('data-executive-kpi');
    return body.slice(start, body.indexOf('</section>', start));
  };

  test('puts a reachable provenance marker beside a non-exact API value and none beside an exact one', () => {
    const partial = render(fixture, { props: { result: partiallyPricedFixture().overview } }).body;
    expect(heroMarkup(partial)).toMatch(PARTIALLY_MEASURED_MARKER_PATTERN);
    expect(heroMarkup(partial)).not.toMatch(HERO_VALUE_TITLE_PATTERN);
    expect(harnessRow(partial, 'Codex')).toMatch(PARTIALLY_MEASURED_MARKER_PATTERN);
    expect(harnessRow(partial, 'Codex')).not.toContain('title=');
    expect(harnessRow(partial, 'Claude')).not.toMatch(PARTIALLY_MEASURED_MARKER_PATTERN);
    expect(harnessRow(partial, 'Claude')).not.toContain('title=');

    const exact = render(fixture, { props: { result: partiallyPricedFixture(false).overview } }).body;
    expect(heroMarkup(exact)).not.toMatch(PARTIALLY_MEASURED_MARKER_PATTERN);
    expect(heroMarkup(exact)).not.toMatch(HERO_VALUE_TITLE_PATTERN);
  });
});

describe('sessions without token counters beside the Overview totals (ADR 0118)', () => {
  const MENTION = 'sessions without token counters';
  const textOf = (markup: string): string => markup.replaceAll(TAG_PATTERN, ' ').replaceAll(/\s+/gu, ' ').trim();
  const headlineSection = (body: string): string => {
    const start = body.indexOf('data-executive-kpi');
    return body.slice(start, body.indexOf('</section>', start));
  };

  const { rows: demoRows, tableRows: _tableRows, ...support } = demoReportPayload;
  const first = demoRows[0]!;
  const withoutTokens = {
    costActual: null,
    costApprox: 0,
    freshTokens: 0,
    tokCr: 0,
    tokCw: 0,
    tokenTotal: 0,
    tokIn: 0,
    tokOut: 0,
  };
  const overviewOf = (
    rows: typeof demoRows,
    timeline: Parameters<typeof projectFocusedOverview>[2]['timeline'] = { dimension: 'harness', granularity: 'day' },
  ) =>
    projectFocusedOverview(rows, support, {
      includeAdvanced: true,
      includeCounterCoverage: true,
      query: {
        filters: { fields: {}, harness: [], machine: [], origin: [], query: '' },
        range: { from: null, to: null },
        revision: 'missing-counters',
      },
      timeline,
    });

  test('distinguishes an unmeasured day and hour from a measured free session on the same surfaces', () => {
    const renderAmount = (usageUnavailable: boolean, priced: Partial<typeof first> = {}) => {
      const result = overviewOf([
        { ...first, ...withoutTokens, costKnown: !usageUnavailable, usageUnavailable, ...priced },
      ]);
      const body = render(fixture, { props: { result } }).body;
      const windowStart = body.indexOf('Harness · Day · Estimated API-equivalent value');
      return {
        busiest: textOf(
          body.slice(body.indexOf('Busiest day'), body.indexOf('</button>', body.indexOf('Busiest day'))),
        ),
        coverage: textOf(
          body.slice(body.indexOf('Pricing coverage'), body.indexOf('</dl>', body.indexOf('Pricing coverage'))),
        ),
        heatmap: body.split('data-heatmap-day=')[1]?.split('</button>')[0],
        punchcard: textOf(body.split('aria-label="Punchcard"')[1]?.split('</table>')[0] ?? ''),
        timeline: TIMELINE_BUCKET_LABEL_PATTERN.exec(body)?.[1],
        window: textOf(body.slice(windowStart, body.indexOf('</div>', windowStart))),
      };
    };
    const missing = renderAmount(true);
    for (const surface of Object.values(missing)) {
      expect(surface).toContain('1 of 1 sessions without token counters');
      expect(surface).toContain('—');
      expect(surface).not.toContain('$0.00');
    }
    const free = renderAmount(false);
    for (const surface of [free.busiest, free.heatmap, free.punchcard]) {
      expect(surface).toContain('$0.00');
      expect(surface).not.toContain(MENTION);
    }
    expect(free.coverage).toContain('1 / 1');

    // A measured session on a model without a price: the day and the hour say so, as the calendar does.
    const segment = {
      costApprox: 0,
      costKnown: false,
      model: 'unpriced-model',
      tokCr: 0,
      tokCw: 0,
      tokIn: 5,
      tokOut: 0,
    };
    const tokens = { freshTokens: 5, tokIn: 5, tokenTotal: 5 };
    // A published report keeps a session without tokens only when its counters are missing: a free one has some.
    const freeModel = renderAmount(false, { ...tokens, modelSegments: [{ ...segment, costKnown: true }] });
    expect(freeModel.timeline).toContain('API value: $0.00');
    expect(freeModel.window).toContain('$0.00 API value');
    expect([freeModel.timeline, freeModel.window].join(' ')).not.toContain(MENTION);
    const unpriced = renderAmount(false, { ...tokens, costKnown: false, modelSegments: [segment] });
    for (const surface of [
      unpriced.busiest,
      unpriced.heatmap,
      unpriced.punchcard,
      unpriced.timeline,
      unpriced.window,
    ]) {
      expect(surface).toContain('—');
      expect(surface).not.toContain('$0.00');
      expect(surface).not.toContain(MENTION);
    }
    const partly = renderAmount(false, {
      ...tokens,
      costApprox: 2.5,
      costKnown: false,
      freshTokens: 10,
      modelSegments: [{ ...segment, costApprox: 2.5, costKnown: true, model: 'gpt-5.4' }, segment],
      tokenTotal: 10,
      tokIn: 10,
    });
    for (const surface of [partly.busiest, partly.heatmap, partly.punchcard, partly.timeline, partly.window]) {
      expect(surface).toContain('≥ $2.50');
    }
  });

  const missingOn = (day: string, overrides: Partial<typeof first> = {}) => ({
    ...first,
    ...withoutTokens,
    activeDate: `${day}T12:00:00.000Z`,
    costKnown: false,
    date: `${day}T12:00:00.000Z`,
    endDate: `${day}T12:00:00.000Z`,
    source: { ...first.source!, rootSourceSessionId: `missing-${day}`, sourceSessionId: `missing-${day}` },
    usageUnavailable: true,
    ...overrides,
  });
  const barLabels = (result: ReturnType<typeof overviewOf>): string[] =>
    [
      ...render(fixture, { props: { range: { mode: 'all' }, result } }).body.matchAll(TIMELINE_BUCKET_LABELS_PATTERN),
    ].map(([, label]) => label ?? '');

  test('reads an unmeasured month as missing even before the first day of the calendar', () => {
    const result = overviewOf([first, missingOn('2023-02-14')], { dimension: 'harness', granularity: 'month' });
    const labels = barLabels(result);
    expect(labels[0]).toBe('Feb 01, 2023 · API value: — · 1 of 1 sessions without token counters');
    // A month without any session is a true zero, and the measured one keeps its value.
    expect(labels[1]).toBe('Mar 01, 2023 · API value: $0.00');
    expect(labels.at(-1)).toBe('Jun 01, 2026 · API value: $3.20');
  });

  test('reads the classified part of a day as missing when only the unclassified part was measured', () => {
    const { origin: _origin, ...unclassified } = first;
    const missing = missingOn('2026-06-11', { origin: 'human' });
    const origin = { dimension: 'origin', granularity: 'day' } as const;
    expect(barLabels(overviewOf([unclassified, missing], origin))).toEqual([
      'Jun 11, 2026 · API value: — · 1 of 1 sessions without token counters',
    ]);
    const { origin: _missingOrigin, ...missingUnclassified } = missing;
    expect(barLabels(overviewOf([first, missingUnclassified], origin))).toEqual(['Jun 11, 2026 · API value: $3.20']);
  });

  test('names them in the headline section, and nowhere without them', () => {
    const result = focusedOverview();
    const counted = { ...result, summary: { ...result.summary, unmeasuredSessions: 2 } };
    const sessions = result.summary.sessionCount.toLocaleString('en');
    const body = render(fixture, { props: { result: counted } }).body;
    expect(textOf(headlineSection(body))).toContain(`2 of ${sessions} ${MENTION}`);
    expect(render(fixture, { props: { result } }).body).not.toContain(MENTION);
  });

  test('reads a headline without any measured session as an em dash beside the mention', () => {
    const result = focusedOverview();
    const sessionCount = result.summary.sessionCount;
    const unmeasured = {
      ...result,
      summary: {
        ...result.summary,
        priceMeasurement: { knownCost: 0, state: 'zero' as const, unpricedFreshTokens: 0 },
        totalCost: 0,
        unmeasuredSessions: sessionCount,
      },
    };
    const headline = textOf(headlineSection(render(fixture, { props: { result: unmeasured } }).body));
    expect(headline).toContain('Estimated API-equivalent value — ');
    expect(headline).not.toContain('$0.00');
    expect(headline).not.toContain('Standard API-price estimate');
    expect(headline).toContain(
      `${sessionCount.toLocaleString('en')} of ${sessionCount.toLocaleString('en')} ${MENTION}`,
    );
  });

  test('names them under a harness row, "—" where none is measured, and never under Top models', () => {
    const result = focusedOverview();
    const executiveGroup = (key: string, sessions: number, unmeasuredSessions: number, knownCost: number) => ({
      key,
      label: key,
      priceMeasurement: {
        knownCost,
        state: knownCost > 0 ? ('measured' as const) : ('zero' as const),
        unpricedFreshTokens: 0,
      },
      processedTokens: 100,
      sessions,
      total: knownCost,
      unmeasuredSessions,
    });
    const counted = {
      ...result,
      view: {
        ...result.view,
        executive: {
          harnesses: [
            executiveGroup('Codex', 9, 2, 4),
            executiveGroup('Claude Code', 3, 3, 0),
            executiveGroup('Cursor', 2, 0, 1),
          ],
          models: [executiveGroup('gpt-5.4', 9, 2, 4), executiveGroup('usage unavailable', 3, 3, 0)],
        },
      },
    };
    const body = render(fixture, { props: { result: counted } }).body;
    const harnessRow = (harness: string): string =>
      body
        .slice(body.indexOf('API value by harness'), body.indexOf('Top models'))
        .split('<li')
        .find((fragment) => fragment.includes(`>${harness}<`)) ?? '';
    expect(textOf(harnessRow('Codex'))).toContain(`Codex 2 of 9 ${MENTION}`);
    expect(textOf(harnessRow('Codex'))).toContain('$4.00');
    expect(textOf(harnessRow('Claude Code'))).toContain(`3 of 3 ${MENTION}`);
    expect(textOf(harnessRow('Claude Code'))).toContain('—');
    expect(harnessRow('Claude Code')).not.toContain('$0.00');
    expect(harnessRow('Cursor')).not.toContain(MENTION);
    const topModels = body.slice(body.indexOf('Top models'));
    expect(topModels).not.toContain(MENTION);
    expect(topModels).toContain('$0.00');
  });

  test('names them inside the Top sessions campaign button and the Top session card', () => {
    const item = (unmeasuredSessions: number) => ({
      costApprox: 2,
      costKnown: true,
      durationMs: 60_000,
      harness: 'Codex',
      kind: 'campaign',
      label: 'Synthetic campaign',
      row: { date: '2026-08-04T00:00:00.000Z', projectLabel: 'synthetic-project', rowId: 'campaign-root' },
      sessionCount: 4,
      unmeasuredSessions,
    });
    const recordsWith = (unmeasuredSessions: number) =>
      render(records, {
        props: {
          records: {
            busiest: null,
            longest: null,
            streak: 0,
            streakEnd: null,
            topCost: { ...item(unmeasuredSessions), row: { ...item(0).row, rowId: 'other-root' } },
          },
          topSessions: [item(unmeasuredSessions)],
        },
      }).body;
    const buttons = recordsWith(1)
      .split('<button')
      .slice(1)
      .map((button) => textOf(`<button${button.slice(0, button.indexOf('</button>'))}`));
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toContain('Top session');
    expect(buttons[0]).toContain(`1 of 4 ${MENTION}`);
    expect(buttons[1]).toContain(`Campaign · 4 sessions · 1 of 4 ${MENTION}`);
    expect(recordsWith(0)).not.toContain(MENTION);
  });
});
