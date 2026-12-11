import { afterAll, describe, expect, test } from 'bun:test';
import type { AnalyticsGroup } from '@ai-usage/report-core/analytics';
import type { FocusedBreakdownGroup } from '@ai-usage/report-core/focused-report-query';
import { apiPriceMeasurement } from '@ai-usage/report-core/provenance';

/**
 * A Breakdown group measured as its fixture figures say: partial when a session is unpriced (they have tokens), and
 * every usage-unavailable session without token counters unless the fixture says some are covered forks.
 */
const measuredGroup = (figures: AnalyticsGroup & { readonly unmeasuredSessions?: number }): FocusedBreakdownGroup => ({
  ...figures,
  priceMeasurement: apiPriceMeasurement({
    costKnown: figures.unpriced === 0,
    freshTokens: figures.unpricedFreshTokens,
    knownCost: figures.costSum,
  }),
  unmeasuredSessions: figures.unmeasuredSessions ?? figures.usageUnavailable,
});

import { svelte } from '@sveltejs/vite-plugin-svelte';
import type { Component } from 'svelte';
import { createServer } from 'vite';
import { reportEmptyStateFor } from '../report-empty-state';
import { modelAnalysisEmptyMessage, projectBreakdownRow } from './model';

interface SvelteServerModule {
  render: (component: Component, options?: { props?: Record<string, unknown> }) => { body: string };
}

const componentFrom = (loaded: unknown): Component => {
  if (typeof loaded !== 'object' || loaded === null || !('default' in loaded) || typeof loaded.default !== 'function') {
    throw new Error('Model Analysis table module did not expose a Svelte component');
  }
  return loaded.default as Component;
};

const rendererFrom = (loaded: unknown): SvelteServerModule => {
  if (typeof loaded !== 'object' || loaded === null || !('render' in loaded) || typeof loaded.render !== 'function') {
    throw new Error('svelte/server did not expose render');
  }
  return loaded as SvelteServerModule;
};

const group = (key: string, overrides: Partial<FocusedBreakdownGroup> = {}): FocusedBreakdownGroup => ({
  ...measuredGroup({
    ambiguous: 0,
    cache: 50,
    cacheHitPct: 25,
    costPer100Lines: null,
    costPercent: 60,
    costPerSession: null,
    costSum: 12,
    fresh: 100,
    harness: key,
    inp: 150,
    key,
    lineCount: 0,
    linesA: 0,
    linesD: 0,
    medianCost: null,
    priced: 1,
    provider: key,
    sessions: 1,
    tools: 0,
    turns: 0,
    unpriced: 0,
    unpricedFreshTokens: 0,
    usageUnavailable: 0,
    ...overrides,
  }),
  ...(overrides.priceMeasurement === undefined ? {} : { priceMeasurement: overrides.priceMeasurement }),
});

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
const closeViteServer = (): Promise<void> => viteServer.close();
afterAll(closeViteServer);
const [componentModule, dashboardModule, breakdownRowModule, projectSummaryModule, serverModule] = await Promise.all([
  viteServer.ssrLoadModule('/apps/web/src/lib/features/report/breakdown/model-analysis-table.svelte'),
  viteServer.ssrLoadModule('/apps/web/src/lib/features/report/breakdown/dashboard-breakdown.svelte'),
  viteServer.ssrLoadModule('/apps/web/src/lib/features/report/breakdown/breakdown-row.svelte'),
  viteServer.ssrLoadModule('/apps/web/src/lib/features/report/breakdown/project-summary.svelte'),
  viteServer.ssrLoadModule('svelte/server'),
]);
const component = componentFrom(componentModule);
const dashboard = componentFrom(dashboardModule);
const breakdownRow = componentFrom(breakdownRowModule);
const projectSummary = componentFrom(projectSummaryModule);
const { render } = rendererFrom(serverModule);

const columnLabels = [
  'Model',
  'API value',
  'Share',
  'Processed tokens',
  'Rates known',
  'API value / 1M tokens',
] as const;
const TABLE_CAPTION_PATTERN = /<caption[^>]*>Model API-value analysis<\/caption>/;

describe('responsive Models analysis', () => {
  test('renders equivalent semantic desktop and mobile representations with visible provenance', () => {
    const groups = [
      group('measured'),
      group('partial', {
        cache: 50,
        costPercent: 15,
        costSum: 3,
        fresh: 50,
        priced: 1,
        sessions: 2,
        unpriced: 1,
        unpricedFreshTokens: 25,
      }),
      group('zero', { cache: 0, costPercent: 0, costSum: 0, fresh: 0 }),
      group('counterless', { costSum: 4, priced: 3, sessions: 3, usageUnavailable: 1 }),
      // A covered fork beside one unmeasured session: the stored count (2) and the Breakdown count (1) differ.
      group('forked', { costSum: 2, priced: 3, sessions: 3, unmeasuredSessions: 1, usageUnavailable: 2 }),
    ];
    const { body } = render(component, {
      props: {
        generatedAt: '2026-08-09T12:00:00.000Z',
        groups,
        onModelFilter: () => undefined,
        onSortChange: () => undefined,
        sort: 'value',
      },
    });

    expect(body).toContain('data-breakdown-panel="models"');
    expect(body).toContain('data-model-analysis-table');
    expect(body).toContain('data-model-analysis-cards');
    expect(body.match(/scope="col"/g)).toHaveLength(columnLabels.length);
    expect(body.match(/scope="row"/g)).toHaveLength(groups.length);
    for (const label of columnLabels) {
      expect(body).toContain(`>${label}</th>`);
    }
    expect(body).toMatch(TABLE_CAPTION_PATTERN);
    expect(body).toContain('aria-label="Model API-value analysis"');
    expect(body).toContain('Known API-equivalent value divided by processed tokens');
    expect(body).toContain('an observed aggregate comparison, not a published model price');
    expect(body).toContain('cache read + cache write + input + output');
    expect(body).toContain('aria-label="Search this breakdown"');
    expect(body).toContain('aria-label="Sort breakdown"');
    expect(body).toContain('data-price-state="partially measured"');
    expect(body).toContain('Partially measured · 25 unpriced fresh tokens');
    expect(body).toContain('≥ $3.00');
    expect(body).toContain('aria-label="Filter sessions by model partial"');
    expect(body).toContain('<article aria-label="partial"');
    expect(body).toContain('API value / 1M tokens is unavailable because this model has zero processed tokens.');
    // The missing-counter note sits under the API value it bounds, once per representation; the
    // rates-known cell carries no counter talk. The value itself carries no "≥": only unpriced tokens do (ADR 0118).
    const valueQualification = '1 of 3 sessions without token counters · API value is a lower bound';
    const table = body.slice(body.indexOf('data-model-analysis-table'), body.indexOf('data-model-analysis-cards'));
    const qualificationAt = table.indexOf(valueQualification);
    const valueCell = table.slice(table.lastIndexOf('<td', qualificationAt), table.indexOf('</td>', qualificationAt));
    expect(qualificationAt).toBeGreaterThan(-1);
    expect(valueCell).toContain('$4.00');
    expect(valueCell).not.toContain('≥ $4.00');
    const coverageStart = table.indexOf('3 / 3 · 100%');
    const coverageCell = table.slice(coverageStart, table.indexOf('</td>', coverageStart));
    expect(coverageCell).not.toContain('token counters');
    expect(table).toContain('≥ 150');
    const mobileCards = body.slice(body.indexOf('data-model-analysis-cards'));
    expect(mobileCards).toContain('Processed tokens: cache read + cache write + input + output.');
    expect(mobileCards.match(new RegExp(valueQualification, 'g'))).toHaveLength(2);
    expect(body).not.toContain('2 of 3 sessions without token counters');
  });

  test('keeps the Breakdown route contract behind the visible Analysis dimension', () => {
    const { body } = render(dashboard, {
      props: {
        data: {
          generatedAt: '2026-08-09T12:00:00.000Z',
          harnesses: [],
          harnessProviders: [],
          models: [group('measured')],
          projects: [],
        },
        navigation: {
          onSortChange: () => undefined,
          onTabChange: () => undefined,
          sort: 'value',
          tab: 'breakdown',
        },
        onFieldFilter: () => undefined,
        onHarnessFilter: () => undefined,
        projectEditor: {
          disabled: false,
          onSave: () => Promise.resolve(),
          payload: { projectGroupConfigs: [], projectGroups: [] },
          revision: 'revision-1',
        },
      },
    });

    expect(body).toContain('aria-label="Analysis dimension"');
    expect(body).toContain('data-breakdown-panel="models"');
    expect(body).not.toContain('aria-label="Breakdown dimension"');
  });

  test('preserves the exact local-search empty copy and says why an unsearched list is empty', () => {
    const filteredZero = reportEmptyStateFor({ matchingSessionCount: 0, totalSessionCount: 4 });
    const noLocalData = reportEmptyStateFor({ matchingSessionCount: 0, totalSessionCount: 0 });
    expect(modelAnalysisEmptyMessage(' model-without-results ', filteredZero)).toBe(
      'No breakdown rows match this search',
    );
    expect(modelAnalysisEmptyMessage('', filteredZero)).toBe('No sessions match these filters');
    expect(modelAnalysisEmptyMessage('', noLocalData)).toBe('No local usage yet');
    expect(modelAnalysisEmptyMessage('', null)).toBe('No models');
    const period = 'May 20 → Jun 05, 2026 · 17 days';
    expect(
      modelAnalysisEmptyMessage(
        '',
        reportEmptyStateFor({ matchingSessionCount: 0, periodSummary: period, totalSessionCount: 4 }),
      ),
    ).toBe(`No sessions match these filters · ${period}`);
  });
});

describe('model comparison bars', () => {
  test('draws one bar per visible model, hatching lower bounds and leaving unknown measures empty', () => {
    const groups = [
      group('measured'),
      group('counterless', { cache: 80, costSum: 4, fresh: 70, priced: 3, sessions: 3, usageUnavailable: 1 }),
      group('bounded', {
        cache: 10,
        costSum: 2,
        fresh: 20,
        priced: 1,
        sessions: 2,
        unpriced: 1,
        unpricedFreshTokens: 5,
      }),
      group('unpriced', {
        cache: 40,
        costSum: 0,
        fresh: 60,
        priced: 0,
        sessions: 1,
        unpriced: 1,
        unpricedFreshTokens: 60,
      }),
    ];
    const { body } = render(component, {
      props: {
        generatedAt: '2026-08-09T12:00:00.000Z',
        groups,
        onModelFilter: () => undefined,
        onSortChange: () => undefined,
        sort: 'value',
      },
    });
    const comparison = body.slice(
      body.indexOf('<section aria-label="Model comparison'),
      body.indexOf('data-model-analysis-table'),
    );
    expect(comparison).toContain('aria-label="Model comparison by value"');
    expect(comparison.match(/data-model-bar=/g)).toHaveLength(4);
    // Only unpriced tokens hatch a value bar; sessions without token counters do not (ADR 0118).
    expect(comparison.match(/data-lower-bound="true"/g)).toHaveLength(1);
    const bar = (key: string) =>
      comparison.slice(comparison.indexOf(`data-model-bar="${key}"`)).split('</li>')[0] ?? '';
    expect(bar('bounded')).toContain('data-lower-bound="true"');
    expect(bar('counterless')).not.toContain('data-lower-bound="true"');
    expect(comparison).toContain('no measure');
    expect(comparison).toContain('width: 100%');
  });
});

const PARTIAL_MARKER_PATTERN = /<button[^>]*aria-label="Partially measured"/;
const PARTIAL_ROW_MARKER_PATTERN = /<button[^>]*aria-label="Partial API value"/g;
const VALUE_TITLE_PATTERN = /title="(?:Estimated API-equivalent|Partially measured|Known API-value)/;

describe('Analysis API-value provenance', () => {
  // The fixture's unpriced sessions have tokens, so a partly priced project is partially measured.
  const project = (key: string, priced: number) => ({
    cache: 10,
    cost: 4,
    fresh: 20,
    key,
    label: key,
    lineMeasurement: { measuredSessions: 0, totalSessions: 2 },
    linesAdded: 0,
    linesDeleted: 0,
    priceMeasurement: apiPriceMeasurement({ costKnown: priced === 2, freshTokens: 0, knownCost: 4 }),
    priced,
    sessions: 2,
    tools: 0,
    turns: 0,
    unmeasuredSessions: 0,
  });

  test('a harness row marks a partially measured value and leaves an exact one bare', () => {
    const renderRow = (overrides: Partial<FocusedBreakdownGroup>) =>
      render(breakdownRow, {
        props: { onFilter: () => undefined, view: projectBreakdownRow(group('Codex', overrides), 'Codex', 12) },
      }).body;
    const partial = renderRow({ unpriced: 1, unpricedFreshTokens: 40 });
    expect(partial).toMatch(PARTIAL_MARKER_PATTERN);
    expect(partial).not.toMatch(VALUE_TITLE_PATTERN);
    const exact = renderRow({});
    expect(exact).not.toMatch(PARTIAL_MARKER_PATTERN);
    expect(exact).not.toMatch(VALUE_TITLE_PATTERN);
  });

  test('a project marks a partly priced value in both layouts and leaves an exact one bare', () => {
    const renderProjects = (priced: number, measured = project('synthetic-project', priced)) =>
      render(projectSummary, {
        props: {
          emptyMessage: 'No projects',
          groups: [measured],
          onManageProjectGroups: () => undefined,
          onProjectFilter: () => undefined,
        },
      }).body;
    const partial = renderProjects(1);
    expect(partial.match(PARTIAL_ROW_MARKER_PATTERN)).toHaveLength(2);
    expect(partial).not.toMatch(VALUE_TITLE_PATTERN);
    const exact = renderProjects(2);
    expect(exact.match(PARTIAL_ROW_MARKER_PATTERN)).toBeNull();
    expect(exact).not.toMatch(VALUE_TITLE_PATTERN);
    // A session on a model without a price that recorded no tokens leaves the project's value exact.
    const zeroTokenUnpriced = renderProjects(1, {
      ...project('synthetic-project', 1),
      priceMeasurement: apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 4 }),
    });
    expect(zeroTokenUnpriced.match(PARTIAL_ROW_MARKER_PATTERN)).toBeNull();
    expect(zeroTokenUnpriced).toContain('$4.00');
    expect(zeroTokenUnpriced).not.toContain('≥ $4.00');
  });
});
