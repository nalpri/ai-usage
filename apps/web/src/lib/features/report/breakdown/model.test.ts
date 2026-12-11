import { describe, expect, test } from 'bun:test';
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

import type { BreakdownSort } from '../../../foundation/dashboard/dashboard-search';
import { breakdownModelLabel, filterAndSortBreakdownGroups } from '../group-panel-presentation';
import { analyticsExportRows, modelAnalysisRows, modelComparisonBars, projectBreakdownRow } from './model';

/** Filters, sorts and projects breakdown groups the way a breakdown panel lists them. */
const breakdownRows = (
  groups: readonly FocusedBreakdownGroup[],
  query: string,
  sort: BreakdownSort,
  dimension: 'harnesses' | 'models' | 'providers',
) => {
  const labelFor = (entry: FocusedBreakdownGroup): string =>
    dimension === 'models' ? breakdownModelLabel(entry.key) : entry.key;
  const visible = filterAndSortBreakdownGroups(groups, query, sort, labelFor);
  const maxKnownCost = Math.max(0, ...visible.map((entry) => entry.costSum));
  return visible.map((entry) => projectBreakdownRow(entry, labelFor(entry), maxKnownCost));
};

const group = (key: string, overrides: Partial<FocusedBreakdownGroup> = {}): FocusedBreakdownGroup => ({
  ...measuredGroup({
    ambiguous: 0,
    cache: 50,
    cacheHitPct: 25,
    costPer100Lines: null,
    costPercent: 0,
    costPerSession: null,
    costSum: 0,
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

describe('breakdown row projection', () => {
  test('sorts and projects measured, partial, zero, and unavailable bars exactly', () => {
    const rows = breakdownRows(
      [
        group('zero'),
        group('unavailable', { usageUnavailable: 1 }),
        group('partial', { costSum: 5, priced: 0, unpriced: 1, unpricedFreshTokens: 100 }),
        group('measured', { costSum: 10 }),
      ],
      '',
      'value',
      'providers',
    );

    expect(rows.map(({ label }) => label)).toEqual(['measured', 'partial', 'unavailable', 'zero']);
    expect(rows.map(({ priceState, widthPercent }) => ({ priceState, widthPercent }))).toEqual([
      { priceState: 'measured', widthPercent: 100 },
      { priceState: 'partially measured', widthPercent: 50 },
      { priceState: 'unavailable', widthPercent: null },
      { priceState: 'zero', widthPercent: 0 },
    ]);
    expect(rows.map(({ ariaLabel }) => ariaLabel).sort()).toEqual([
      'Measured API-value bar',
      'Partially measured API-value bar',
      'Unavailable API-value bar',
      'Zero API-value bar',
    ]);
  });

  test('marks a total partial from its price measurement, not from its unpriced session count', () => {
    // One of two sessions is on a model without a price but recorded no tokens: the total is exact.
    const exact = apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 4 });
    // Every session is priced by count, yet the measurement says a priced-model session left tokens unpriced.
    const partial = apiPriceMeasurement({ costKnown: false, freshTokens: 0, knownCost: 4 });
    const rows = breakdownRows(
      [
        group('zero-token unpriced', { costSum: 4, priceMeasurement: exact, priced: 1, sessions: 2, unpriced: 1 }),
        group('lower bound', { costSum: 4, priceMeasurement: partial }),
      ],
      '',
      'sessions',
      'harnesses',
    );

    expect(
      rows.map(({ label, priceState, pricingCoverage, valueFacts, valueLabel }) => ({
        label,
        partialFact: valueFacts.length > 0,
        priceState,
        pricingCoverage,
        valueLabel,
      })),
    ).toEqual([
      {
        label: 'zero-token unpriced',
        partialFact: false,
        priceState: 'measured',
        pricingCoverage: '',
        valueLabel: '$4.00',
      },
      {
        label: 'lower bound',
        partialFact: true,
        priceState: 'partially measured',
        pricingCoverage: ' · Partially measured (1/1 fully priced)',
        valueLabel: '≥ $4.00',
      },
    ]);
  });

  test('names the sessions without token counters a row holds, after its session count', () => {
    const rows = breakdownRows(
      [
        // Two Codex forks without counters, one covered by its measured root in the group: one counts.
        group('mixed', { ambiguous: 1, costSum: 4, sessions: 9, unmeasuredSessions: 2, usageUnavailable: 3 }),
        // Only covered forks: the stored count is 1, nothing is unmeasured.
        group('covered', { costSum: 2, sessions: 2, unmeasuredSessions: 0, usageUnavailable: 1 }),
        group('none measured', { priced: 0, sessions: 3, unmeasuredSessions: 3, usageUnavailable: 3 }),
      ],
      '',
      'value',
      'harnesses',
    );
    expect(
      rows.map(({ label, priceState, sessionSummary, valueFacts, valueLabel }) => ({
        facts: valueFacts.map((fact) => fact.label),
        label,
        priceState,
        sessionSummary,
        valueLabel,
      })),
    ).toEqual([
      {
        facts: [],
        label: 'mixed',
        priceState: 'measured',
        sessionSummary: '9 sessions · 1 ambiguous · 2 of 9 sessions without token counters',
        valueLabel: '$4.00',
      },
      { facts: [], label: 'covered', priceState: 'measured', sessionSummary: '2 sessions', valueLabel: '$2.00' },
      {
        facts: ['Usage unavailable'],
        label: 'none measured',
        priceState: 'unavailable',
        sessionSummary: '3 sessions · 3 of 3 sessions without token counters',
        valueLabel: '—',
      },
    ]);
  });

  test('searches normalized display labels and exports visible sorted rows only', () => {
    const groups = [group('zeta', { fresh: 10 }), group('<synthetic>', { fresh: 20 })];
    const visible = breakdownRows(groups, 'unattributed', 'tokens', 'models');

    expect(visible.map(({ label }) => label)).toEqual(['Unattributed model']);
    expect(analyticsExportRows(visible)).toEqual([{ group: groups[1]!, label: 'Unattributed model' }]);
  });
});

describe('Models analysis projection', () => {
  test('derives the measured comparison columns from processed tokens', () => {
    const [row] = modelAnalysisRows([group('<synthetic>', { costPercent: 8.5, costSum: 15 })], '', 'value');

    expect(row).toMatchObject({
      label: 'Unattributed model',
      priceState: 'measured',
      pricingCoverageLabel: '1 / 1 · 100%',
      pricingQualification: null,
      processedTokens: 150,
      processedTokensLabel: '150',
      processedTokensTitle: 'Processed tokens: cache read + cache write + input + output.',
      shareLabel: '8.5%',
      value: { label: '$15.00', status: 'exact' },
      valuePerMillion: { label: '$100,000.00', status: 'exact' },
    });
  });

  test('qualifies partial values and reserves the em dash for zero processed tokens', () => {
    const rows = modelAnalysisRows(
      [
        group('partial-positive', {
          cache: 50,
          costSum: 3,
          fresh: 50,
          priced: 1,
          sessions: 2,
          unpriced: 1,
          unpricedFreshTokens: 25,
        }),
        group('partial-zero', {
          cache: 40,
          costSum: 0,
          fresh: 60,
          priced: 0,
          unpriced: 1,
          unpricedFreshTokens: 60,
        }),
        group('zero-processed', { cache: 0, costSum: 0, fresh: 0 }),
      ],
      '',
      'value',
    );

    expect(
      rows.map(({ label, priceState, pricingCoverageLabel, pricingQualification, value, valuePerMillion }) => ({
        label,
        priceState,
        pricingCoverageLabel,
        pricingQualification,
        value: { label: value.label, status: value.status },
        valuePerMillion: { label: valuePerMillion.label, status: valuePerMillion.status },
      })),
    ).toEqual([
      {
        label: 'partial-positive',
        priceState: 'partially measured',
        pricingCoverageLabel: '1 / 2 · 50%',
        pricingQualification: 'Partially measured · 25 unpriced fresh tokens',
        value: { label: '≥ $3.00', status: 'lower-bound' },
        valuePerMillion: { label: '≥ $30,000.00', status: 'lower-bound' },
      },
      {
        label: 'partial-zero',
        priceState: 'partially measured',
        pricingCoverageLabel: '0 / 1 · 0%',
        pricingQualification: 'Partially measured · 60 unpriced fresh tokens',
        value: { label: '—', status: 'unknown' },
        valuePerMillion: { label: '≥ $0.00', status: 'lower-bound' },
      },
      {
        label: 'zero-processed',
        priceState: 'zero',
        pricingCoverageLabel: '1 / 1 · 100%',
        pricingQualification: null,
        value: { label: '$0.00', status: 'exact' },
        valuePerMillion: { label: '—', status: 'unknown' },
      },
    ]);
  });

  test('keeps unavailable usage unknown and protects empty pricing coverage', () => {
    const rows = modelAnalysisRows(
      [
        group('unavailable', {
          cache: 0,
          fresh: 0,
          priced: 1,
          sessions: 1,
          usageUnavailable: 1,
        }),
        group('empty', { cache: 0, fresh: 0, priced: 0, sessions: 0 }),
      ],
      '',
      'value',
    );
    const unavailable = rows.find(({ label }) => label === 'unavailable');
    const empty = rows.find(({ label }) => label === 'empty');

    expect(unavailable).toMatchObject({
      priceState: 'unavailable',
      pricingCoverageLabel: '—',
      pricingQualification: 'Session found in prompt history; detailed local token counters are missing',
      processedTokens: 0,
      processedTokensLabel: '—',
      value: { label: '—', status: 'unknown' },
      valuePerMillion: { label: '—', status: 'unknown' },
    });
    expect(unavailable?.value.title).toContain('detailed local token counters are missing');
    expect(empty).toMatchObject({
      pricingCoverageLabel: '0 / 0 · —',
      pricingQualification: 'Pricing coverage unavailable · no model sessions',
      processedTokensLabel: '0',
    });
  });

  test('qualifies mixed missing counters without discarding known model totals', () => {
    const [row] = modelAnalysisRows(
      [group('mixed', { cache: 80, costSum: 4, fresh: 120, priced: 3, sessions: 3, usageUnavailable: 1 })],
      '',
      'value',
    );

    expect(row).toMatchObject({
      // Missing counters are named, not marked: the state and value follow the price measurement (ADR 0118).
      priceState: 'measured',
      // Rates are known for every session; only the counters are missing. The column that answers
      // "are the rates known" stays clean, and the note sits under the value it bounds.
      pricingCoverageLabel: '3 / 3 · 100%',
      pricingQualification: null,
      processedTokens: 200,
      processedTokensLabel: '≥ 200',
      processedTokensQualification: null,
      value: { label: '$4.00', status: 'exact' },
      valueQualification: '1 of 3 sessions without token counters · API value is a lower bound',
      valuePerMillion: { label: '—', status: 'unknown' },
    });
    expect(row?.valuePerMillion.title).toContain('detailed local token counters are missing');
  });

  test('names only the unmeasured sessions when a covered fork sits beside them', () => {
    // Two stored usage-unavailable sessions: a Codex fork its measured root covers, and one without counters.
    const [row] = modelAnalysisRows(
      [
        group('mixed', {
          cache: 80,
          costSum: 4,
          fresh: 120,
          priced: 3,
          sessions: 3,
          unmeasuredSessions: 1,
          usageUnavailable: 2,
        }),
      ],
      '',
      'value',
    );
    expect(row?.valueQualification).toBe('1 of 3 sessions without token counters · API value is a lower bound');
    expect(row?.value).toMatchObject({ label: '$4.00', status: 'exact' });
  });

  test('reads the Breakdown count of sessions without token counters, never the stored one', () => {
    const rows = modelAnalysisRows(
      [
        // Its only flagged session is a Codex fork its root covers: nothing is missing.
        group('covered', {
          cache: 80,
          costSum: 4,
          fresh: 120,
          priced: 3,
          sessions: 3,
          unmeasuredSessions: 0,
          usageUnavailable: 1,
        }),
        // Unpriced tokens still make a lower bound beside missing counters.
        group('bounded', {
          cache: 80,
          costSum: 2,
          fresh: 120,
          priced: 1,
          sessions: 3,
          unpriced: 1,
          unpricedFreshTokens: 10,
          usageUnavailable: 1,
        }),
        group('none measured', { cache: 0, costSum: 0, fresh: 0, priced: 2, sessions: 2, usageUnavailable: 2 }),
      ],
      '',
      'sessions',
    );
    const view = rows.map(
      ({ label, priceState, processedTokensLabel, value, valuePerMillion, valueQualification }) => ({
        label,
        priceState,
        processedTokensLabel,
        value: value.label,
        valuePerMillion: valuePerMillion.label,
        valueQualification,
      }),
    );
    expect(view).toEqual([
      {
        label: 'bounded',
        priceState: 'partially measured',
        processedTokensLabel: '≥ 200',
        value: '≥ $2.00',
        valuePerMillion: '—',
        valueQualification: '1 of 3 sessions without token counters · API value is a lower bound',
      },
      {
        label: 'covered',
        priceState: 'measured',
        processedTokensLabel: '200',
        value: '$4.00',
        valuePerMillion: '$20,000.00',
        valueQualification: null,
      },
      {
        label: 'none measured',
        priceState: 'unavailable',
        processedTokensLabel: '—',
        value: '—',
        valuePerMillion: '—',
        valueQualification: '2 of 2 sessions without token counters',
      },
    ]);
    expect(rows[1]?.processedTokensTitle).toBe('Processed tokens: cache read + cache write + input + output.');
  });

  test('preserves historical fresh-token sorting, normalized search, and original CSV groups', () => {
    const groups = [
      group('cache-heavy', { cache: 1000, costSum: 1, fresh: 1 }),
      group('fresh-first', { cache: 0, costSum: 1, fresh: 2 }),
      group('codex', { cache: 0, costSum: 1, fresh: 3 }),
    ];

    expect(modelAnalysisRows(groups, '', 'tokens').map(({ label }) => label)).toEqual([
      'Unspecified Codex model',
      'fresh-first',
      'cache-heavy',
    ]);
    const visible = modelAnalysisRows(groups, '  UNSPECIFIED CODEX  ', 'tokens');
    expect(visible.map(({ label }) => label)).toEqual(['Unspecified Codex model']);
    expect(analyticsExportRows(visible)).toEqual([{ group: groups[2]!, label: 'Unspecified Codex model' }]);
  });
});

describe('model comparison bars', () => {
  const rows = modelAnalysisRows(
    [
      group('big', { cache: 100, costSum: 8, fresh: 100, priced: 2, sessions: 2 }),
      group('bounded', { cache: 50, costSum: 4, fresh: 50, priced: 3, sessions: 3, usageUnavailable: 1 }),
      group('unknown', {
        cache: 40,
        costSum: 0,
        fresh: 60,
        priced: 0,
        sessions: 1,
        unpriced: 1,
        unpricedFreshTokens: 60,
      }),
    ],
    '',
    'value',
  );

  test('scales every model against the largest known value and hatches lower bounds', () => {
    expect(modelComparisonBars(rows, 'value')).toEqual([
      { key: 'big', label: 'big', lowerBound: false, measureLabel: '$8.00', rank: 0, widthPercent: 100 },
      // Missing counters leave the value exact; only unpriced tokens make it a lower bound (ADR 0118).
      { key: 'bounded', label: 'bounded', lowerBound: false, measureLabel: '$4.00', rank: 1, widthPercent: 50 },
      { key: 'unknown', label: 'unknown', lowerBound: false, measureLabel: '—', rank: 2, widthPercent: null },
    ]);
  });

  test('counts sessions for a counterless model and keeps a measured zero at zero width', () => {
    const counterless = modelAnalysisRows(
      [
        group('counterless', { cache: 0, costSum: 0, fresh: 0, priced: 3, sessions: 3, usageUnavailable: 3 }),
        group('idle', { cache: 0, costSum: 0, fresh: 0, priced: 1, sessions: 1 }),
      ],
      '',
      'sessions',
    );
    expect(modelComparisonBars(counterless, 'sessions').map((bar) => [bar.measureLabel, bar.widthPercent])).toEqual([
      ['3 sessions', 100],
      ['1 session', (1 / 3) * 100],
    ]);
    expect(modelComparisonBars(counterless, 'value').map((bar) => bar.widthPercent)).toEqual([null, 0]);
  });

  test('follows the sort measure for tokens and sessions', () => {
    const tokens = modelComparisonBars(rows, 'tokens');
    expect(tokens.map((bar) => [bar.measureLabel, bar.widthPercent, bar.lowerBound])).toEqual([
      ['200', 100, false],
      ['≥ 100', 50, true],
      ['100', 50, false],
    ]);
    const sessions = modelComparisonBars(rows, 'sessions');
    expect(sessions.map((bar) => [bar.measureLabel, bar.widthPercent])).toEqual([
      ['2 sessions', (2 / 3) * 100],
      ['3 sessions', 100],
      ['1 session', (1 / 3) * 100],
    ]);
  });
});
