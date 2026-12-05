import { afterAll, expect, test } from 'bun:test';
import type { FocusedTimelineData } from '@ai-usage/report-core/focused-report-query';
import { apiPriceMeasurement } from '@ai-usage/report-core/provenance';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import type { Component } from 'svelte';
import { createServer } from 'vite';
import { type SelectedWindowSummary, selectedWindowSummary } from './timeline-window';

interface SvelteServerModule {
  render: (component: Component, options?: { props?: Record<string, unknown> }) => { body: string };
}

const AGGREGATE_ENTRY_PATTERN = /data-timeline-legend-entry="aggregate"[\s\S]*?<\/li>/;
const LEGEND_FILTER_BUTTON_PATTERN =
  /<button aria-pressed="false"[^>]*data-series-key="model-\d+" title="Filter by Model \d+" type="button">/g;
const AGGREGATE_BUTTON_PATTERN =
  /<button aria-pressed="false"[^>]*data-series-key="__ai_usage_other__" disabled="" title="Other"/;
const BUCKET_LABEL_PATTERN = /<span aria-label="Jun 11, 2026 · API value: \$78\.00"[^>]*role="img"/;
const LABEL_CONFLICT_HINT_PATTERN = /aria-label="Merged labels: Several labels share this key; showing «[^»]+»"/g;
const LOWER_BOUND_LEGEND_PATTERN = /<ul aria-busy="true" aria-label="model timeline legend"/;
const RANGE_TOTAL_PATTERN = /data-report-range-total[^>]*>([^<]*)<\/li>/;
const INSPECTION_BUTTON_PATTERN =
  /<button aria-label="Inspect activity timeline\. Use arrow keys to inspect days\."[^>]*type="button"><\/button>/;
const FLEX_AGGREGATE_ENTRY_PATTERN = /<li class="[^"]*d_flex[^"]*" data-timeline-legend-entry="aggregate">/;

const componentFrom = (loaded: unknown): Component => {
  if (typeof loaded !== 'object' || loaded === null || !('default' in loaded) || typeof loaded.default !== 'function') {
    throw new Error('Activity timeline did not expose a Svelte component.');
  }
  return loaded.default as Component;
};

const rendererFrom = (loaded: unknown): SvelteServerModule => {
  if (typeof loaded !== 'object' || loaded === null || !('render' in loaded) || typeof loaded.render !== 'function') {
    throw new Error('svelte/server did not expose render.');
  }
  return loaded as SvelteServerModule;
};

const repositoryDirectory = new URL('../../../../../../../', import.meta.url).pathname;
const viteServer = await createServer({
  appType: 'custom',
  configFile: false,
  optimizeDeps: { exclude: ['svelte'], noDiscovery: true },
  plugins: [...svelte()],
  resolve: { conditions: ['svelte'], dedupe: ['svelte'] },
  root: repositoryDirectory,
  server: { hmr: false, middlewareMode: true, watch: null, ws: false },
  ssr: { noExternal: true },
});
afterAll(() => viteServer.close());

const [componentModule, serverModule] = await Promise.all([
  viteServer.ssrLoadModule('/apps/web/src/lib/features/report/overview/activity-timeline.svelte'),
  viteServer.ssrLoadModule('svelte/server'),
]);
const component = componentFrom(componentModule);
const { render } = rendererFrom(serverModule);

const measurement = apiPriceMeasurement({ costKnown: true, freshTokens: 7800, knownCost: 78 });
const series = Array.from({ length: 12 }, (_, index) => ({
  key: index === 11 ? '__ai_usage_other__' : `model-${index + 1}`,
  label: index === 11 ? 'Other' : `Model ${index + 1}`,
  ...(index === 11
    ? {
        memberKeys: ['model-12', 'model-13'],
        memberSummaries: [
          { label: 'Model 12', sessions: 1, total: 1 },
          { label: 'Model 13', sessions: 1, total: 1 },
        ],
      }
    : {}),
  priceMeasurement: measurement,
  sessions: 1,
  tokens: 100,
  total: index + 1,
}));
const timeline: FocusedTimelineData = {
  buckets: [
    {
      byKey: Object.fromEntries(
        series.map((item) => [item.key, { cost: item.total, priceMeasurement: measurement, sessions: 1, tokens: 100 }]),
      ),
      date: '2026-06-11',
      priceMeasurement: measurement,
      sessions: 12,
      tokens: 1200,
      total: 78,
      unclassified: null,
    },
  ],
  dimension: 'model',
  first: '2026-06-11',
  grandSessions: 12,
  grandTokens: 1200,
  grandTotal: 78,
  granularity: 'day',
  last: '2026-06-11',
  maxBucketSessions: 12,
  maxBucketTokens: 1200,
  maxBucketTotal: 78,
  priceMeasurement: measurement,
  rangeTotals: null,
  series,
  unclassified: null,
};
const daySelection = { activity: null, buckets: { from: 0, to: 0 }, firstDay: '2026-06-11', lastDay: '2026-06-11' };
const costSummary = selectedWindowSummary(timeline, daySelection, 'cost', 'committed');

test('renders twelve ranked model entries with a neutral inline grouped tail', () => {
  const { body } = render(component, { props: { summary: costSummary, timeline, value: 'cost' } });
  const swatchClassFor = (key: string): string => {
    const match = body.match(new RegExp(`data-series-key="${key}"[\\s\\S]*?<span aria-hidden="true" class="([^"]+)"`));
    return match?.[1] ?? '';
  };
  const modelSwatches = series.slice(0, -1).map((item) => swatchClassFor(item.key));
  const otherSwatch = swatchClassFor('__ai_usage_other__');

  expect(modelSwatches.every((className) => className.includes('bg_chart.c'))).toBeTrue();
  expect(new Set(modelSwatches).size).toBe(11);
  expect(modelSwatches[0]).toContain('bg_chart.c3');
  expect(modelSwatches[1]).toContain('bg_chart.c2');
  expect(otherSwatch).toContain('bg_lineStrong');
  expect(otherSwatch).not.toContain('bg_chart.c');
  expect(body).toMatch(FLEX_AGGREGATE_ENTRY_PATTERN);
  const aggregateEntry = body.match(AGGREGATE_ENTRY_PATTERN)?.[0] ?? '';
  expect(aggregateEntry.indexOf('</button>')).toBeLessThan(aggregateEntry.indexOf('2 grouped'));
});

test('offers each filterable series as a pressed-state legend button and names every bucket and the inspection control', () => {
  // Pointer and keyboard inspection, and the live readout it fills, are driven in time-range.spec.ts.
  const { body } = render(component, { props: { summary: costSummary, timeline, value: 'cost' } });

  expect(body.match(LEGEND_FILTER_BUTTON_PATTERN)).toHaveLength(11);
  // The grouped tail is not one filterable series, so it is shown but cannot be pressed.
  expect(body).toMatch(AGGREGATE_BUTTON_PATTERN);
  expect(body).toMatch(BUCKET_LABEL_PATTERN);
  expect(body).toMatch(INSPECTION_BUTTON_PATTERN);
});

test('marks a lower-bound range total with ≥ and keeps the exact legend while the figure is busy', () => {
  const exactSessions = selectedWindowSummary(timeline, daySelection, 'sessions', 'committed');
  const lowerBound: SelectedWindowSummary = {
    gap: 0,
    lowerBound: true,
    priceMeasurement: measurement,
    total: 1,
    totalsByKey: new Map([['model-1', 1]]),
  };
  const { body } = render(component, {
    props: { legendSummary: exactSessions, summary: lowerBound, timeline, value: 'sessions' },
  });

  expect(body).toMatch(LOWER_BOUND_LEGEND_PATTERN);
  expect(body.match(RANGE_TOTAL_PATTERN)?.[1]).toBe('≥ 1 sessions');
  expect(body.match(LEGEND_FILTER_BUTTON_PATTERN)).toHaveLength(11);

  const settled = render(component, { props: { summary: exactSessions, timeline, value: 'sessions' } }).body;
  expect(settled).not.toContain('aria-busy');
  expect(settled.match(RANGE_TOTAL_PATTERN)?.[1]).toBe('12 sessions');
});

test('names a legend series whose key carried several labels through its provenance marker', () => {
  const conflicted: FocusedTimelineData = {
    ...timeline,
    series: timeline.series.map((item, index) => (index === 0 ? { ...item, labelConflict: true as const } : item)),
  };
  const { body } = render(component, { props: { summary: costSummary, timeline: conflicted, value: 'cost' } });

  expect(body).toContain('Several labels share this key; showing «Model 1»');
  expect(body.match(LABEL_CONFLICT_HINT_PATTERN)).toHaveLength(1);
  expect(render(component, { props: { summary: costSummary, timeline, value: 'cost' } }).body).not.toContain(
    'Several labels share this key',
  );
});
