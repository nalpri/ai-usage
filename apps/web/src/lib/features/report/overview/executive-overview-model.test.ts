import { describe, expect, test } from 'bun:test';
import type {
  FocusedExecutiveGroup,
  FocusedExecutiveOverview,
  FocusedReportSummary,
} from '@ai-usage/report-core/focused-report-query';
import { apiPriceMeasurement } from '@ai-usage/report-core/provenance';
import {
  buildExecutiveOverviewModel,
  EXECUTIVE_INSIGHT_MINIMUM_CHANGE_PERCENT,
  EXECUTIVE_INSIGHT_MINIMUM_CONCENTRATION_PERCENT,
  type ExecutiveComparisonPeriod,
  type ExecutiveOverviewModelInput,
} from './executive-overview-model';

const FORBIDDEN_INSIGHT_CLAIMS = /caused|driven by|spend|saving|ROI/i;
const MEASURED_PREVIOUS_LINE = /^Previous period, same filters: .+ · \$50\.00 API-equivalent value$/u;
const PREVIOUS_LINE_WITH_MENTION =
  /^Previous period, same filters: .+ · \$12\.34 API-equivalent value · 1 of 9 sessions without token counters$/u;

const summary = (overrides: Partial<FocusedReportSummary> = {}): FocusedReportSummary => {
  const totalCost = overrides.totalCost ?? 100;
  return {
    actualCost: 0,
    cacheRead: 60,
    cacheWrite: 20,
    costQuota: 0,
    fresh: 30,
    meanCost: totalCost / 3,
    pricedSessions: 3,
    priceMeasurement:
      overrides.priceMeasurement ?? apiPriceMeasurement({ costKnown: true, freshTokens: 30, knownCost: totalCost }),
    rtkInput: 0,
    rtkOutput: 0,
    rtkSaved: 0,
    rtkSessions: 0,
    sessionCount: 3,
    tokIn: 20,
    tokOut: 10,
    tools: 7,
    totalCost,
    turns: 8,
    unknownActual: 0,
    unmeasuredSessions: 0,
    ...overrides,
  };
};

const executiveGroup = (
  key: string,
  total: number,
  processedTokens: number,
  options: { partialUnpricedTokens?: number; sessions?: number; unmeasuredSessions?: number } = {},
): FocusedExecutiveGroup => {
  const partialUnpricedTokens = options.partialUnpricedTokens ?? 0;
  return {
    key,
    label: key,
    priceMeasurement: apiPriceMeasurement({
      costKnown: partialUnpricedTokens === 0,
      freshTokens: partialUnpricedTokens,
      knownCost: total,
    }),
    processedTokens,
    sessions: options.sessions ?? 1,
    total,
    unmeasuredSessions: options.unmeasuredSessions ?? 0,
  };
};

const executive: FocusedExecutiveOverview = {
  harnesses: [executiveGroup('Codex', 60, 1_000_000, { sessions: 2 }), executiveGroup('Claude Code', 40, 500_000)],
  models: [executiveGroup('gpt-5.4', 50, 1_000_000), executiveGroup('claude-opus-4-6', 30, 500_000)],
};

/** A 30-day selection whose previous window, 11 April to 11 May, lies well inside recorded history. */
const thirtyDays: ExecutiveComparisonPeriod = {
  bounds: { from: new Date('2026-05-12T00:00:00.000Z'), to: null },
  generatedAt: new Date('2026-06-11T12:00:00.000Z'),
  recordedHistory: { first: new Date('2026-01-05T09:00:00.000Z'), limitedToHarnesses: [] },
};
const fullRange: ExecutiveComparisonPeriod = { ...thirtyDays, bounds: { from: null, to: null } };

const modelInput = (overrides: Partial<ExecutiveOverviewModelInput> = {}): ExecutiveOverviewModelInput => ({
  comparisonPeriod: thirtyDays,
  executive,
  periodInProgress: false,
  previousSummary: summary({ totalCost: 50 }),
  rangeMode: '30d',
  summary: summary(),
  topItems: [
    { costApprox: 30, costKnown: true, kind: 'session' },
    { costApprox: 20, costKnown: true, kind: 'session' },
  ],
  totalSessionCount: 3,
  ...overrides,
});

describe('executive Overview model', () => {
  test('presents the primary value, exact token formula, four support metrics, and bounded groups', () => {
    const model = buildExecutiveOverviewModel(modelInput());

    expect(model.primary.value).toMatchObject({ label: '$100.00', status: 'exact' });
    expect(model.primary.provenance).toBeNull();
    expect(model.primary.qualification).toBe(
      'Standard API-price estimate. This estimate covers work in the last 30 days.',
    );
    expect(model.primary.comparison).toMatchObject({
      caveat: null,
      figure: '+100%',
      outcome: { current: 100, kind: 'change', percent: 100, previous: 50 },
      statement: '100% higher than the previous equal-length period.',
    });
    expect(model.supportMetrics.map(({ key }) => key)).toEqual([
      'processed-tokens',
      'cache-volume',
      'output-tokens',
      'pricing-coverage',
    ]);
    expect(model.supportMetrics).toEqual([
      {
        comparison: expect.objectContaining({
          figure: '0%',
          statement: 'Unchanged from the previous equal-length period.',
        }),
        detail: '110 processed tokens',
        key: 'processed-tokens',
        label: 'Processed tokens',
        qualification: null,
        value: '110',
      },
      {
        detail: '60 read · 20 write',
        key: 'cache-volume',
        label: 'Cache volume',
        qualification: null,
        value: '80',
      },
      {
        detail: '10 output tokens',
        key: 'output-tokens',
        label: 'Output tokens',
        qualification: null,
        value: '10',
      },
      {
        detail: '100% fully priced',
        key: 'pricing-coverage',
        label: 'Pricing coverage',
        qualification: null,
        value: '3 / 3',
      },
    ]);
    expect(model.harnesses.map(({ group, shareLabel, value }) => ({ key: group.key, shareLabel, value }))).toEqual([
      { key: 'Codex', shareLabel: '60%', value: expect.objectContaining({ label: '$60.00' }) },
      { key: 'Claude Code', shareLabel: '40%', value: expect.objectContaining({ label: '$40.00' }) },
    ]);
    expect(model.models[0]?.valuePerMillion).toMatchObject({ label: '$50.00', status: 'exact' });
    expect(model.insight?.sentences).toEqual([
      'API-equivalent value is 100% higher than the previous equal-length period.',
      "The two leading sessions represent 50% of this period's measured value.",
    ]);
    expect(model.emptyState).toBeNull();
  });

  test('describes an eligible decrease without causal or financial claims', () => {
    const model = buildExecutiveOverviewModel(
      modelInput({
        previousSummary: summary({ totalCost: 80 }),
        summary: summary({ totalCost: 40 }),
        topItems: [
          { costApprox: 12, costKnown: true, kind: 'campaign' },
          { costApprox: 8, costKnown: true, kind: 'campaign' },
        ],
      }),
    );

    expect(model.insight?.sentences).toEqual([
      'API-equivalent value is 50% lower than the previous equal-length period.',
      "The two leading campaigns represent 50% of this period's measured value.",
    ]);
    expect(model.insight?.text).not.toMatch(FORBIDDEN_INSIGHT_CLAIMS);
  });

  test('keeps partial pricing visibly qualified and omits the insight', () => {
    const partialMeasurement = apiPriceMeasurement({ costKnown: false, freshTokens: 400, knownCost: 100 });
    const model = buildExecutiveOverviewModel(
      modelInput({
        summary: summary({
          priceMeasurement: partialMeasurement,
          pricedSessions: 2,
          sessionCount: 3,
          totalCost: 100,
        }),
      }),
    );

    expect(model.primary.value).toMatchObject({ label: '≥ $100.00', status: 'lower-bound' });
    expect(model.primary.provenance?.description).toContain('400');
    expect(model.supportMetrics.find(({ key }) => key === 'pricing-coverage')).toMatchObject({
      detail: '67% fully priced',
      qualification: expect.stringContaining('400'),
      value: '2 / 3',
    });
    expect(model.primary.comparison).toMatchObject({
      caveat: null,
      figure: null,
      outcome: { kind: 'partial-measurement' },
      statement: 'No percentage: the API-equivalent value is only partly priced.',
    });
    expect(model.insight).toBeNull();
  });

  test('does not infer an exact period delta from a partially measured previous period', () => {
    const previousSummary = summary({
      priceMeasurement: apiPriceMeasurement({ costKnown: false, freshTokens: 200, knownCost: 50 }),
      totalCost: 50,
    });
    const model = buildExecutiveOverviewModel(modelInput({ previousSummary }));

    expect(model.primary.comparison).toMatchObject({
      caveat: null,
      figure: null,
      outcome: { kind: 'partial-measurement' },
      statement: 'No percentage: the API-equivalent value is only partly priced.',
    });
    expect(model.insight).toBeNull();
  });

  test('keeps the processed-token comparison when only the API value is partly priced', () => {
    const model = buildExecutiveOverviewModel(
      modelInput({
        previousSummary: summary({
          cacheRead: 30,
          priceMeasurement: apiPriceMeasurement({ costKnown: false, freshTokens: 200, knownCost: 50 }),
          totalCost: 50,
        }),
      }),
    );
    const processedTokens = model.supportMetrics.find(({ key }) => key === 'processed-tokens');

    expect(model.primary.comparison.figure).toBeNull();
    expect(processedTokens?.comparison).toMatchObject({
      figure: '+38%',
      outcome: { current: 110, kind: 'change', previous: 80 },
    });
    expect(processedTokens?.comparison?.explanation[0]).toContain('80 processed tokens');
  });

  test('uses the established all-time boundary instead of fabricating a comparison', () => {
    const model = buildExecutiveOverviewModel(
      modelInput({ comparisonPeriod: fullRange, previousSummary: null, rangeMode: 'all' }),
    );

    expect(model.primary.comparison).toEqual({
      caveat: null,
      explanation: [],
      figure: null,
      outcome: { kind: 'full-range' },
      relation: null,
      statement: 'No previous period exists before the full recorded range.',
    });
    expect(model.supportMetrics.find(({ key }) => key === 'processed-tokens')?.comparison?.figure).toBeNull();
    expect(model.primary.qualification).toBe(
      'Standard API-price estimate. This estimate covers work across all recorded dates.',
    );
    expect(model.insight).toBeNull();
  });

  test('keeps the 90-day and custom period scope visible in the primary answer', () => {
    expect(buildExecutiveOverviewModel(modelInput({ rangeMode: '90d' })).primary.qualification).toBe(
      'Standard API-price estimate. This estimate covers work in the last 90 days.',
    );
    expect(buildExecutiveOverviewModel(modelInput({ rangeMode: 'custom' })).primary.qualification).toBe(
      'Standard API-price estimate. This estimate covers work in the selected custom period.',
    );
  });

  test('keeps bounded no-prior and measured-zero outcomes explicit without a delta', () => {
    const zeroSummary = summary({
      priceMeasurement: apiPriceMeasurement({ costKnown: true, freshTokens: 30, knownCost: 0 }),
      totalCost: 0,
    });
    const model = buildExecutiveOverviewModel(
      modelInput({ previousSummary: null, rangeMode: '30d', summary: zeroSummary, topItems: [] }),
    );

    expect(model.primary.value).toMatchObject({ label: '$0.00', status: 'exact' });
    expect(model.primary.comparison).toMatchObject({
      caveat: null,
      figure: null,
      outcome: { kind: 'no-previous-sessions' },
      statement: 'No sessions exist in the previous period.',
    });
    expect(model.insight).toBeNull();
  });

  test('chooses no-prior copy from the recorded boundary rather than the range mode', () => {
    const recordedHistory = { first: new Date('2026-04-12T09:20:00.000Z'), limitedToHarnesses: [] };
    const beforeRecordedRange = buildExecutiveOverviewModel(
      modelInput({
        comparisonPeriod: {
          ...thirtyDays,
          bounds: { from: new Date('2026-03-13T00:00:00.000Z'), to: null },
          recordedHistory,
        },
        previousSummary: null,
        rangeMode: '90d',
      }),
    );
    const emptyWindowWithinHistory = buildExecutiveOverviewModel(
      modelInput({ previousSummary: null, rangeMode: '30d' }),
    );
    const customBoundary = buildExecutiveOverviewModel(
      modelInput({
        comparisonPeriod: {
          ...thirtyDays,
          bounds: { from: new Date('2026-04-12T00:00:00.000Z'), to: new Date('2026-05-11T23:59:59.999Z') },
          recordedHistory,
        },
        previousSummary: null,
        rangeMode: 'custom',
      }),
    );

    expect(beforeRecordedRange.primary.comparison).toMatchObject({
      outcome: { kind: 'history-shorter-than-window', previousPeriod: 'unrecorded' },
      statement: 'No previous period exists before the full recorded range.',
    });
    expect(emptyWindowWithinHistory.primary.comparison).toMatchObject({
      outcome: { kind: 'no-previous-sessions' },
      statement: 'No sessions exist in the previous period.',
    });
    expect(customBoundary.primary.comparison.outcome).toMatchObject({
      kind: 'history-shorter-than-window',
      previousPeriod: 'unrecorded',
    });
  });

  test('shows no percentage or insight when recorded history starts inside the previous period', () => {
    const model = buildExecutiveOverviewModel(
      modelInput({
        comparisonPeriod: {
          ...thirtyDays,
          recordedHistory: { first: new Date('2026-04-12T09:20:00.000Z'), limitedToHarnesses: [] },
        },
      }),
    );
    const processedTokens = model.supportMetrics.find(({ key }) => key === 'processed-tokens');

    expect(model.primary.comparison).toMatchObject({
      caveat: null,
      figure: null,
      outcome: { kind: 'history-shorter-than-window', previousPeriod: 'partly-recorded' },
      statement: 'No percentage: the previous period is only partly recorded.',
    });
    expect(processedTokens?.comparison?.figure).toBeNull();
    expect(processedTokens?.comparison?.outcome).toBe(model.primary.comparison.outcome);
    expect(model.insight).toBeNull();
  });

  test('qualifies comparisons while the selected period is still in progress', () => {
    const caveat = 'This period is still in progress, so the comparison is provisional.';
    const inProgress = buildExecutiveOverviewModel(modelInput({ periodInProgress: true }));
    const withoutDelta = buildExecutiveOverviewModel(
      modelInput({ comparisonPeriod: fullRange, periodInProgress: true, previousSummary: null, rangeMode: 'all' }),
    );
    const complete = buildExecutiveOverviewModel(modelInput({ periodInProgress: false }));

    expect(inProgress.primary.comparison.caveat).toBe(caveat);
    expect(inProgress.primary.comparison.outcome).toMatchObject({ kind: 'change', provisional: true });
    expect(inProgress.insight?.sentences[0]).toBe(
      'API-equivalent value is 100% higher than the previous equal-length period (this period is still in progress).',
    );
    expect(inProgress.insight?.text).not.toMatch(FORBIDDEN_INSIGHT_CLAIMS);
    expect(withoutDelta.primary.comparison.caveat).toBeNull();
    expect(complete.primary.comparison.caveat).toBeNull();
  });

  test('distinguishes no local usage from filters that return zero', () => {
    const emptySummary = summary({
      priceMeasurement: apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 0 }),
      pricedSessions: 0,
      sessionCount: 0,
      totalCost: 0,
    });

    expect(
      buildExecutiveOverviewModel(modelInput({ summary: emptySummary, topItems: [], totalSessionCount: 0 })).emptyState,
    ).toEqual({
      actionIntent: 'open-sources',
      actionLabel: 'Open Sources',
      description: 'Connect or refresh a source to begin analyzing local usage.',
      kind: 'no-local-data',
      title: 'No local usage yet',
    });
    expect(
      buildExecutiveOverviewModel(modelInput({ summary: emptySummary, topItems: [], totalSessionCount: 12 }))
        .emptyState,
    ).toEqual({
      actionIntent: 'clear-filters',
      actionLabel: 'Clear filters',
      description: 'Change or clear the active filters to restore matching sessions.',
      kind: 'filtered-zero',
      title: 'No sessions match these filters',
    });
  });

  test('renders value per million as an exact value, partial lower bound, or em dash', () => {
    const groups: FocusedExecutiveOverview = {
      harnesses: [],
      models: [
        executiveGroup('exact', 2, 1_000_000),
        executiveGroup('partial', 3, 1_000_000, { partialUnpricedTokens: 50 }),
        executiveGroup('zero', 2, 0),
      ],
    };
    const model = buildExecutiveOverviewModel(modelInput({ executive: groups }));

    expect(model.models.map(({ valuePerMillion }) => valuePerMillion)).toEqual([
      expect.objectContaining({ label: '$2.00', status: 'exact' }),
      expect.objectContaining({ label: '≥ $3.00', status: 'lower-bound' }),
      expect.objectContaining({ label: '—', status: 'unknown' }),
    ]);
    expect(model.models[2]?.valuePerMillion.title).toContain('zero processed tokens');
  });

  test('uses items for a mixed session/campaign concentration', () => {
    const model = buildExecutiveOverviewModel(
      modelInput({
        topItems: [
          { costApprox: 30, costKnown: true, kind: 'session' },
          { costApprox: 20, costKnown: true, kind: 'campaign' },
        ],
      }),
    );

    expect(model.insight?.sentences[1]).toBe("The two leading items represent 50% of this period's measured value.");
  });

  test('enforces the named change and concentration thresholds at their exact boundaries', () => {
    expect(EXECUTIVE_INSIGHT_MINIMUM_CHANGE_PERCENT).toBe(20);
    expect(EXECUTIVE_INSIGHT_MINIMUM_CONCENTRATION_PERCENT).toBe(40);

    const insightFor = (totalCost: number, topCost: number) =>
      buildExecutiveOverviewModel(
        modelInput({
          previousSummary: summary({ totalCost: 100 }),
          summary: summary({ totalCost }),
          topItems: [
            { costApprox: topCost / 2, costKnown: true, kind: 'session' },
            { costApprox: topCost / 2, costKnown: true, kind: 'session' },
          ],
        }),
      ).insight;

    expect(insightFor(119.99, 48)).toBeNull();
    expect(insightFor(120, 47.988)).toBeNull();
    expect(insightFor(120, 48)).not.toBeNull();
  });

  test('requires two priced current items before producing an insight', () => {
    const onePricedItem = buildExecutiveOverviewModel(
      modelInput({
        topItems: [
          { costApprox: 50, costKnown: true, kind: 'session' },
          { costApprox: 30, costKnown: false, kind: 'session' },
        ],
      }),
    );
    const twoPricedItems = buildExecutiveOverviewModel(
      modelInput({
        topItems: [
          { costApprox: 30, costKnown: true, kind: 'session' },
          { costApprox: 20, costKnown: true, kind: 'session' },
        ],
      }),
    );

    expect(onePricedItem.insight).toBeNull();
    expect(twoPricedItems.insight).not.toBeNull();
  });
});

describe('sessions without token counters on the headline (ADR 0118)', () => {
  test('pricing coverage counts measured sessions and keeps missing counters separate from an unknown price', () => {
    const model = buildExecutiveOverviewModel(
      modelInput({
        summary: summary({
          pricedMeasuredSessions: 1,
          pricedSessions: 2,
          sessionCount: 4,
          unmeasuredSessions: 2,
          priceMeasurement: apiPriceMeasurement({ costKnown: false, freshTokens: 300, knownCost: 4 }),
          totalCost: 4,
        }),
      }),
    );
    const coverage = model.supportMetrics.find(({ key }) => key === 'pricing-coverage');
    expect(coverage?.value).toBe('1 / 2');
    expect(coverage?.detail).toContain('50% fully priced');
    expect(coverage?.qualification).toContain('2 of 4 sessions without token counters');
    expect(coverage?.qualification).toContain('300');
  });
  test('names the unmeasured sessions beside an exact headline value, and nothing without them', () => {
    const counted = buildExecutiveOverviewModel(
      modelInput({ summary: summary({ sessionCount: 41, unmeasuredSessions: 2 }) }),
    );
    expect(counted.primary.missingCounters).toBe('2 of 41 sessions without token counters');
    expect(counted.primary.value).toMatchObject({ label: '$100.00', status: 'exact' });
    expect(counted.primary.provenance).toBeNull();
    expect(counted.primary.qualification).toBe(
      'Standard API-price estimate. This estimate covers work in the last 30 days.',
    );

    expect(buildExecutiveOverviewModel(modelInput()).primary.missingCounters).toBeNull();
  });

  test('reads a headline without any measured session as an em dash with the mention, never a zero', () => {
    const model = buildExecutiveOverviewModel(
      modelInput({
        summary: summary({
          priceMeasurement: apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 0 }),
          sessionCount: 3,
          totalCost: 0,
          unmeasuredSessions: 3,
        }),
      }),
    );
    expect(model.primary.value).toMatchObject({ label: '—', status: 'unknown' });
    expect(model.primary.missingCounters).toBe('3 of 3 sessions without token counters');
    expect(model.primary.provenance).toBeNull();
    // No estimate is shown, so the qualification does not describe one.
    expect(model.primary.qualification).toBe('This estimate covers work in the last 30 days.');
    // No percentage against the measured previous period: a -100% would read the unknown value as a zero.
    expect(model.primary.comparison).toMatchObject({
      figure: null,
      relation: null,
      statement: 'No percentage: no session in this period has token counters.',
    });
    expect(model.primary.comparison.explanation).toEqual([expect.stringMatching(MEASURED_PREVIOUS_LINE)]);
    expect(model.insight).toBeNull();
  });

  test('names them under a harness row only, never under a model row', () => {
    const model = buildExecutiveOverviewModel(
      modelInput({
        executive: {
          harnesses: [executiveGroup('Codex', 60, 1_000_000, { sessions: 4, unmeasuredSessions: 1 })],
          models: [executiveGroup('gpt-5.4', 60, 1_000_000, { sessions: 4, unmeasuredSessions: 1 })],
        },
      }),
    );
    expect(model.harnesses.map(({ missingCounters }) => missingCounters)).toEqual([
      '1 of 4 sessions without token counters',
    ]);
    expect(model.models.map(({ missingCounters }) => missingCounters)).toEqual([null]);
  });

  test('names the previous period’s unmeasured sessions in its comparison line only', () => {
    const model = buildExecutiveOverviewModel(
      modelInput({ previousSummary: summary({ sessionCount: 9, totalCost: 12.34, unmeasuredSessions: 1 }) }),
    );
    expect(model.primary.comparison.explanation).toEqual([expect.stringMatching(PREVIOUS_LINE_WITH_MENTION)]);
    const processedTokens = model.supportMetrics.find(({ key }) => key === 'processed-tokens');
    expect(processedTokens?.comparison?.explanation.join(' ')).not.toContain('token counters');
  });
});
