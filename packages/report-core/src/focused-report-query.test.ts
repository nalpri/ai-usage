import { describe, expect, test } from 'bun:test';
import {
  buildFocusedExecutiveGroups,
  buildFocusedHeatmapFromAggregates,
  type FocusedExecutiveGroup,
  type FocusedMachineFreshness,
  type FocusedOverviewRequest,
  type FocusedReportSupport,
  focusedOverviewFingerprint,
  focusedTimelineDimensionDefinitions,
  focusedTimelineDimensions,
  parseFocusedOverviewRequest,
  parseFocusedReportQueryResult,
  parseFocusedReportSupport,
  projectFocusedBreakdown,
  projectFocusedOverview,
  projectFocusedSupport,
  type UnmeasuredSessionFacts,
  unmeasuredSessionCount,
} from './focused-report-query';
import { localTimeRowFields } from './local-time-row.test-fixture';
import { apiPriceMeasurement } from './provenance';
import {
  MAX_BREAKDOWN_REFRESH_BYTES,
  MAX_OVERVIEW_REFRESH_BYTES,
  MAX_SERVED_BOOTSTRAP_BYTES,
  REPORT_AUDIT_FIXTURE_SEED,
} from './report-budgets';
import type { SerializedRow } from './report-data';
import { sessionRowIdentity } from './session-query';

const row = (name: string, day: number, cost: number, project = 'ai-usage'): SerializedRow => ({
  activeDate: `2026-07-${String(day).padStart(2, '0')}T10:00:00.000Z`,
  calls: day,
  costActual: cost / 2,
  costApprox: cost,
  costKnown: true,
  costQuota: 0,
  date: `2026-07-${String(day).padStart(2, '0')}T09:00:00.000Z`,
  durationMs: day * 60_000,
  endDate: `2026-07-${String(day).padStart(2, '0')}T10:00:00.000Z`,
  freshTokens: day * 3,
  harness: day % 2 === 0 ? 'Claude Code' : 'Codex',
  lineDelta: day,
  linesAdded: day,
  linesDeleted: 0,
  model: day % 2 === 0 ? 'claude-opus-4-6' : 'gpt-5.4',
  name,
  project,
  provider: day % 2 === 0 ? 'Anthropic' : 'Codex API',
  sessionLabel: name,
  source: {
    harnessKey: 'codex',
    machineId: 'machine-a',
    machineLabel: 'Machine A',
    rootSourceSessionId: name,
    sourceSessionId: name,
  },
  tokCr: day,
  tokCw: day,
  tokIn: day,
  tokOut: day,
  tokenTotal: day * 4,
  tools: day,
  turns: day,
});

const rows = [row('one', 1, 1), row('two', 2, 2), row('three', 3, 3), row('four', 4, 4, 'side')];

test('marks the heatmap month axis with the year at the start and at every January', () => {
  const aggregate = (iso: string) => ({
    cost: 1,
    priceMeasurement: apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 1 }),
    sessions: 1,
    time: Date.parse(iso),
  });
  const heatmap = buildFocusedHeatmapFromAggregates(
    [aggregate('2025-06-15T12:00:00.000Z'), aggregate('2026-02-10T12:00:00.000Z')],
    new Date('2026-02-11T12:00:00.000Z'),
  );
  expect(heatmap?.monthLabels.filter(Boolean)).toEqual([
    "Jun '25",
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
    "Jan '26",
    'Feb',
  ]);
  expect(heatmap?.monthLabels.length).toBe(heatmap?.weeks.length);
});

const support: FocusedReportSupport = {
  analytics: {
    averageDurationMs: null,
    byHarness: [],
    byModel: [],
    byProvider: [],
    costPer100Lines: null,
    durationMs: 0,
    durationRows: 0,
    lineCount: 0,
    linesA: 0,
    linesD: 0,
    meanCost: 0,
    medianCost: 0,
    pricedCount: 0,
    recentSessions: 0,
    sessionCount: rows.length,
    tools: 0,
    totalCost: 0,
    turns: 0,
    unpricedCount: 0,
  },
  filters: { limit: 2, minTokens: 0, project: null, since: null, sort: 'date' },
  generatedAt: '2026-07-13T12:00:00.000Z',
  omittedRows: 0,
  timeZone: 'UTC',
  projectGroupConfigs: [{ id: 'group-a', name: 'Group A', sources: [{ project: 'ai-usage' }] }],
  projectGroups: [],
  warnings: [{ message: 'warning' }],
};

const overviewRequest: FocusedOverviewRequest = {
  includeAdvanced: true,
  query: {
    filters: { fields: {}, harness: [], machine: [], origin: [], query: '' },
    range: { from: '2026-07-02T00:00:00.000Z', to: '2026-07-04T23:59:59.999Z' },
    revision: 'revision-a',
  },
  timeline: { dimension: 'model', granularity: 'day' },
};

describe('focused report query contracts', () => {
  test('counter coverage is requested explicitly and each answer carries bounded counts for its own request', () => {
    const request = { ...overviewRequest, includeCounterCoverage: true } as const;
    const plain = projectFocusedOverview(rows, support, overviewRequest);
    const counted = projectFocusedOverview(rows, support, request);
    expect(counted.requestFingerprint).not.toBe(plain.requestFingerprint);
    expect(plain.summary).not.toHaveProperty('pricedMeasuredSessions');
    expect(plain.view.records?.busiest).not.toHaveProperty('unmeasuredSessions');
    expect(plain.view.punchcard?.cells[0]?.[0]).not.toHaveProperty('unmeasuredSessions');
    expect(Object.keys(plain.view.records?.busiest ?? {}).sort()).toEqual(['cost', 'date', 'sessions']);
    expect(new Set(plain.view.punchcard?.cells.flat().flatMap((cell) => Object.keys(cell)))).toEqual(
      new Set(['cost', 'sessions']),
    );
    expect(parseFocusedReportQueryResult('overview', plain, overviewRequest)).toEqual(plain);
    expect(parseFocusedReportQueryResult('overview', counted, request)).toEqual(counted);
    const refuse = (value: typeof counted) =>
      expect(() => parseFocusedReportQueryResult('overview', value, request)).toThrow();
    refuse({ ...plain, requestFingerprint: counted.requestFingerprint });
    const invalid = structuredClone(counted);
    invalid.summary.pricedMeasuredSessions = invalid.summary.sessionCount + 1;
    refuse(invalid);
    const missing = structuredClone(counted);
    Reflect.deleteProperty(missing.view.records!.busiest!, 'unmeasuredSessions');
    refuse(missing);
    const hour = structuredClone(counted);
    hour.view.punchcard!.cells[0]![0]!.unmeasuredSessions = -1;
    refuse(hour);
    const day = structuredClone(counted);
    day.view.heatmap!.weeks.flatMap((week) => week.days).find((entry) => entry !== null)!.unmeasuredSessions = 99;
    refuse(day);
  });

  test('an answer that carries counter coverage prices its busiest day and every hour, or is refused', () => {
    const request = { ...overviewRequest, includeCounterCoverage: true } as const;
    const counted = projectFocusedOverview(rows, support, request);
    const busiest = counted.view.records?.busiest;
    expect(busiest?.priceMeasurement?.knownCost).toBe(busiest?.cost ?? -1);
    const hours = counted.view.punchcard?.cells.flat() ?? [];
    expect(hours.filter((cell) => cell.priceMeasurement !== undefined)).toEqual(hours.filter((cell) => cell.sessions));
    const refusal = (change: (value: typeof counted) => void) => {
      const value = structuredClone(counted);
      change(value);
      return () => parseFocusedReportQueryResult('overview', value, request);
    };
    const usedHour = (value: typeof counted) => value.view.punchcard!.cells.flat().find((cell) => cell.sessions > 0)!;
    const unanswered = new Error('focused report result: (root) does not answer its request');
    expect(refusal((value) => Reflect.deleteProperty(value.view.records!.busiest!, 'priceMeasurement'))).toThrow(
      unanswered,
    );
    expect(refusal((value) => Reflect.deleteProperty(usedHour(value), 'priceMeasurement'))).toThrow(unanswered);
    expect(
      refusal((value) => {
        value.view.records!.busiest!.cost += 1;
      }),
    ).toThrow(new Error('overview records.busiest.priceMeasurement.knownCost must match its aggregate cost'));
    expect(
      refusal((value) => {
        usedHour(value).cost += 1;
      }),
    ).toThrow(new Error('overview punchcard cell.priceMeasurement.knownCost must match its aggregate cost'));
    // A caller that did not ask for coverage is never handed the field either.
    const plain = projectFocusedOverview(rows, support, overviewRequest);
    plain.view.records!.busiest!.priceMeasurement = busiest!.priceMeasurement!;
    expect(() => parseFocusedReportQueryResult('overview', plain, overviewRequest)).toThrow(unanswered);
  });

  test('keeps priced coverage optional and bounds a present count by measured sessions', () => {
    const request = { ...overviewRequest, includeCounterCoverage: true } as const;
    const result = projectFocusedOverview(rows, support, request);
    const summary = { ...result.summary, sessionCount: 3, unmeasuredSessions: 1 };
    const parse = (changes: Record<string, unknown>) =>
      parseFocusedReportQueryResult('overview', { ...result, summary: { ...summary, ...changes } }, request);
    for (const covered of [0, 2]) {
      expect(parse({ pricedMeasuredSessions: covered }).summary.pricedMeasuredSessions).toBe(covered);
    }
    const { pricedMeasuredSessions: _covered, ...withoutCoverage } = summary;
    expect(() => parseFocusedReportQueryResult('overview', { ...result, summary: withoutCoverage }, request)).toThrow(
      new Error('focused report result: (root) does not answer its request'),
    );
    const plain = projectFocusedOverview(rows, support, overviewRequest);
    expect(parseFocusedReportQueryResult('overview', plain, overviewRequest).summary).not.toHaveProperty(
      'pricedMeasuredSessions',
    );
    for (const invalid of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, null, '0']) {
      expect(() => parse({ pricedMeasuredSessions: invalid, actualCost: 'invalid' })).toThrow(
        new Error('overview summary.pricedMeasuredSessions must be a non-negative safe integer'),
      );
    }
    expect(() => parse({ pricedMeasuredSessions: undefined })).toThrow(
      new Error('Focused report result has an invalid revision, fingerprint, or JSON value'),
    );
    expect(() => parse({ pricedMeasuredSessions: 3 })).toThrow(
      new Error('overview summary.pricedMeasuredSessions exceeds its measured sessions'),
    );
    // The first diagnostic compares numeric strings, but leaves a nonnumeric count to its own field check.
    expect(() => parse({ pricedMeasuredSessions: 3, sessionCount: '3', actualCost: 'invalid' })).toThrow(
      new Error('overview summary.pricedMeasuredSessions exceeds its measured sessions'),
    );
    expect(() => parse({ pricedMeasuredSessions: 3, sessionCount: 'invalid' })).toThrow(
      new Error('overview summary.sessionCount must be a finite number between 0 and Infinity'),
    );
  });

  test.each(['heatmap', 'punchcard'] as const)(
    'reports zero only for occupied %s buckets when coverage was requested',
    (kind) => {
      const request = { ...overviewRequest, includeCounterCoverage: true } as const;
      const fixtures = [row('previous', 1, 1), row('visible', 3, 1)];
      const result = projectFocusedOverview(fixtures, support, request);
      const buckets =
        kind === 'heatmap'
          ? result.view.heatmap?.weeks.flatMap(({ days }) => days).filter((day) => day !== null)
          : result.view.punchcard?.cells.flat();
      const occupied = buckets?.find((bucket) => bucket.sessions > 0);
      const empty = buckets?.find((bucket) => bucket.sessions === 0);
      const previous = result.view.previousSummary;
      if (!(occupied && empty && previous)) {
        throw new Error('Expected occupied and empty buckets and a previous summary');
      }
      const parse = () => parseFocusedReportQueryResult('overview', result, request);
      const refused = new Error('focused report result: (root) does not answer its request');
      expect(parse()).toStrictEqual(result);
      expect(occupied.unmeasuredSessions).toBe(0);
      expect(empty).not.toHaveProperty('unmeasuredSessions');
      expect(previous).not.toHaveProperty('pricedMeasuredSessions');
      Reflect.deleteProperty(occupied, 'unmeasuredSessions');
      expect(parse).toThrow(refused);
      occupied.unmeasuredSessions = 0;
      empty.unmeasuredSessions = 0;
      expect(parse).toThrow(refused);
      Reflect.deleteProperty(empty, 'unmeasuredSessions');
      previous.pricedMeasuredSessions = 0;
      expect(parse).toThrow(refused);
    },
  );

  test('strictly validates canonical requests and fingerprints semantic scope', () => {
    expect(parseFocusedOverviewRequest(overviewRequest)).toEqual(overviewRequest);
    expect(focusedOverviewFingerprint(overviewRequest)).toStartWith('focused-overview-v1:');
    expect(focusedOverviewFingerprint({ ...overviewRequest, includeAdvanced: false })).not.toBe(
      focusedOverviewFingerprint(overviewRequest),
    );
    const dimensionFingerprints = focusedTimelineDimensions.map((dimension) =>
      focusedOverviewFingerprint({
        ...overviewRequest,
        timeline: { ...overviewRequest.timeline, dimension },
      }),
    );
    expect(new Set(dimensionFingerprints).size).toBe(focusedTimelineDimensions.length);
    expect(new Set(focusedTimelineDimensionDefinitions.map(({ label }) => label)).size).toBe(
      focusedTimelineDimensions.length,
    );
    for (const dimension of focusedTimelineDimensions) {
      expect(
        parseFocusedOverviewRequest({
          ...overviewRequest,
          timeline: { ...overviewRequest.timeline, dimension },
        }).timeline.dimension,
      ).toBe(dimension);
    }
    const { includeAdvanced: _includeAdvanced, ...requestWithoutAdvancedMode } = overviewRequest;
    expect(() => parseFocusedOverviewRequest(requestWithoutAdvancedMode)).toThrow('unknown or missing');
    expect(() => parseFocusedOverviewRequest({ ...overviewRequest, extra: true })).toThrow('unknown or missing');
  });

  test('applies a local punchcard cell before every focused aggregation', () => {
    const timedRow = (name: string, day: number, hour: number, minute: number, cost: number): SerializedRow => ({
      ...row(name, 1, cost),
      ...localTimeRowFields(day, hour, minute),
    });
    const fixtures = [
      timedRow('monday-13:59', 27, 13, 59, 1),
      timedRow('monday-14:00', 27, 14, 0, 2),
      timedRow('monday-14:59', 27, 14, 59, 3),
      timedRow('monday-15:00', 27, 15, 0, 4),
      timedRow('sunday-14:00', 26, 14, 0, 5),
      { ...row('missing-time', 1, 6), activeDate: null, date: null, endDate: null },
    ];
    const request: FocusedOverviewRequest = {
      ...overviewRequest,
      query: {
        ...overviewRequest.query,
        filters: { ...overviewRequest.query.filters, localTimeCell: { hour: 14, weekday: 0 } },
        range: { from: null, to: null },
      },
    };

    const monday = projectFocusedOverview(fixtures, support, request);
    expect(monday.summary.sessionCount).toBe(2);
    expect(monday.timeline?.grandSessions).toBe(2);
    expect(monday.view.topSessions.map(({ label }) => label)).toEqual(['monday-14:59', 'monday-14:00']);
    expect(monday.view.punchcard?.cells[0]?.[14]?.sessions).toBe(2);

    const sunday = projectFocusedOverview(fixtures, support, {
      ...request,
      query: {
        ...request.query,
        filters: { ...request.query.filters, localTimeCell: { hour: 14, weekday: 6 } },
      },
    });
    expect(sunday.view.topSessions.map(({ label }) => label)).toEqual(['sunday-14:00']);
  });

  test('omits advanced analysis work and results from timeline-only requests', () => {
    const result = projectFocusedOverview(rows, support, { ...overviewRequest, includeAdvanced: false });

    expect(result.summary.sessionCount).toBe(3);
    expect(result.timeline?.grandSessions).toBe(rows.length);
    expect(result.view.advancedSummary).toBeNull();
    expect(result.view.punchcard).toBeNull();
    expect(result.view.sessionShape).toBeNull();
  });

  test('projects every bounded Overview aggregate without returning the full row set', () => {
    const result = projectFocusedOverview(rows, support, overviewRequest);

    expect(result.dateDomain).toEqual({
      first: '2026-07-01T10:00:00.000Z',
      last: '2026-07-04T10:00:00.000Z',
    });
    expect(result.summary.sessionCount).toBe(3);
    expect(result.summary.totalCost).toBe(9);
    expect(result.timeline?.grandSessions).toBe(rows.length);
    expect(result.view.heatmap?.weeks.length).toBeGreaterThan(0);
    expect(result.view.records?.topCost?.row.name).toBe('four');
    expect(result.view.topSessions.map(({ label }) => label)).toEqual(['four', 'three', 'two']);
    expect(result.view.sessionShape?.totalPoints).toBe(3);
    expect(result.view.punchcard?.maxSessions).toBe(1);
    expect(result.view.advancedSummary?.hasSessionShape).toBe(true);
    expect(result.view.advancedSummary?.summary).toBe(
      'Duration/value patterns and weekly/hourly activity · 3 sessions',
    );
    expect(Object.hasOwn(result, 'rows')).toBe(false);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(2 * 1024 * 1024);
    expect(parseFocusedReportQueryResult('overview', JSON.parse(JSON.stringify(result)), overviewRequest)).toEqual(
      result,
    );
    expect(() =>
      parseFocusedReportQueryResult(
        'overview',
        { ...result, requestFingerprint: 'focused-overview-v1:0000000000000000' },
        overviewRequest,
      ),
    ).toThrow('fingerprint');
  });

  test('projects bounded executive harness and model groups for the selected period', () => {
    const result = projectFocusedOverview(rows, support, overviewRequest);

    expect(result.view.executive).toEqual({
      harnesses: [
        {
          key: 'Claude Code',
          label: 'Claude Code',
          priceMeasurement: { knownCost: 6, state: 'measured', unpricedFreshTokens: 0 },
          processedTokens: 24,
          sessions: 2,
          total: 6,
          unmeasuredSessions: 0,
        },
        {
          key: 'Codex',
          label: 'Codex',
          priceMeasurement: { knownCost: 3, state: 'measured', unpricedFreshTokens: 0 },
          processedTokens: 12,
          sessions: 1,
          total: 3,
          unmeasuredSessions: 0,
        },
      ],
      models: [
        {
          key: 'claude-opus-4-6',
          label: 'claude-opus-4-6',
          priceMeasurement: { knownCost: 6, state: 'measured', unpricedFreshTokens: 0 },
          processedTokens: 24,
          sessions: 2,
          total: 6,
          unmeasuredSessions: 0,
        },
        {
          key: 'gpt-5.4',
          label: 'gpt-5.4',
          priceMeasurement: { knownCost: 3, state: 'measured', unpricedFreshTokens: 0 },
          processedTokens: 12,
          sessions: 1,
          total: 3,
          unmeasuredSessions: 0,
        },
      ],
    });
  });

  test('keeps the mandatory executive result empty when no rows match', () => {
    const request = { ...overviewRequest, includeAdvanced: false };
    const result = projectFocusedOverview([], support, request);

    expect(result.view.executive).toEqual({ harnesses: [], models: [] });
    expect(parseFocusedReportQueryResult('overview', JSON.parse(JSON.stringify(result)), request)).toEqual(result);
  });

  test('preserves partial lower bounds and segment-accurate processed tokens', () => {
    const partialSegmentedRow: SerializedRow = {
      ...row('partial-executive', 3, 2),
      costKnown: false,
      freshTokens: 30,
      harness: 'Mixed Harness',
      model: 'gpt-5.4-high',
      modelSegments: [
        {
          costApprox: 2,
          costKnown: true,
          model: 'gpt-5.4-high',
          tokCr: 1,
          tokCw: 2,
          tokIn: 3,
          tokOut: 4,
        },
        {
          costApprox: 0,
          costKnown: false,
          model: 'mystery-model',
          tokCr: 5,
          tokCw: 6,
          tokIn: 7,
          tokOut: 8,
        },
      ],
      models: ['gpt-5.4-high', 'mystery-model'],
      tokCr: 6,
      tokCw: 8,
      tokIn: 10,
      tokOut: 12,
      tokenTotal: 36,
    };
    const request: FocusedOverviewRequest = {
      ...overviewRequest,
      includeAdvanced: false,
      query: { ...overviewRequest.query, range: { from: null, to: null } },
    };

    const result = projectFocusedOverview([partialSegmentedRow], support, request);

    expect(result.view.executive.harnesses).toEqual([
      {
        key: 'Mixed Harness',
        label: 'Mixed Harness',
        priceMeasurement: { knownCost: 2, state: 'partially measured', unpricedFreshTokens: 21 },
        processedTokens: 36,
        sessions: 1,
        total: 2,
        unmeasuredSessions: 0,
      },
    ]);
    expect(result.view.executive.models).toEqual([
      {
        key: 'gpt-5.4',
        label: 'gpt-5.4',
        priceMeasurement: { knownCost: 2, state: 'measured', unpricedFreshTokens: 0 },
        processedTokens: 10,
        sessions: 1,
        total: 2,
        unmeasuredSessions: 0,
      },
      {
        key: 'mystery-model',
        label: 'mystery-model',
        priceMeasurement: { knownCost: 0, state: 'partially measured', unpricedFreshTokens: 21 },
        processedTokens: 26,
        sessions: 1,
        total: 0,
        unmeasuredSessions: 0,
      },
    ]);

    const { groups } = projectFocusedBreakdown([partialSegmentedRow], support, { query: request.query });

    expect(groups.harnesses[0]).toMatchObject({
      costPercent: 100,
      costSum: 2,
      key: 'Mixed Harness',
      priced: 0,
      unpriced: 1,
    });
    expect(groups.harnesses[0]?.costSum).toBe(result.view.executive.harnesses[0]?.total);
    expect(groups.harnessProviders[0]).toMatchObject({ costSum: 2, unpriced: 1 });
    expect(groups.providers[0]).toMatchObject({ costSum: 2, unpriced: 1 });
    expect(groups.projects[0]).toMatchObject({ cost: 2, priced: 0 });
  });

  test('keeps exactly five harness groups without manufacturing Other', () => {
    const fixtureRows = [5, 4, 3, 2, 1].map((cost) => ({
      ...row(`harness-${cost}`, cost, cost),
      harness: `Harness ${cost}`,
      model: `model-${cost}`,
    }));
    const request: FocusedOverviewRequest = {
      ...overviewRequest,
      includeAdvanced: false,
      query: { ...overviewRequest.query, range: { from: null, to: null } },
    };

    const result = projectFocusedOverview(fixtureRows, support, request);

    expect(result.view.executive.harnesses.map(({ key }) => key)).toEqual([
      'Harness 5',
      'Harness 4',
      'Harness 3',
      'Harness 2',
      'Harness 1',
    ]);
    expect(result.view.executive.harnesses.some(({ label }) => label === 'Other')).toBe(false);
  });

  test('combines every harness remainder into a collision-safe partial Other and limits models to five', () => {
    const fixtureRows: SerializedRow[] = [6, 5, 4, 3, 2].map((cost) => ({
      ...row(`harness-${cost}`, cost, cost),
      harness: `Harness ${cost}`,
      model: `model-${cost}`,
    }));
    fixtureRows.push({
      ...row('reserved-harness', 1, 1),
      costKnown: false,
      harness: '__ai_usage_other__',
      model: 'model-1',
      modelSegments: [
        {
          costApprox: 1,
          costKnown: true,
          model: 'model-1',
          tokCr: 0,
          tokCw: 0,
          tokIn: 1,
          tokOut: 0,
        },
        {
          costApprox: 0,
          costKnown: false,
          model: 'unpriced-other',
          tokCr: 1,
          tokCw: 1,
          tokIn: 0,
          tokOut: 1,
        },
      ],
      models: ['model-1', 'unpriced-other'],
    });
    const request: FocusedOverviewRequest = {
      ...overviewRequest,
      includeAdvanced: false,
      query: { ...overviewRequest.query, range: { from: null, to: null } },
    };

    const result = projectFocusedOverview(fixtureRows, support, request);

    expect(result.view.executive.harnesses.slice(0, 4).map(({ key }) => key)).toEqual([
      'Harness 6',
      'Harness 5',
      'Harness 4',
      'Harness 3',
    ]);
    expect(result.view.executive.harnesses[4]).toEqual({
      key: '___ai_usage_other__',
      label: 'Other',
      priceMeasurement: { knownCost: 3, state: 'partially measured', unpricedFreshTokens: 2 },
      processedTokens: 12,
      sessions: 2,
      total: 3,
      unmeasuredSessions: 0,
    });
    expect(result.view.executive.models).toHaveLength(5);
    expect(result.view.executive.models.map(({ key }) => key)).toEqual([
      'model-6',
      'model-5',
      'model-4',
      'model-3',
      'model-2',
    ]);
    expect(result.view.executive.models.some(({ label }) => label === 'Other')).toBe(false);
  });

  test('uses the stable analytics key rather than session count to order equal executive totals', () => {
    const fixtureRows = [
      { ...row('z', 1, 1), harness: 'z-harness', model: 'z-model' },
      { ...row('a-1', 1, 0.5), harness: 'a-harness', model: 'a-model' },
      { ...row('a-2', 1, 0.5), harness: 'a-harness', model: 'a-model' },
      { ...row('accent', 1, 1), harness: 'ä-harness', model: 'ä-model' },
    ];
    const request: FocusedOverviewRequest = {
      ...overviewRequest,
      includeAdvanced: false,
      query: { ...overviewRequest.query, range: { from: null, to: null } },
    };

    const result = projectFocusedOverview(fixtureRows, support, request);

    expect(result.view.executive.harnesses.map(({ key, sessions }) => ({ key, sessions }))).toEqual([
      { key: 'a-harness', sessions: 2 },
      { key: 'z-harness', sessions: 1 },
      { key: 'ä-harness', sessions: 1 },
    ]);
    expect(result.view.executive.models.map(({ key, sessions }) => ({ key, sessions }))).toEqual([
      { key: 'a-model', sessions: 2 },
      { key: 'z-model', sessions: 1 },
      { key: 'ä-model', sessions: 1 },
    ]);
  });

  test('keeps full-range and bounded empty previous periods distinct from available prior data', () => {
    const withPrior = projectFocusedOverview(rows, support, overviewRequest);
    const withoutPrior = projectFocusedOverview(rows, support, {
      ...overviewRequest,
      query: {
        ...overviewRequest.query,
        range: { from: '2026-07-01T00:00:00.000Z', to: overviewRequest.query.range.to },
      },
    });
    const fullRange = projectFocusedOverview(rows, support, {
      ...overviewRequest,
      query: { ...overviewRequest.query, range: { from: null, to: null } },
    });

    expect(withPrior.view.previousSummary?.sessionCount).toBe(1);
    expect(withoutPrior.view.previousSummary).toBeNull();
    expect(fullRange.view.previousSummary).toBeNull();
  });

  test('uses the bounded 90-day window to build an equal-length previous summary', () => {
    const datedRow = (name: string, date: string, cost: number): SerializedRow => ({
      ...row(name, 1, cost),
      activeDate: `${date}T10:00:00.000Z`,
      date: `${date}T09:00:00.000Z`,
      endDate: `${date}T10:00:00.000Z`,
    });
    const result = projectFocusedOverview(
      [
        datedRow('outside-previous-window', '2026-01-01', 7),
        datedRow('previous-period', '2026-04-01', 2),
        datedRow('current-period', '2026-07-01', 3),
      ],
      support,
      {
        ...overviewRequest,
        query: {
          ...overviewRequest.query,
          range: { from: '2026-04-14T12:00:00.000Z', to: null },
        },
      },
    );

    expect(result.summary).toMatchObject({ sessionCount: 1, totalCost: 3 });
    expect(result.view.previousSummary).toMatchObject({ sessionCount: 1, totalCost: 2 });
  });

  test('aggregates the previous period under the same filters as the selected period', () => {
    const lastTwoDays = { from: '2026-07-03T00:00:00.000Z', to: '2026-07-04T23:59:59.999Z' };
    const overviewFor = (filters: Partial<FocusedOverviewRequest['query']['filters']>) =>
      projectFocusedOverview(rows, support, {
        ...overviewRequest,
        query: {
          ...overviewRequest.query,
          filters: { ...overviewRequest.query.filters, ...filters },
          range: lastTwoDays,
        },
      });

    const unfiltered = overviewFor({});
    const codexOnly = overviewFor({ harness: ['Codex'] });
    const matchingOnlyTheSelectedPeriod = overviewFor({ query: 'three' });

    expect(unfiltered.summary).toMatchObject({ sessionCount: 2, totalCost: 7 });
    expect(unfiltered.view.previousSummary).toMatchObject({ sessionCount: 2, totalCost: 3 });
    expect(codexOnly.summary).toMatchObject({ sessionCount: 1, totalCost: 3 });
    expect(codexOnly.view.previousSummary).toMatchObject({ sessionCount: 1, totalCost: 1 });
    expect(matchingOnlyTheSelectedPeriod.summary.sessionCount).toBe(1);
    expect(matchingOnlyTheSelectedPeriod.view.previousSummary).toBeNull();
  });

  test('groups focused timelines by campaign, machine, project identity, and declared origin', () => {
    const request = {
      ...overviewRequest,
      includeAdvanced: false,
      query: { ...overviewRequest.query, range: { from: null, to: null } },
    };

    const campaignRows = rows.map((sourceRow) =>
      sourceRow.name === 'two'
        ? {
            ...sourceRow,
            source: {
              ...sourceRow.source!,
              parentSourceSessionId: 'one',
              rootSourceSessionId: 'one',
            },
          }
        : sourceRow,
    );
    const campaign = projectFocusedOverview(campaignRows, support, {
      ...request,
      timeline: { dimension: 'campaign', granularity: 'day' },
    });
    const machine = projectFocusedOverview(campaignRows, support, {
      ...request,
      timeline: { dimension: 'machine', granularity: 'day' },
    });
    const originRows: SerializedRow[] = [
      { ...campaignRows[0]!, origin: 'human' },
      { ...campaignRows[1]!, origin: 'subagent' },
      {
        ...campaignRows[2]!,
        origin: 'classifier',
        source: {
          ...campaignRows[2]!.source!,
          parentSourceSessionId: 'one',
          rootSourceSessionId: 'one',
        },
      },
      { ...campaignRows[3]!, originProvenance: 'origin-unsupported' },
      { ...row('absent', 5, 5), originProvenance: 'origin-absent' },
      { ...row('degraded', 6, 6), originProvenance: 'origin-degraded' },
    ];
    const origin = projectFocusedOverview(originRows, support, {
      ...request,
      timeline: { dimension: 'origin', granularity: 'day' },
    });
    const project = projectFocusedOverview(
      campaignRows.map((sourceRow) => ({
        ...sourceRow,
        project: 'AI Usage — Machine A',
        projectGroupId: 'group:ai-usage',
        rawProject: 'ai-usage',
      })),
      support,
      { ...request, timeline: { dimension: 'project', granularity: 'day' } },
    );

    expect(campaign.timeline?.series.find(({ label }) => label === 'one')).toMatchObject({
      label: 'one',
      sessions: 2,
      total: 3,
    });
    expect(machine.timeline?.series).toEqual([
      expect.objectContaining({ key: 'machine-a', label: 'Machine A', sessions: 4, total: 10 }),
    ]);
    expect(origin.timeline?.series.map(({ key }) => key).sort()).toEqual(['classifier', 'human', 'subagent']);
    expect(origin.timeline?.unclassified).toMatchObject({
      causes: [
        { kind: 'origin-unsupported', sessions: 1 },
        { kind: 'origin-absent', sessions: 1 },
        { kind: 'origin-degraded', sessions: 1 },
      ],
      sessions: 3,
      total: 15,
    });
    expect(origin.timeline?.series.some(({ key }) => key.includes('unknown'))).toBe(false);
    expect(project.timeline?.series).toEqual([
      expect.objectContaining({ key: 'group:ai-usage', label: 'AI Usage — Machine A', sessions: 4, total: 10 }),
    ]);

    const filteredCampaign = projectFocusedOverview(campaignRows, support, {
      ...request,
      query: {
        ...request.query,
        filters: { ...request.query.filters, harness: ['Claude Code'] },
      },
      timeline: { dimension: 'campaign', granularity: 'day' },
    });
    expect(filteredCampaign.timeline?.series.find(({ label }) => label === 'one')).toMatchObject({
      label: 'one',
      sessions: 1,
      total: 2,
    });
  });

  test('projects exact processed-token totals across classified and unclassified origin activity', () => {
    const classified = {
      ...row('classified', 1, 1),
      freshTokens: 15,
      origin: 'human' as const,
      tokCr: 2,
      tokCw: 3,
      tokIn: 5,
      tokOut: 7,
      tokenTotal: 17,
    };
    const unclassified = {
      ...row('unclassified', 2, 2),
      freshTokens: 49,
      originProvenance: 'origin-unsupported' as const,
      tokCr: 11,
      tokCw: 13,
      tokIn: 17,
      tokOut: 19,
      tokenTotal: 60,
    };
    const request: FocusedOverviewRequest = {
      ...overviewRequest,
      includeAdvanced: false,
      query: { ...overviewRequest.query, range: { from: null, to: null } },
      timeline: { dimension: 'origin', granularity: 'day' },
    };

    const result = projectFocusedOverview([classified, unclassified], support, request);
    const timeline = result.timeline;
    if (timeline === null) {
      throw new Error('The token timeline fixture must produce activity');
    }

    expect(timeline.grandTokens).toBe(77);
    expect(timeline.maxBucketTokens).toBe(60);
    expect(timeline.series).toEqual([expect.objectContaining({ key: 'human', sessions: 1, tokens: 17 })]);
    expect(timeline.unclassified).toMatchObject({
      causes: [{ kind: 'origin-unsupported', sessions: 1 }],
      sessions: 1,
      tokens: 60,
    });
    expect(timeline.buckets.map(({ tokens }) => tokens)).toEqual([17, 60]);
    expect(timeline.buckets[0]?.byKey.human?.tokens).toBe(17);
    expect(timeline.buckets[1]?.unclassified?.tokens).toBe(60);
    expect(timeline.grandTokens).toBe(
      result.summary.cacheRead + result.summary.cacheWrite + result.summary.tokIn + result.summary.tokOut,
    );
  });

  test('keeps token-only model segments inside the bounded Other series', () => {
    const primaryWithTokenOnlySegments: SerializedRow = {
      ...row('primary-with-token-only-segments', 11, 11),
      freshTokens: 13,
      model: 'model-11',
      modelSegments: [
        {
          costApprox: 11,
          costKnown: true,
          model: 'model-11',
          tokCr: 1,
          tokCw: 1,
          tokIn: 1,
          tokOut: 1,
        },
        {
          costApprox: 0,
          costKnown: true,
          model: 'token-only-a',
          tokCr: 2,
          tokCw: 3,
          tokIn: 0,
          tokOut: 0,
        },
        {
          costApprox: 0,
          costKnown: true,
          model: 'token-only-b',
          tokCr: 0,
          tokCw: 0,
          tokIn: 0,
          tokOut: 7,
        },
      ],
      models: ['model-11', 'token-only-a', 'token-only-b'],
      tokCr: 3,
      tokCw: 4,
      tokIn: 1,
      tokOut: 8,
      tokenTotal: 16,
    };
    const fixtureRows = [
      primaryWithTokenOnlySegments,
      ...Array.from({ length: 10 }, (_, index) => {
        const value = 10 - index;
        return { ...row(`model-${value}`, value, value), model: `model-${value}` };
      }),
    ];
    const request: FocusedOverviewRequest = {
      ...overviewRequest,
      includeAdvanced: false,
      query: { ...overviewRequest.query, range: { from: null, to: null } },
    };

    const result = projectFocusedOverview(fixtureRows, support, request);
    const timeline = result.timeline;
    if (timeline === null) {
      throw new Error('The bounded token timeline fixture must produce activity');
    }
    const other = timeline.series.find(({ label }) => label === 'Other');
    if (other === undefined) {
      throw new Error('The bounded token timeline fixture must produce an Other series');
    }

    expect(timeline.series).toHaveLength(12);
    expect(other).toMatchObject({
      memberKeys: ['token-only-a', 'token-only-b'],
      sessions: 0,
      tokens: 12,
      total: 0,
    });
    expect(timeline.buckets.find(({ byKey }) => byKey[other.key] !== undefined)?.byKey[other.key]).toMatchObject({
      cost: 0,
      sessions: 0,
      tokens: 12,
    });
    expect(timeline.grandTokens).toBe(236);
    expect(timeline.grandTokens).toBe(
      result.summary.cacheRead + result.summary.cacheWrite + result.summary.tokIn + result.summary.tokOut,
    );
  });

  test('names a bounded, rank-ordered sample of what the Other series aggregated', () => {
    const modelRows = (count: number): SerializedRow[] =>
      Array.from({ length: count }, (_, index) => {
        const value = count - index;
        return { ...row(`model-${value}`, 11, value), model: `model-${value}` };
      });
    const request: FocusedOverviewRequest = {
      ...overviewRequest,
      includeAdvanced: false,
      query: { ...overviewRequest.query, range: { from: null, to: null } },
    };

    const aggregated = projectFocusedOverview(modelRows(20), support, request).timeline;
    const other = aggregated?.series.find(({ label }) => label === 'Other');
    if (!other) {
      throw new Error('Twenty models must exceed the timeline series bound');
    }
    // The tail is ranked by cost: the nine cheapest models fall out of the top 11.
    expect(other.memberKeys).toHaveLength(9);
    expect(other.memberSummaries).toHaveLength(9);
    expect(other.memberSummaries?.map(({ label }) => label)).toEqual(other.memberKeys ?? []);
    expect(other.memberSummaries?.[0]).toEqual({ label: 'model-9', sessions: 1, total: 9 });
    expect(other.memberSummaries?.at(-1)).toEqual({ label: 'model-1', sessions: 1, total: 1 });
    expect(other.total).toBe(45);

    const wide = projectFocusedOverview(modelRows(40), support, request).timeline;
    const wideOther = wide?.series.find(({ label }) => label === 'Other');
    expect(wideOther?.memberKeys).toHaveLength(29);
    // Bounded even though the tail is far longer: a store with hundreds of
    // categories must not push hundreds of records over the wire.
    expect(wideOther?.memberSummaries).toHaveLength(10);
    expect(wideOther?.memberSummaries?.map(({ label }) => label)).toEqual(wideOther?.memberKeys?.slice(0, 10) ?? []);

    const narrow = projectFocusedOverview(modelRows(5), support, request).timeline;
    expect(narrow?.series.some(({ label }) => label === 'Other')).toBe(false);
    expect(narrow?.series.every(({ memberSummaries }) => memberSummaries === undefined)).toBe(true);
  });

  test('uses stable machine IDs for filters and timeline keys when labels collide', () => {
    const machineRows = [
      {
        ...rows[0]!,
        source: {
          ...rows[0]!.source!,
          machineId: 'machine-a',
          machineLabel: 'Shared machine',
        },
      },
      {
        ...rows[1]!,
        source: {
          ...rows[1]!.source!,
          machineId: 'machine-b',
          machineLabel: 'Shared machine',
        },
      },
    ];
    const request: FocusedOverviewRequest = {
      ...overviewRequest,
      includeAdvanced: false,
      query: { ...overviewRequest.query, range: { from: null, to: null } },
      timeline: { dimension: 'machine', granularity: 'day' },
    };

    const unfiltered = projectFocusedOverview(machineRows, support, request);
    expect(unfiltered.timeline?.series.map(({ key, label, sessions }) => ({ key, label, sessions }))).toEqual([
      { key: 'machine-b', label: 'Shared machine', sessions: 1 },
      { key: 'machine-a', label: 'Shared machine', sessions: 1 },
    ]);

    const filtered = projectFocusedOverview(machineRows, support, {
      ...request,
      query: {
        ...request.query,
        filters: { ...request.query.filters, machine: ['machine-b'] },
      },
    });
    expect(filtered.summary.sessionCount).toBe(1);
    expect(filtered.timeline?.series.map(({ key }) => key)).toEqual(['machine-b']);
  });

  test('uses campaign aggregates for session records while preserving day records', () => {
    const campaignRoot = {
      ...row('record-campaign-root', 2, 5),
      durationMs: 7_200_000,
      source: {
        harnessKey: 'codex',
        machineId: 'machine-a',
        machineLabel: 'Machine A',
        rootSourceSessionId: 'record-campaign-root',
        sourceSessionId: 'record-campaign-root',
      },
    };
    const campaignChild = {
      ...row('record-campaign-child', 3, 7),
      durationMs: 15_000_000,
      source: {
        harnessKey: 'codex',
        machineId: 'machine-a',
        machineLabel: 'Machine A',
        parentSourceSessionId: 'record-campaign-root',
        rootSourceSessionId: 'record-campaign-root',
        sourceSessionId: 'record-campaign-child',
      },
    };
    const standalone = {
      ...row('record-standalone', 4, 10),
      durationMs: 3_600_000,
    };

    const lastLocalDay = new Date(standalone.activeDate!);
    lastLocalDay.setHours(0, 0, 0, 0);
    const result = projectFocusedOverview([campaignRoot, campaignChild, standalone], support, overviewRequest);

    expect(result.view.records?.topCost).toMatchObject({
      costApprox: 12,
      kind: 'campaign',
      label: 'record-campaign-root',
      sessionCount: 2,
    });
    expect(result.view.records?.longest).toMatchObject({
      durationMs: 7_200_000,
      kind: 'campaign',
      label: 'record-campaign-root',
      row: { name: 'record-campaign-root' },
    });
    expect(result.view.records?.busiest).toEqual({
      cost: 10,
      date: lastLocalDay.toISOString(),
      sessions: 1,
    });
    expect(result.view.records?.streak).toBe(3);
    expect(result.view.records?.streakEnd).toBe(lastLocalDay.toISOString());

    // The item's row is the campaign aggregate the Sessions page serves, not the
    // campaign root, so the drawer it opens cannot disagree with the row.
    const campaignItem = result.view.topSessions.find((item) => item.kind === 'campaign');
    if (!campaignItem) {
      throw new Error('Expected the Overview fixture to include a campaign item');
    }
    expect(campaignItem.row).toMatchObject({
      // machineId:harnessKey:rootSourceSessionId — campaign identity is machine-scoped.
      campaignKey: 'machine-a:codex:record-campaign-root',
      campaignTotalCount: 2,
      campaignVisibleCount: 2,
      costApprox: 12,
      // The display row keeps the root's identity, so the drawer still analyses the root.
      rowId: sessionRowIdentity(campaignRoot),
    });
    expect(campaignItem.row.costApprox).toBe(campaignItem.costApprox);
    expect(result.view.records?.longest?.row).toMatchObject({
      // machineId:harnessKey:rootSourceSessionId — campaign identity is machine-scoped.
      campaignKey: 'machine-a:codex:record-campaign-root',
      campaignTotalCount: 2,
      campaignVisibleCount: 2,
    });
    expect(parseFocusedReportQueryResult('overview', JSON.parse(JSON.stringify(result)), overviewRequest)).toEqual(
      result,
    );
  });

  test('keeps the same campaign observed on two machines as two Overview items', () => {
    // Machine identity is part of the storage primary key while collector session ids are not
    // machine-scoped, so the same logical campaign can arrive from two machines with identical
    // source session ids. Campaign identity and row identity must both stay machine-scoped.
    const machineCampaign = (machineId: string, label: string, rootCost: number, childCost: number) => [
      {
        ...row(`${machineId}-root`, 2, rootCost),
        sessionLabel: label,
        source: {
          harnessKey: 'codex',
          machineId,
          machineLabel: machineId,
          rootSourceSessionId: 'shared-root',
          sourceSessionId: 'shared-root',
        },
      },
      {
        ...row(`${machineId}-child`, 3, childCost),
        sessionLabel: `${label} child`,
        source: {
          harnessKey: 'codex',
          machineId,
          machineLabel: machineId,
          parentSourceSessionId: 'shared-root',
          rootSourceSessionId: 'shared-root',
          sourceSessionId: 'shared-child',
        },
      },
    ];

    const result = projectFocusedOverview(
      [
        ...machineCampaign('machine-a', 'Shared campaign', 5, 7),
        ...machineCampaign('machine-b', 'Shared campaign', 11, 13),
      ],
      support,
      overviewRequest,
    );
    const campaignItems = result.view.topSessions.filter((item) => item.kind === 'campaign');

    expect(campaignItems.map((item) => item.row.campaignKey).sort()).toEqual([
      'machine-a:codex:shared-root',
      'machine-b:codex:shared-root',
    ]);
    // Two campaigns of two, not one campaign of four. Different totals prove that neither
    // machine can reuse or absorb the other machine's aggregate through a key collision.
    expect(Object.fromEntries(campaignItems.map((item) => [item.row.campaignKey, item.sessionCount]))).toEqual({
      'machine-a:codex:shared-root': 2,
      'machine-b:codex:shared-root': 2,
    });
    expect(Object.fromEntries(campaignItems.map((item) => [item.row.campaignKey, item.costApprox]))).toEqual({
      'machine-a:codex:shared-root': 12,
      'machine-b:codex:shared-root': 24,
    });
    expect(new Set(campaignItems.map((item) => item.row.rowId)).size).toBe(2);
    expect(result.summary.sessionCount).toBe(4);
  });

  test('preserves known API-value subtotals and completeness for top sessions and campaigns', () => {
    const campaignRoot = {
      ...row('campaign-root', 2, 5),
      source: {
        harnessKey: 'codex',
        machineId: 'machine-a',
        machineLabel: 'Machine A',
        rootSourceSessionId: 'campaign-root',
        sourceSessionId: 'campaign-root',
      },
    };
    const campaignChild = {
      ...row('campaign-child', 3, 7),
      costKnown: false,
      source: {
        harnessKey: 'codex',
        machineId: 'machine-a',
        machineLabel: 'Machine A',
        parentSourceSessionId: 'campaign-root',
        rootSourceSessionId: 'campaign-root',
        sourceSessionId: 'campaign-child',
      },
    };
    const partialSession = { ...row('partial-session', 4, 10), costKnown: false };

    const result = projectFocusedOverview([campaignRoot, campaignChild, partialSession], support, overviewRequest);

    expect(
      result.view.topSessions.map(({ costApprox, costKnown, kind, label }) => ({
        costApprox,
        costKnown,
        kind,
        label,
      })),
    ).toEqual([
      { costApprox: 12, costKnown: false, kind: 'campaign', label: 'campaign-root' },
      { costApprox: 10, costKnown: false, kind: 'campaign', label: 'partial-session' },
    ]);
    expect(result.view.sessionShape).toBeNull();
    expect(result.view.advancedSummary?.hasSessionShape).toBe(false);
  });

  test('shows the smallest of several labels sharing one timeline key and says so', () => {
    const request: FocusedOverviewRequest = {
      includeAdvanced: false,
      query: { ...overviewRequest.query, range: { from: null, to: null } },
      timeline: { dimension: 'project', granularity: 'day' },
    };
    const projectTimeline = (sourceRows: SerializedRow[]) =>
      projectFocusedOverview(sourceRows, support, request).timeline;
    // "notes" and "Notes" normalize to one project key; the lowercase label is seen first.
    const fixtures = {
      differentDays: [row('lower', 1, 2, 'notes'), row('upper', 2, 3, 'Notes'), row('other', 3, 1, 'ai-usage')],
      sameDay: [row('lower', 1, 2, 'notes'), row('upper', 1, 3, 'Notes'), row('other', 3, 1, 'ai-usage')],
    };

    for (const sourceRows of Object.values(fixtures)) {
      const series = projectTimeline(sourceRows)?.series ?? [];

      expect(series).toHaveLength(2);
      expect(series.find(({ label }) => label === 'Notes')).toMatchObject({
        label: 'Notes',
        labelConflict: true,
        sessions: 2,
        total: 5,
      });
      expect(series.find(({ label }) => label === 'ai-usage')).not.toHaveProperty('labelConflict');
    }

    const result = projectFocusedOverview(fixtures.sameDay, support, request);
    expect(parseFocusedReportQueryResult('overview', JSON.parse(JSON.stringify(result)), request)).toEqual(result);
    const unflagged = JSON.parse(JSON.stringify(result));
    unflagged.timeline.series[0].labelConflict = false;
    expect(() => parseFocusedReportQueryResult('overview', unflagged, request)).toThrow(
      'overview timeline series.labelConflict must be true when present',
    );
  });

  test('totals exactly the requested local days at week and month granularity', () => {
    const localRow = (index: number, month: number, day: number, project: string): SerializedRow => {
      const activeDate = new Date(2026, month - 1, day, 12).toISOString();
      return {
        ...row(`range-${index}`, 1, index + 1, project),
        activeDate,
        date: activeDate,
        endDate: activeDate,
        harness: index % 2 === 0 ? 'Claude Code' : 'Codex',
      };
    };
    const localRange = (from: [number, number], to: [number, number]) => ({
      from: new Date(2026, from[0] - 1, from[1]).toISOString(),
      to: new Date(2026, to[0] - 1, to[1], 23, 59, 59, 999).toISOString(),
    });
    const dayOf = (sourceRow: SerializedRow) => new Date(sourceRow.activeDate ?? '').getTime();
    const overview = (
      sourceRows: SerializedRow[],
      range: { from: string | null; to: string | null },
      timeline: FocusedOverviewRequest['timeline'],
    ) =>
      projectFocusedOverview(sourceRows, support, {
        includeAdvanced: false,
        query: { ...overviewRequest.query, range },
        timeline,
      });

    // Monday 6 July to Sunday 19 July 2026, one session and one project per day: 14 keys fold into Other.
    const weekRows = Array.from({ length: 14 }, (_, index) =>
      localRow(index, 7, 6 + index, `project${String(index).padStart(2, '0')}`),
    );
    const weekRange = localRange([7, 8], [7, 14]);
    const week = overview(weekRows, weekRange, { dimension: 'project', granularity: 'week' });
    const weekTotals = week.timeline?.rangeTotals;
    const inWeekRange = weekRows.filter(
      (sourceRow) => dayOf(sourceRow) >= Date.parse(weekRange.from) && dayOf(sourceRow) <= Date.parse(weekRange.to),
    );

    expect(inWeekRange).toHaveLength(7);
    expect(weekTotals).toMatchObject({
      firstDay: '2026-07-08',
      lastDay: '2026-07-14',
      sessions: week.summary.sessionCount,
      total: week.summary.totalCost,
      unclassified: null,
    });
    expect(weekTotals?.priceMeasurement).toEqual(week.summary.priceMeasurement);
    expect(week.summary.sessionCount).toBe(7);
    const otherSeries = week.timeline?.series.find(({ memberKeys }) => memberKeys !== undefined);
    expect(otherSeries).toBeDefined();
    for (const series of week.timeline?.series ?? []) {
      const memberKeys = new Set(series.memberKeys ?? [series.key]);
      const expected = inWeekRange.filter((sourceRow) => memberKeys.has(sourceRow.project));
      const entry = weekTotals?.byKey[series.key];
      expect(entry?.sessions ?? 0).toBe(expected.length);
      expect(entry?.cost ?? 0).toBe(expected.reduce((sum, sourceRow) => sum + sourceRow.costApprox, 0));
    }
    expect(Object.keys(weekTotals?.byKey ?? {}).every((key) => week.timeline?.series.some((s) => s.key === key))).toBe(
      true,
    );

    // 25 June to 5 July 2026 across the month boundary; the range covers part of both month buckets.
    const monthRows = Array.from({ length: 11 }, (_, index) =>
      index < 6 ? localRow(index, 6, 25 + index, 'ai-usage') : localRow(index, 7, index - 5, 'ai-usage'),
    );
    const monthRange = localRange([6, 28], [7, 2]);
    const monthly = overview(monthRows, monthRange, { dimension: 'harness', granularity: 'month' });

    expect(monthly.timeline?.buckets).toHaveLength(2);
    expect(monthly.summary.sessionCount).toBe(5);
    expect(monthly.timeline?.rangeTotals).toMatchObject({
      firstDay: '2026-06-28',
      lastDay: '2026-07-02',
      sessions: 5,
      total: monthly.summary.totalCost,
    });
    expect(monthly.timeline?.rangeTotals?.priceMeasurement).toEqual(monthly.summary.priceMeasurement);

    // An open side ends at the activity extent, never before the closed side.
    const weekTimeline = { dimension: 'project', granularity: 'week' } as const;
    expect(
      overview(weekRows, { from: null, to: localRange([7, 6], [7, 10]).to }, weekTimeline).timeline?.rangeTotals,
    ).toMatchObject({ firstDay: '2026-07-06', lastDay: '2026-07-10', sessions: 5 });
    expect(
      overview(weekRows, { from: localRange([8, 3], [8, 3]).from, to: null }, weekTimeline).timeline?.rangeTotals,
    ).toMatchObject({ byKey: {}, firstDay: '2026-08-03', lastDay: '2026-08-03', sessions: 0, total: 0 });

    // No range bound, or a bound that is not a local-day boundary, gets no range totals.
    expect(
      overview(weekRows, { from: null, to: null }, { dimension: 'project', granularity: 'week' }).timeline,
    ).toMatchObject({ rangeTotals: null });
    expect(
      overview(weekRows, { from: '2026-04-14T12:00:00.000Z', to: null }, { dimension: 'project', granularity: 'week' })
        .timeline,
    ).toMatchObject({ rangeTotals: null });

    // The strict result parser accepts the totals and rejects inverted days or an unknown series key.
    const weekRequest: FocusedOverviewRequest = {
      includeAdvanced: false,
      query: { ...overviewRequest.query, range: weekRange },
      timeline: { dimension: 'project', granularity: 'week' },
    };
    const serialized = () => JSON.parse(JSON.stringify(week));
    expect(parseFocusedReportQueryResult('overview', serialized(), weekRequest)).toEqual(week);
    const inverted = serialized();
    inverted.timeline.rangeTotals.firstDay = '2026-07-15';
    expect(() => parseFocusedReportQueryResult('overview', inverted, weekRequest)).toThrow(
      'overview timeline.rangeTotals days are out of order',
    );
    const unknownKey = serialized();
    const [firstEntry] = Object.values(unknownKey.timeline.rangeTotals.byKey);
    unknownKey.timeline.rangeTotals.byKey.unknown = firstEntry;
    expect(() => parseFocusedReportQueryResult('overview', unknownKey, weekRequest)).toThrow(
      'overview timeline.rangeTotals contains an unknown series key',
    );
  });

  test('keeps partial known subtotals aligned between an identical summary and timeline range', () => {
    const partialSegmentedRow: SerializedRow = {
      ...row('partial-segmented', 3, 2),
      costKnown: false,
      freshTokens: 18,
      modelSegments: [
        {
          costApprox: 2,
          costKnown: true,
          model: 'gpt-5.4',
          tokCr: 1,
          tokCw: 2,
          tokIn: 3,
          tokOut: 4,
        },
        {
          costApprox: 0,
          costKnown: false,
          model: 'unpriced-model',
          tokCr: 5,
          tokCw: 5,
          tokIn: 6,
          tokOut: 7,
        },
      ],
    };
    const exactRangeRequest: FocusedOverviewRequest = {
      ...overviewRequest,
      query: { ...overviewRequest.query, range: { from: null, to: null } },
    };

    const result = projectFocusedOverview([row('measured', 2, 4), partialSegmentedRow], support, exactRangeRequest);

    expect(result.summary.totalCost).toBe(6);
    expect(result.summary.priceMeasurement).toEqual({
      knownCost: 6,
      state: 'partially measured',
      unpricedFreshTokens: 18,
    });
    expect(result.timeline?.grandTotal).toBe(result.summary.totalCost);
    expect(result.timeline?.priceMeasurement).toEqual(result.summary.priceMeasurement);
    expect(result.timeline?.series.find(({ key }) => key === 'unpriced-model')?.priceMeasurement).toEqual({
      knownCost: 0,
      state: 'partially measured',
      unpricedFreshTokens: 18,
    });
  });

  test('excludes partial API-value lower bounds from exact session-shape analysis', () => {
    const partialRows = [1, 2, 3].map((day) => ({
      ...row(`partial-${day}`, day, day),
      costKnown: false,
    }));
    const request: FocusedOverviewRequest = {
      ...overviewRequest,
      query: { ...overviewRequest.query, range: { from: null, to: null } },
    };

    const result = projectFocusedOverview(partialRows, support, request);

    expect(result.view.sessionShape).toBeNull();
    expect(result.view.advancedSummary?.hasSessionShape).toBe(false);
    expect(result.view.advancedSummary?.summary).toBe('Weekly/hourly activity · 3 sessions');
  });

  test('keeps projected session-shape outliers within the transport bound', () => {
    const outlierRows = [100, 80, 60, 40, 20, 10, 1, 2, 3, 4, 5, 6].map((cost, index) =>
      row(`outlier-${index + 1}`, index + 1, cost),
    );
    const request: FocusedOverviewRequest = {
      ...overviewRequest,
      query: { ...overviewRequest.query, range: { from: null, to: null } },
    };

    const result = projectFocusedOverview(outlierRows, support, request);

    expect(result.view.sessionShape?.outliers.length).toBeLessThanOrEqual(6);
    expect(() => parseFocusedReportQueryResult('overview', JSON.parse(JSON.stringify(result)), request)).not.toThrow();
  });

  test('rejects incoherent API price measurements at the focused transport boundary', () => {
    const partialResult = projectFocusedOverview(rows, support, overviewRequest);
    const zeroResult = projectFocusedOverview([], support, overviewRequest);
    const invalidResults = [
      {
        expectedMessage: 'unpriced volume is inconsistent',
        result: {
          ...partialResult,
          summary: {
            ...partialResult.summary,
            priceMeasurement: {
              ...partialResult.summary.priceMeasurement,
              state: 'measured' as const,
              unpricedFreshTokens: 1,
            },
          },
        },
      },
      {
        expectedMessage: 'zero state is inconsistent',
        result: {
          ...zeroResult,
          summary: {
            ...zeroResult.summary,
            priceMeasurement: {
              ...zeroResult.summary.priceMeasurement,
              state: 'measured' as const,
            },
          },
        },
      },
    ];

    for (const { expectedMessage, result } of invalidResults) {
      expect(() => parseFocusedReportQueryResult('overview', result, overviewRequest)).toThrow(expectedMessage);
    }
  });

  test('strictly validates Overview date domains and preserves an explicit empty domain', () => {
    const result = projectFocusedOverview(rows, support, overviewRequest);
    const invalidDateDomains = [
      undefined,
      { first: result.dateDomain?.first },
      { first: '2026-07-01T10:00:00Z', last: '2026-07-04T10:00:00.000Z' },
      { first: '2026-07-05T10:00:00.000Z', last: '2026-07-04T10:00:00.000Z' },
      { first: '2026-07-01T10:00:00.000Z', last: '2026-07-04T10:00:00.000Z', unexpected: true },
    ];

    for (const dateDomain of invalidDateDomains) {
      expect(() => parseFocusedReportQueryResult('overview', { ...result, dateDomain }, overviewRequest)).toThrow();
    }

    const undatedRows = rows.map((sourceRow) => ({ ...sourceRow, activeDate: null, date: null, endDate: null }));
    const undatedRequest: FocusedOverviewRequest = {
      ...overviewRequest,
      query: { ...overviewRequest.query, range: { from: null, to: null } },
    };
    const undatedResult = projectFocusedOverview(undatedRows, support, undatedRequest);

    expect(undatedResult.dateDomain).toBeNull();
    expect(undatedResult.timeline).toBeNull();
    expect(
      parseFocusedReportQueryResult('overview', JSON.parse(JSON.stringify(undatedResult)), undatedRequest),
    ).toEqual(undatedResult);
  });

  test('rejects malformed nested Overview timeline data at the transport boundary', () => {
    const result = projectFocusedOverview(rows, support, overviewRequest);
    const timeline = result.timeline;
    if (timeline === null || timeline.series[0] === undefined || timeline.buckets[0] === undefined) {
      throw new Error('The strict timeline fixture must include a bucket and series');
    }

    expect(parseFocusedReportQueryResult('overview', JSON.parse(JSON.stringify(result)), overviewRequest)).toEqual(
      result,
    );

    expect(() =>
      parseFocusedReportQueryResult('overview', { ...result, timeline: 'not-a-timeline' }, overviewRequest),
    ).toThrow('timeline');
    const invalidTimelines = [
      { ...timeline, grandTokens: -1 },
      { ...timeline, maxBucketTokens: 0.5 },
      { ...timeline, series: [{ ...timeline.series[0], tokens: -1 }, ...timeline.series.slice(1)] },
      {
        ...timeline,
        buckets: [{ ...timeline.buckets[0], tokens: Number.MAX_SAFE_INTEGER + 1 }, ...timeline.buckets.slice(1)],
      },
    ];
    for (const invalidTimeline of invalidTimelines) {
      expect(() =>
        parseFocusedReportQueryResult('overview', { ...result, timeline: invalidTimeline }, overviewRequest),
      ).toThrow('non-negative safe integer');
    }
  });

  test('rejects malformed nested Overview presentation data at the transport boundary', () => {
    const result = projectFocusedOverview(rows, support, overviewRequest);
    const firstSession = result.view.topSessions[0];
    if (!firstSession) {
      throw new Error('The Overview fixture must include a top session');
    }

    expect(() =>
      parseFocusedReportQueryResult(
        'overview',
        {
          ...result,
          view: {
            ...result.view,
            topSessions: [{ ...firstSession, row: { ...firstSession.row, unexpected: true } }],
          },
        },
        overviewRequest,
      ),
    ).toThrow('invalid serialized usage row');
    expect(() =>
      parseFocusedReportQueryResult(
        'overview',
        { ...result, view: { ...result.view, punchcard: { cells: [], maxSessions: 1 } } },
        overviewRequest,
      ),
    ).toThrow('seven days');
    expect(() =>
      parseFocusedReportQueryResult(
        'overview',
        {
          ...result,
          view: {
            ...result.view,
            advancedSummary: result.view.advancedSummary
              ? { ...result.view.advancedSummary, hasPunchcard: false }
              : null,
          },
        },
        overviewRequest,
      ),
    ).toThrow('flags');
  });

  test('requires the exact executive shape at the focused transport boundary', () => {
    const result = projectFocusedOverview(rows, support, overviewRequest);
    const { executive: _executive, ...viewWithoutExecutive } = result.view;

    expect(() =>
      parseFocusedReportQueryResult('overview', { ...result, view: viewWithoutExecutive }, overviewRequest),
    ).toThrow('unknown or missing');
    expect(() =>
      parseFocusedReportQueryResult(
        'overview',
        {
          ...result,
          view: { ...result.view, executive: { ...result.view.executive, unexpected: true } },
        },
        overviewRequest,
      ),
    ).toThrow('unknown or missing');
  });

  test('rejects unbounded, empty, or duplicate executive keys', () => {
    const result = projectFocusedOverview(rows, support, overviewRequest);
    const first = result.view.executive.harnesses[0];
    if (!first) {
      throw new Error('The executive fixture must include a harness group');
    }
    const sixGroups = Array.from({ length: 6 }, (_, index) => ({ ...first, key: `harness-${index}` }));

    expect(() =>
      parseFocusedReportQueryResult(
        'overview',
        {
          ...result,
          view: {
            ...result.view,
            executive: { ...result.view.executive, harnesses: sixGroups },
          },
        },
        overviewRequest,
      ),
    ).toThrow('at most 5');
    expect(() =>
      parseFocusedReportQueryResult(
        'overview',
        {
          ...result,
          view: {
            ...result.view,
            executive: { ...result.view.executive, harnesses: [first, { ...first }] },
          },
        },
        overviewRequest,
      ),
    ).toThrow('unique');
    expect(() =>
      parseFocusedReportQueryResult(
        'overview',
        {
          ...result,
          view: {
            ...result.view,
            executive: { ...result.view.executive, harnesses: [{ ...first, key: ' ' }] },
          },
        },
        overviewRequest,
      ),
    ).toThrow('non-empty');
  });

  test('rejects invalid executive values and price measurements', () => {
    const result = projectFocusedOverview(rows, support, overviewRequest);
    const first = result.view.executive.harnesses[0];
    if (!first) {
      throw new Error('The executive fixture must include a harness group');
    }
    const withHarness = (harness: Record<string, unknown>) => ({
      ...result,
      view: {
        ...result.view,
        executive: { ...result.view.executive, harnesses: [harness] },
      },
    });

    expect(() =>
      parseFocusedReportQueryResult('overview', withHarness({ ...first, sessions: -1 }), overviewRequest),
    ).toThrow('non-negative safe integer');
    expect(() =>
      parseFocusedReportQueryResult('overview', withHarness({ ...first, processedTokens: -1 }), overviewRequest),
    ).toThrow('finite number');
    expect(() =>
      parseFocusedReportQueryResult('overview', withHarness({ ...first, total: -1 }), overviewRequest),
    ).toThrow('finite number');
    expect(() =>
      parseFocusedReportQueryResult(
        'overview',
        withHarness({
          ...first,
          priceMeasurement: { ...first.priceMeasurement, knownCost: first.total + 1 },
        }),
        overviewRequest,
      ),
    ).toThrow('match its aggregate cost');
    expect(() =>
      parseFocusedReportQueryResult('overview', withHarness({ ...first, unexpected: true }), overviewRequest),
    ).toThrow('unknown or missing');
  });

  test('drops retired attribution from previously published served support', () => {
    const parsed = parseFocusedReportSupport({
      ...support,
      datasets: { cursorCommitAttribution: [{ commitHash: 'old' }], retained: { ok: true } },
      facets: { cursor: { commitAttribution: [{ commitHash: 'old' }] }, retained: { ok: true } },
    });
    expect(parsed.datasets).toStrictEqual({ retained: { ok: true } });
    expect(parsed.facets).toStrictEqual({ retained: { ok: true } });
    expect(parsed.analytics).toEqual(support.analytics);
  });

  test('projects breakdown groups with project-editor context', () => {
    const result = projectFocusedBreakdown(rows, support, { query: overviewRequest.query });

    expect(result.groups.projects.map(({ key }) => key)).toEqual(['ai usage', 'side']);
    expect(result.groups.projects.map(({ label }) => label)).toEqual(['ai-usage', 'side']);
    expect(result.groups.models.reduce((sum, group) => sum + group.sessions, 0)).toBe(3);
    expect(result.context.projectGroupConfigs).toEqual(support.projectGroupConfigs);
    expect(result.context.warnings).toEqual(support.warnings);
    expect(
      parseFocusedReportQueryResult('breakdown', JSON.parse(JSON.stringify(result)), { query: overviewRequest.query }),
    ).toEqual(result);
  });

  test('projects each exact harness-provider pair without losing or duplicating totals', () => {
    const jointRows: SerializedRow[] = [
      { ...row('codex-codex', 1, 1), harness: 'Codex', provider: 'Codex API' },
      { ...row('codex-anthropic', 2, 2), harness: 'Codex', provider: 'Anthropic' },
      { ...row('claude-anthropic', 3, 3), harness: 'Claude Code', provider: 'Anthropic' },
    ];
    const result = projectFocusedBreakdown(jointRows, support, {
      query: { ...overviewRequest.query, range: { from: null, to: null } },
    });
    const pairs = result.groups.harnessProviders;

    expect(pairs.map(({ harness, provider, sessions }) => ({ harness, provider, sessions }))).toEqual([
      { harness: 'Claude Code', provider: 'Anthropic', sessions: 1 },
      { harness: 'Codex', provider: 'Anthropic', sessions: 1 },
      { harness: 'Codex', provider: 'Codex API', sessions: 1 },
    ]);
    expect(
      pairs
        .filter(({ harness }) => harness === 'Codex')
        .map(({ provider }) => provider)
        .sort(),
    ).toEqual(['Anthropic', 'Codex API']);
    expect(
      pairs
        .filter(({ provider }) => provider === 'Anthropic')
        .map(({ harness }) => harness)
        .sort(),
    ).toEqual(['Claude Code', 'Codex']);
    expect(
      pairs.reduce(
        (totals, group) => ({
          cache: totals.cache + group.cache,
          costSum: totals.costSum + group.costSum,
          fresh: totals.fresh + group.fresh,
          inp: totals.inp + group.inp,
          sessions: totals.sessions + group.sessions,
          tools: totals.tools + group.tools,
          turns: totals.turns + group.turns,
        }),
        { cache: 0, costSum: 0, fresh: 0, inp: 0, sessions: 0, tools: 0, turns: 0 },
      ),
    ).toEqual({ cache: 6, costSum: 6, fresh: 18, inp: 6, sessions: 3, tools: 6, turns: 6 });
  });

  test('preserves complete, partial, absent, and measured-zero project line coverage', () => {
    const lineRows: SerializedRow[] = [
      { ...row('complete-a', 2, 1, 'complete'), linesAdded: 3, linesDeleted: 1 },
      { ...row('complete-b', 3, 1, 'complete'), linesAdded: 0, linesDeleted: 2 },
      { ...row('partial-a', 2, 1, 'partial'), linesAdded: 4, linesDeleted: 1 },
      { ...row('partial-b', 3, 1, 'partial'), linesAdded: null, linesDeleted: 2 },
      { ...row('unmeasured', 2, 1, 'unmeasured'), linesAdded: null, linesDeleted: null },
      { ...row('measured-zero', 2, 1, 'measured-zero'), linesAdded: 0, linesDeleted: 0 },
    ];

    const result = projectFocusedBreakdown(lineRows, support, { query: overviewRequest.query });
    const lineGroups = Object.fromEntries(
      result.groups.projects.map(({ key, lineMeasurement, linesAdded, linesDeleted }) => [
        key,
        { lineMeasurement, linesAdded, linesDeleted },
      ]),
    );

    expect(lineGroups).toEqual({
      complete: {
        lineMeasurement: { measuredSessions: 2, totalSessions: 2 },
        linesAdded: 3,
        linesDeleted: 3,
      },
      'measured zero': {
        lineMeasurement: { measuredSessions: 1, totalSessions: 1 },
        linesAdded: 0,
        linesDeleted: 0,
      },
      partial: {
        lineMeasurement: { measuredSessions: 1, totalSessions: 2 },
        linesAdded: 4,
        linesDeleted: 1,
      },
      unmeasured: {
        lineMeasurement: { measuredSessions: 0, totalSessions: 1 },
        linesAdded: 0,
        linesDeleted: 0,
      },
    });
    expect(
      parseFocusedReportQueryResult('breakdown', JSON.parse(JSON.stringify(result)), {
        query: overviewRequest.query,
      }),
    ).toEqual(result);
  });

  test('uses source model segments for model filters, timelines, and breakdowns', () => {
    const mixedModelRow: SerializedRow = {
      ...row('mixed-model', 5, 3),
      costApprox: 3,
      freshTokens: 30,
      model: 'gpt-5.4',
      models: ['gpt-5.4', 'claude-sonnet-4-6'],
      modelSegments: [
        {
          costApprox: 2,
          costKnown: true,
          model: 'gpt-5.4',
          tokCr: 0,
          tokCw: 0,
          tokIn: 10,
          tokOut: 0,
        },
        {
          costApprox: 1,
          costKnown: true,
          model: 'claude-sonnet-4-6',
          tokCr: 0,
          tokCw: 0,
          tokIn: 0,
          tokOut: 20,
        },
      ],
      tokCr: 0,
      tokCw: 0,
      tokIn: 10,
      tokOut: 20,
      tokenTotal: 30,
    };
    const unboundedQuery = { ...overviewRequest.query, range: { from: null, to: null } };

    const overview = projectFocusedOverview([mixedModelRow], support, {
      ...overviewRequest,
      query: unboundedQuery,
    });
    const breakdown = projectFocusedBreakdown([mixedModelRow], support, { query: unboundedQuery });
    const filtered = projectFocusedBreakdown([mixedModelRow], support, {
      query: {
        ...unboundedQuery,
        filters: { ...unboundedQuery.filters, fields: { model: 'claude-sonnet-4-6' } },
      },
    });

    expect(
      overview.timeline?.series.map(({ key, sessions, tokens, total }) => ({ key, sessions, tokens, total })),
    ).toEqual([
      { key: 'gpt-5.4', sessions: 1, tokens: 10, total: 2 },
      { key: 'claude-sonnet-4-6', sessions: 0, tokens: 20, total: 1 },
    ]);
    expect(overview.timeline?.grandSessions).toBe(1);
    expect(overview.timeline?.grandTokens).toBe(30);
    expect(
      breakdown.groups.models.map(({ costSum, fresh, inp, key, sessions }) => ({
        costSum,
        fresh,
        inp,
        key,
        sessions,
      })),
    ).toEqual([
      { costSum: 2, fresh: 10, inp: 10, key: 'gpt-5.4', sessions: 1 },
      { costSum: 1, fresh: 20, inp: 0, key: 'claude-sonnet-4-6', sessions: 1 },
    ]);
    expect(filtered.groups.harnesses[0]?.sessions).toBe(1);
  });

  test('rejects malformed nested Breakdown groups and context at the transport boundary', () => {
    const request = { query: overviewRequest.query };
    const result = projectFocusedBreakdown(rows, support, request);
    const modelGroup = result.groups.models[0];
    if (!modelGroup) {
      throw new Error('The Breakdown fixture must include a model group');
    }

    expect(() =>
      parseFocusedReportQueryResult(
        'breakdown',
        { ...result, groups: { ...result.groups, models: [{ key: 'incomplete' }] } },
        request,
      ),
    ).toThrow('unknown or missing');
    expect(() =>
      parseFocusedReportQueryResult(
        'breakdown',
        {
          ...result,
          groups: {
            ...result.groups,
            models: [{ ...modelGroup, unpriced: 0, unpricedFreshTokens: 1 }],
          },
        },
        request,
      ),
    ).toThrow();
    expect(
      parseFocusedReportQueryResult(
        'breakdown',
        { ...result, context: { ...result.context, cursorCommitAttribution: [{ commitHash: 'incomplete' }] } },
        request,
      ),
    ).toStrictEqual(result);
  });

  test('prunes large destination-only context from bootstrap support', () => {
    const analyticsGroup = projectFocusedBreakdown(rows, support, { query: overviewRequest.query }).groups.harnesses[0];
    if (!analyticsGroup) {
      throw new Error('The Breakdown fixture must include an analytics group');
    }
    const bloatedSupport: FocusedReportSupport = {
      ...support,
      analytics: { ...support.analytics, byHarness: Array.from({ length: 10_000 }, () => analyticsGroup) },
      datasets: { ...support.datasets, futureDataset: Array.from({ length: 10_000 }, (_, index) => ({ index })) },
      facets: { futureFacet: Array.from({ length: 10_000 }, (_, index) => ({ index })) },
    };
    const result = projectFocusedSupport(
      bloatedSupport,
      {
        harness: ['Claude Code', 'Codex'],
        machine: [{ label: 'Machine A', value: 'machine-a' }],
        truncated: false,
      },
      { revision: 'revision-a' },
    );

    expect(result.filterOptions.harness).toEqual(['Claude Code', 'Codex']);
    expect(result.support.datasets).toBeUndefined();
    expect(result.support.analytics.byHarness).toEqual([]);
    expect(result.support).not.toHaveProperty('facets');
    expect(result.support).not.toHaveProperty('projectGroupConfigs');
    expect(result.support).not.toHaveProperty('projectGroups');
    expect(result.support.warnings).toEqual(support.warnings);
  });

  test('carries bounded exact-revision machine freshness and accounts for entries omitted by the bootstrap budget', () => {
    const machineFreshness: FocusedMachineFreshness = {
      kind: 'available',
      machines: [
        { id: 'machine-a', label: 'Machine A', lastSeenAt: '2026-07-13T11:00:00.000Z' },
        {
          id: 'machine-too-large',
          label: 'x'.repeat(MAX_SERVED_BOOTSTRAP_BYTES),
          lastSeenAt: '2026-07-13T10:00:00.000Z',
        },
      ],
      observedAt: '2026-07-13T12:00:00.000Z',
      omittedMachines: 3,
      skippedRows: 2,
    };
    const result = projectFocusedSupport(
      { ...support, machineFreshness },
      { harness: [], machine: [], truncated: false },
      { revision: 'revision-a' },
    );
    const acceptedMachine = machineFreshness.machines[0];
    if (!acceptedMachine) {
      throw new Error('The freshness fixture must include its accepted machine');
    }

    expect(result.machineFreshness).toEqual({
      kind: 'available',
      machines: [acceptedMachine],
      observedAt: machineFreshness.observedAt,
      omittedMachines: 4,
      skippedRows: 2,
    });
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(MAX_SERVED_BOOTSTRAP_BYTES);
  });

  test('caps machine freshness at 100 entries with exact source omission accounting', () => {
    const result = projectFocusedSupport(
      {
        ...support,
        machineFreshness: {
          kind: 'available',
          machines: Array.from({ length: 101 }, (_, index) => ({
            id: `machine-${index}`,
            label: `Machine ${index}`,
            lastSeenAt: '2026-07-13T11:00:00.000Z',
          })),
          observedAt: support.generatedAt,
          omittedMachines: 3,
          skippedRows: 0,
        },
      },
      { harness: [], machine: [], truncated: false },
      { revision: 'revision-a' },
    );

    expect(result.machineFreshness.kind).toBe('available');
    if (result.machineFreshness.kind !== 'available') {
      throw new Error('The bounded freshness fixture must remain available');
    }
    expect(result.machineFreshness.machines).toHaveLength(100);
    expect(result.machineFreshness.omittedMachines).toBe(4);
  });

  test('marks freshness unavailable when the bootstrap budget cannot retain any captured machine', () => {
    const result = projectFocusedSupport(
      {
        ...support,
        machineFreshness: {
          kind: 'available',
          machines: [
            {
              id: 'machine-too-large',
              label: 'x'.repeat(MAX_SERVED_BOOTSTRAP_BYTES),
              lastSeenAt: '2026-07-13T11:00:00.000Z',
            },
          ],
          observedAt: support.generatedAt,
          omittedMachines: 2,
          skippedRows: 1,
        },
      },
      { harness: [], machine: [], truncated: false },
      { revision: 'revision-a' },
    );

    expect(result.machineFreshness).toEqual({
      kind: 'unavailable',
      observedAt: support.generatedAt,
      omittedMachines: 3,
      reason: 'bootstrap-budget',
      skippedRows: 1,
    });
  });

  test('makes absent freshness explicit and strictly validates both freshness result variants', () => {
    const request = { revision: 'revision-a' };
    const notCaptured = projectFocusedSupport(support, { harness: [], machine: [], truncated: false }, request);

    expect(notCaptured.machineFreshness).toEqual({
      kind: 'unavailable',
      observedAt: support.generatedAt,
      omittedMachines: 0,
      reason: 'not-captured',
      skippedRows: 0,
    });
    expect(parseFocusedReportQueryResult('support', JSON.parse(JSON.stringify(notCaptured)), request)).toEqual(
      notCaptured,
    );

    const available = projectFocusedSupport(
      {
        ...support,
        machineFreshness: {
          kind: 'available',
          machines: [{ id: 'machine-a', label: 'Machine A', lastSeenAt: '2026-07-13T11:00:00.000Z' }],
          observedAt: support.generatedAt,
          omittedMachines: 1,
          skippedRows: 2,
        },
      },
      { harness: [], machine: [], truncated: false },
      request,
    );
    if (available.machineFreshness.kind !== 'available') {
      throw new Error('The freshness fixture must remain available');
    }
    expect(parseFocusedReportQueryResult('support', JSON.parse(JSON.stringify(available)), request)).toEqual(available);

    const invalidFreshnessValues = [
      { ...available.machineFreshness, unexpected: true },
      { ...available.machineFreshness, observedAt: '2026-07-13T12:00:00Z' },
      { ...available.machineFreshness, observedAt: '2026-07-14T12:00:00.000Z' },
      { ...available.machineFreshness, omittedMachines: -1 },
      { ...available.machineFreshness, skippedRows: 0.5 },
      {
        ...available.machineFreshness,
        machines: [...available.machineFreshness.machines, ...available.machineFreshness.machines],
      },
      {
        kind: 'available',
        machines: [{ id: '', label: 'Machine A', lastSeenAt: support.generatedAt }],
        observedAt: support.generatedAt,
        omittedMachines: 0,
        skippedRows: 0,
      },
      {
        kind: 'available',
        machines: [{ id: 'machine-a', label: '', lastSeenAt: support.generatedAt }],
        observedAt: support.generatedAt,
        omittedMachines: 0,
        skippedRows: 0,
      },
      {
        kind: 'unavailable',
        observedAt: support.generatedAt,
        omittedMachines: 0,
        reason: 'network-error',
        skippedRows: 0,
      },
    ];
    for (const machineFreshness of invalidFreshnessValues) {
      expect(() => parseFocusedReportQueryResult('support', { ...available, machineFreshness }, request)).toThrow();
    }
  });

  test('rejects malformed nested bootstrap support at the transport boundary', () => {
    const request = { revision: 'revision-a' };
    const dateDomain = { first: '2026-07-01T10:00:00.000Z', last: '2026-07-04T10:00:00.000Z' };
    const result = projectFocusedSupport(
      support,
      {
        harness: ['Claude Code', 'Codex'],
        machine: [{ label: 'Machine A', value: 'machine-a' }],
        truncated: false,
      },
      request,
      { dateDomain },
    );
    const invalidSupportValues = [
      { ...result.support, unexpected: true },
      { ...result.support, analytics: { ...result.support.analytics, byHarness: [{ key: 'incomplete' }] } },
      { ...result.support, analytics: { ...result.support.analytics, sessionCount: -1 } },
      { ...result.support, filters: { ...result.support.filters, sort: 'unknown' } },
      { ...result.support, generatedAt: '2026-07-13T12:00:00Z' },
      { ...result.support, omittedRows: -1 },
      { ...result.support, warnings: [{ message: 1 }] },
      {
        ...result.support,
        datasets: {
          providerStatus: {
            generatedAt: result.support.generatedAt,
            providers: [],
            schemaVersion: 2,
          },
        },
      },
    ];

    expect(result.dateDomain).toEqual(dateDomain);
    expect(parseFocusedReportQueryResult('support', JSON.parse(JSON.stringify(result)), request)).toEqual(result);
    for (const invalidSupport of invalidSupportValues) {
      expect(() => parseFocusedReportQueryResult('support', { ...result, support: invalidSupport }, request)).toThrow();
    }
    const { truncation: _truncation, ...withoutTruncation } = result;
    expect(() => parseFocusedReportQueryResult('support', withoutTruncation, request)).toThrow('unknown or missing');
    expect(() =>
      parseFocusedReportQueryResult(
        'support',
        { ...result, truncation: { ...result.truncation, warningsOmitted: -1 } },
        request,
      ),
    ).toThrow('non-negative safe integer');
    const invalidDateDomains = [
      undefined,
      { first: dateDomain.first },
      { first: '2026-07-01T10:00:00Z', last: dateDomain.last },
      { first: '2026-07-05T10:00:00.000Z', last: dateDomain.last },
      { ...dateDomain, unexpected: true },
    ];
    for (const invalidDateDomain of invalidDateDomains) {
      expect(() =>
        parseFocusedReportQueryResult('support', { ...result, dateDomain: invalidDateDomain }, request),
      ).toThrow();
    }

    const emptyResult = projectFocusedSupport(support, { harness: [], machine: [], truncated: false }, request);
    expect(emptyResult.dateDomain).toBeNull();
    expect(parseFocusedReportQueryResult('support', JSON.parse(JSON.stringify(emptyResult)), request)).toEqual(
      emptyResult,
    );
  });

  test('keeps the supported 50,000-row focused projections inside frozen byte budgets', () => {
    const maximumRows = Array.from({ length: 50_000 }, (_, index) => {
      const fixtureRow = row(
        `audit-${REPORT_AUDIT_FIXTURE_SEED}-${index}`,
        (index % 28) + 1,
        (index % 1000) / 100,
        `project-${index}`,
      );
      const fixtureSource = fixtureRow.source;
      if (!fixtureSource) {
        throw new Error('The deterministic audit row must include source identity');
      }
      const { harnessKey } = fixtureSource;
      if (!harnessKey) {
        throw new Error('The deterministic audit row must include a harness key');
      }
      return {
        ...fixtureRow,
        source: {
          ...fixtureSource,
          harnessKey,
          rootSourceSessionId: `audit-root-${index}`,
          sourceSessionId: `audit-session-${index}`,
        },
      };
    });
    const maximumSupport = {
      ...support,
      analytics: { ...support.analytics, sessionCount: maximumRows.length },
    };
    const request: FocusedOverviewRequest = {
      includeAdvanced: true,
      includeCounterCoverage: true,
      query: {
        filters: { fields: {}, harness: [], machine: [], query: '' },
        range: { from: null, to: null },
        revision: 'audit-revision',
      },
      timeline: { dimension: 'harness', granularity: 'day' },
    };
    const bootstrap = projectFocusedSupport(
      maximumSupport,
      {
        harness: ['Claude Code', 'Codex'],
        machine: [{ label: 'Machine A', value: 'machine-a' }],
        truncated: false,
      },
      { revision: request.query.revision },
    );
    const overview = projectFocusedOverview(maximumRows, maximumSupport, request);
    const breakdown = projectFocusedBreakdown(maximumRows, maximumSupport, { query: request.query });
    const breakdownBytes = Buffer.byteLength(JSON.stringify(breakdown));

    expect(Buffer.byteLength(JSON.stringify(bootstrap))).toBeLessThanOrEqual(MAX_SERVED_BOOTSTRAP_BYTES);
    expect(Buffer.byteLength(JSON.stringify(overview))).toBeLessThanOrEqual(MAX_OVERVIEW_REFRESH_BYTES);
    expect(breakdownBytes).toBeGreaterThan(MAX_OVERVIEW_REFRESH_BYTES);
    expect(breakdownBytes).toBeLessThanOrEqual(MAX_BREAKDOWN_REFRESH_BYTES);
    expect(breakdown.groups.projects).toHaveLength(maximumRows.length);
    expect(overview.summary.sessionCount).toBe(maximumRows.length);
  }, 30_000);
});

describe('sessions without token counters', () => {
  const facts = (overrides: Partial<UnmeasuredSessionFacts>): UnmeasuredSessionFacts => ({
    campaignKey: 'machine-a:codex:root',
    campaignRoot: false,
    rootOwnedFork: false,
    usageUnavailable: false,
    ...overrides,
  });
  const measuredRoot = facts({ campaignRoot: true });
  const fork = facts({ rootOwnedFork: true, usageUnavailable: true });

  test('counts usage-unavailable sessions except a fork covered by a measured root of the same aggregate', () => {
    expect(unmeasuredSessionCount([measuredRoot, fork])).toBe(0);
    expect(unmeasuredSessionCount([fork])).toBe(1);
    expect(unmeasuredSessionCount([{ ...measuredRoot, usageUnavailable: true }, fork])).toBe(2);
    // A session-owned Codex child without token usage is not a candidate: it counts beside a measured root.
    expect(unmeasuredSessionCount([measuredRoot, facts({ usageUnavailable: true })])).toBe(1);
    // The measured root of another campaign covers nothing.
    expect(unmeasuredSessionCount([{ ...measuredRoot, campaignKey: 'machine-a:codex:other' }, fork])).toBe(1);
    expect(unmeasuredSessionCount([measuredRoot, { ...fork, campaignKey: null }])).toBe(1);
    expect(unmeasuredSessionCount([])).toBe(0);
  });

  const codexSource = (sourceSessionId: string, parent: string | null) => ({
    harnessKey: 'codex',
    machineId: 'machine-a',
    machineLabel: 'Machine A',
    ...(parent === null ? {} : { parentSourceSessionId: parent }),
    rootSourceSessionId: 'counter-root',
    sourceSessionId,
  });
  const withoutUsage = {
    costActual: null,
    costApprox: 0,
    freshTokens: 0,
    tokCr: 0,
    tokCw: 0,
    tokIn: 0,
    tokOut: 0,
    tokenTotal: 0,
    usageUnavailable: true,
  } as const;
  const counterRoot: SerializedRow = { ...row('counter-root', 3, 5), source: codexSource('counter-root', null) };
  /** A Codex fork whose usage its root owns: no model segments, a known zero cost, usage unavailable. */
  const rootOwnedFork: SerializedRow = {
    ...row('member-fork', 3, 0),
    ...withoutUsage,
    source: codexSource('member-fork', 'counter-root'),
  };
  /** A session-owned Codex child without token usage: the collector keeps its one zero-token model segment. */
  const sessionOwnedChild: SerializedRow = {
    ...row('member-child', 3, 0),
    ...withoutUsage,
    modelSegments: [{ costApprox: 0, costKnown: true, model: 'gpt-5.4', tokCr: 0, tokCw: 0, tokIn: 0, tokOut: 0 }],
    source: codexSource('member-child', 'counter-root'),
  };
  const promptHistory: SerializedRow = {
    ...row('prompt-history', 2, 0),
    ...withoutUsage,
    costKnown: false,
    harness: 'Claude Code',
    model: 'usage unavailable',
    source: {
      harnessKey: 'claude',
      machineId: 'machine-a',
      machineLabel: 'Machine A',
      rootSourceSessionId: 'prompt-history',
      sourceSessionId: 'prompt-history',
    },
  };
  const counterRows = [counterRoot, rootOwnedFork, sessionOwnedChild, promptHistory];
  const requestFor = (range: FocusedOverviewRequest['query']['range'], query = ''): FocusedOverviewRequest => ({
    ...overviewRequest,
    query: { ...overviewRequest.query, filters: { ...overviewRequest.query.filters, query }, range },
  });
  const allTime = { from: null, to: null };
  // July 3 only: its previous period (July 2) holds the prompt-history session alone.
  const thirdOfJuly = { from: '2026-07-03T00:00:00.000Z', to: '2026-07-03T23:59:59.999Z' };

  test('counts unmeasured sessions in the summary, the previous summary and each Overview item', () => {
    const result = projectFocusedOverview(counterRows, support, requestFor(allTime));
    expect(result.summary).toMatchObject({ sessionCount: 4, unmeasuredSessions: 2 });
    expect(result.view.topSessions).toEqual([
      expect.objectContaining({ kind: 'campaign', label: 'counter-root', sessionCount: 3, unmeasuredSessions: 1 }),
    ]);
    expect(result.view.records?.topCost).toMatchObject({ sessionCount: 3, unmeasuredSessions: 1 });

    const request = requestFor(thirdOfJuly);
    const later = projectFocusedOverview(counterRows, support, request);
    expect(later.summary).toMatchObject({ sessionCount: 3, unmeasuredSessions: 1 });
    expect(later.view.previousSummary).toMatchObject({ sessionCount: 1, unmeasuredSessions: 1 });
    expect(parseFocusedReportQueryResult('overview', JSON.parse(JSON.stringify(later)), request)).toEqual(later);
  });

  test('counts a root-owned fork whose campaign root the aggregate leaves out', () => {
    const result = projectFocusedOverview(counterRows, support, requestFor(allTime, 'member'));
    expect(result.summary).toMatchObject({ sessionCount: 2, unmeasuredSessions: 2 });
    expect(result.view.records?.longest).toMatchObject({ sessionCount: 2, unmeasuredSessions: 2 });
  });

  test('reads an empty model-segment list as segments, not as the absence a root-owned fork has', () => {
    // Plan 150's test (`json_type(..., '$.modelSegments') IS NULL`) treats only an absent key as no segments.
    // The store never holds an empty list (normalization drops it, publication refuses it); a pure input can.
    const emptySegments: SerializedRow = { ...rootOwnedFork, modelSegments: [] };
    const result = projectFocusedOverview([counterRoot, emptySegments], support, requestFor(allTime));
    expect(result.summary).toMatchObject({ sessionCount: 2, unmeasuredSessions: 1 });
    expect(projectFocusedOverview([counterRoot, rootOwnedFork], support, requestFor(allTime)).summary).toMatchObject({
      sessionCount: 2,
      unmeasuredSessions: 0,
    });
  });

  test('refuses an unmeasured count that is missing, fractional, negative or above the session count', () => {
    const request = requestFor(thirdOfJuly);
    const result = projectFocusedOverview(counterRows, support, request);
    const [item] = result.view.topSessions;
    if (!(item && result.view.previousSummary)) {
      throw new Error('The counter fixture must give a top session and a previous summary');
    }
    const parse = (value: unknown) => parseFocusedReportQueryResult('overview', value, request);
    const { unmeasuredSessions: _summaryCount, ...summaryWithoutCount } = result.summary;
    const { unmeasuredSessions: _itemCount, ...itemWithoutCount } = item;
    for (const summary of [
      summaryWithoutCount,
      { ...result.summary, unmeasuredSessions: 0.5 },
      { ...result.summary, unmeasuredSessions: -1 },
      { ...result.summary, unmeasuredSessions: result.summary.sessionCount + 1 },
    ]) {
      expect(() => parse({ ...result, summary })).toThrow('overview summary');
      expect(() => parse({ ...result, view: { ...result.view, previousSummary: summary } })).toThrow(
        'overview previous summary',
      );
    }
    for (const topSession of [
      itemWithoutCount,
      { ...item, unmeasuredSessions: 0.5 },
      { ...item, unmeasuredSessions: -1 },
      { ...item, unmeasuredSessions: item.sessionCount + 1 },
    ]) {
      expect(() => parse({ ...result, view: { ...result.view, topSessions: [topSession] } })).toThrow(
        'overview top session',
      );
    }
  });

  const unmeasuredByKey = (groups: readonly { key: string; unmeasuredSessions: number }[]) =>
    Object.fromEntries(groups.map(({ key, unmeasuredSessions }) => [key, unmeasuredSessions]));

  test('counts each report group by its own rows: a fork is covered only by its measured root in the same group', () => {
    const overview = projectFocusedOverview(counterRows, support, requestFor(allTime));
    // Codex: the root covers its fork; the session-owned child without usage counts. Claude Code: M of M.
    expect(unmeasuredByKey(overview.view.executive.harnesses)).toEqual({ 'Claude Code': 1, Codex: 1 });
    expect(unmeasuredByKey(overview.view.executive.models)).toEqual({ 'gpt-5.4': 1, 'usage unavailable': 1 });
    const breakdown = projectFocusedBreakdown(counterRows, support, { query: requestFor(allTime).query });
    expect(unmeasuredByKey(breakdown.groups.harnesses)).toEqual({ 'Claude Code': 1, Codex: 1 });
    expect(unmeasuredByKey(breakdown.groups.providers)).toEqual({ Anthropic: 1, 'Codex API': 1 });
    expect(unmeasuredByKey(breakdown.groups.harnessProviders)).toEqual({
      '["Claude Code","Anthropic"]': 1,
      '["Codex","Codex API"]': 1,
    });
    expect(unmeasuredByKey(breakdown.groups.models)).toEqual({ 'gpt-5.4': 1, 'usage unavailable': 1 });
    expect(unmeasuredByKey(breakdown.groups.projects)).toEqual({ 'ai usage': 2 });
    // The stored usage-unavailable count keeps counting the covered fork.
    expect(breakdown.groups.harnesses.find(({ key }) => key === 'Codex')).toMatchObject({
      sessions: 3,
      unmeasuredSessions: 1,
      usageUnavailable: 2,
    });

    // A range that leaves the root out: the fork has no measured root in any group and counts everywhere.
    const memberQuery = requestFor(allTime, 'member').query;
    const members = projectFocusedBreakdown(counterRows, support, { query: memberQuery });
    expect(unmeasuredByKey(members.groups.harnesses)).toEqual({ Codex: 2 });
    expect(unmeasuredByKey(members.groups.providers)).toEqual({ 'Codex API': 2 });
    expect(unmeasuredByKey(members.groups.harnessProviders)).toEqual({ '["Codex","Codex API"]': 2 });
    expect(unmeasuredByKey(members.groups.models)).toEqual({ 'gpt-5.4': 2 });
    expect(unmeasuredByKey(members.groups.projects)).toEqual({ 'ai usage': 2 });
    expect(
      unmeasuredByKey(
        projectFocusedOverview(counterRows, support, requestFor(allTime, 'member')).view.executive.harnesses,
      ),
    ).toEqual({ Codex: 2 });
    expect(
      parseFocusedReportQueryResult('breakdown', JSON.parse(JSON.stringify(members)), { query: memberQuery }),
    ).toEqual(members);
  });

  test('never covers a fork by a root in another group of the same list', () => {
    // The fork sits in another provider, model and project than its root: only the harness group holds both.
    const strayFork: SerializedRow = {
      ...rootOwnedFork,
      model: 'gpt-5.4-mini',
      project: 'side',
      provider: 'Other API',
    };
    const breakdown = projectFocusedBreakdown([counterRoot, strayFork], support, {
      query: requestFor(allTime).query,
    });
    expect(unmeasuredByKey(breakdown.groups.harnesses)).toEqual({ Codex: 0 });
    expect(unmeasuredByKey(breakdown.groups.providers)).toEqual({ 'Codex API': 0, 'Other API': 1 });
    expect(unmeasuredByKey(breakdown.groups.harnessProviders)).toEqual({
      '["Codex","Codex API"]': 0,
      '["Codex","Other API"]': 1,
    });
    expect(unmeasuredByKey(breakdown.groups.models)).toEqual({ 'gpt-5.4': 0, 'gpt-5.4-mini': 1 });
    expect(unmeasuredByKey(breakdown.groups.projects)).toEqual({ 'ai usage': 0, side: 1 });
  });

  test('sums the counts of the groups the Other remainder holds', () => {
    const group = (index: number, unmeasuredSessions: number): FocusedExecutiveGroup => ({
      key: `Harness ${index}`,
      label: `Harness ${index}`,
      priceMeasurement: apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 10 - index }),
      processedTokens: 1,
      sessions: 3,
      total: 10 - index,
      unmeasuredSessions,
    });
    const groups = buildFocusedExecutiveGroups(
      [0, 1, 2, 3, 4, 5].map((index) => group(index, index % 3)),
      true,
    );
    expect(groups.map(({ label, sessions, unmeasuredSessions }) => ({ label, sessions, unmeasuredSessions }))).toEqual([
      { label: 'Harness 0', sessions: 3, unmeasuredSessions: 0 },
      { label: 'Harness 1', sessions: 3, unmeasuredSessions: 1 },
      { label: 'Harness 2', sessions: 3, unmeasuredSessions: 2 },
      { label: 'Harness 3', sessions: 3, unmeasuredSessions: 0 },
      { label: 'Other', sessions: 6, unmeasuredSessions: 3 },
    ]);
  });

  test('refuses a group count that is missing, negative or above its sessions', () => {
    const request = requestFor(allTime);
    const overview = projectFocusedOverview(counterRows, support, request);
    const parseOverview = (harnesses: unknown) =>
      parseFocusedReportQueryResult(
        'overview',
        { ...overview, view: { ...overview.view, executive: { ...overview.view.executive, harnesses } } },
        request,
      );
    const breakdownRequest = { query: request.query };
    const breakdown = projectFocusedBreakdown(counterRows, support, breakdownRequest);
    const parseBreakdown = (groups: Readonly<Record<string, unknown>>) =>
      parseFocusedReportQueryResult(
        'breakdown',
        { ...breakdown, groups: { ...breakdown.groups, ...groups } },
        breakdownRequest,
      );
    const [harness] = overview.view.executive.harnesses;
    const [breakdownHarness] = breakdown.groups.harnesses;
    const [project] = breakdown.groups.projects;
    if (!(harness && breakdownHarness && project)) {
      throw new Error('The counter fixture must give executive, Breakdown and project groups');
    }
    const variants = <T extends { sessions: number; unmeasuredSessions: number }>(group: T) => {
      const { unmeasuredSessions: _count, ...withoutCount } = group;
      return [withoutCount, { ...group, unmeasuredSessions: -1 }, { ...group, unmeasuredSessions: group.sessions + 1 }];
    };
    for (const variant of variants(harness)) {
      expect(() => parseOverview([variant])).toThrow('overview executive.harnesses[0]');
    }
    for (const variant of variants(breakdownHarness)) {
      expect(() => parseBreakdown({ harnesses: [variant] })).toThrow('breakdown groups.harnesses[0]');
    }
    for (const variant of variants(project)) {
      expect(() => parseBreakdown({ projects: [variant] })).toThrow('breakdown groups.projects[0]');
    }
  });
});

describe('one partial-price rule for report groups', () => {
  // A Claude session known only from prompt history: no tokens, on a model without a price.
  const zeroTokenUnpriced: SerializedRow = {
    ...row('zero-token-unpriced', 2, 0, 'side'),
    costActual: null,
    costKnown: false,
    freshTokens: 0,
    model: 'usage unavailable',
    tokCr: 0,
    tokCw: 0,
    tokIn: 0,
    tokOut: 0,
    tokenTotal: 0,
    usageUnavailable: true,
  };
  // A Codex session with tokens on a model without a price: the only kind that makes a total a lower bound.
  const tokenedUnpriced: SerializedRow = {
    ...row('tokened-unpriced', 3, 0),
    costActual: null,
    costKnown: false,
    model: 'unpriced-model',
  };
  const allTime = { ...overviewRequest, query: { ...overviewRequest.query, range: { from: null, to: null } } };
  const states = (groups: readonly { key: string; priceMeasurement: { state: string } }[]) =>
    Object.fromEntries(groups.map(({ key, priceMeasurement }) => [key, priceMeasurement.state]));

  test('measures executive, Breakdown and project groups by tokens without a price, counts unchanged', () => {
    const groupRows = [row('one', 1, 1), row('two', 2, 2), zeroTokenUnpriced, tokenedUnpriced];
    const overview = projectFocusedOverview(groupRows, support, allTime);
    expect(states(overview.view.executive.harnesses)).toEqual({
      'Claude Code': 'measured',
      Codex: 'partially measured',
    });
    expect(states(overview.view.executive.models)).toEqual({
      'claude-opus-4-6': 'measured',
      'gpt-5.4': 'measured',
      'unpriced-model': 'partially measured',
      'usage unavailable': 'zero',
    });
    const breakdown = projectFocusedBreakdown(groupRows, support, { query: allTime.query });
    expect(states(breakdown.groups.harnesses)).toEqual({ 'Claude Code': 'measured', Codex: 'partially measured' });
    expect(states(breakdown.groups.providers)).toEqual({ Anthropic: 'measured', 'Codex API': 'partially measured' });
    expect(states(breakdown.groups.harnessProviders)).toEqual({
      '["Claude Code","Anthropic"]': 'measured',
      '["Codex","Codex API"]': 'partially measured',
    });
    expect(states(breakdown.groups.projects)).toEqual({ 'ai usage': 'partially measured', side: 'zero' });
    // The model groups carry the executive model groups' measurements.
    for (const model of overview.view.executive.models) {
      expect(breakdown.groups.models.find(({ key }) => key === model.key)?.priceMeasurement).toEqual(
        model.priceMeasurement,
      );
    }
    // Counts still count a session by its own model's price.
    expect(
      breakdown.groups.harnesses.map(({ costSum, key, priced, sessions, unpriced }) => ({
        costSum,
        key,
        priced,
        sessions,
        unpriced,
      })),
    ).toEqual([
      { costSum: 2, key: 'Claude Code', priced: 1, sessions: 2, unpriced: 1 },
      { costSum: 1, key: 'Codex', priced: 1, sessions: 2, unpriced: 1 },
    ]);
    expect(
      breakdown.groups.projects.map(({ cost, key, priced, sessions }) => ({ cost, key, priced, sessions })),
    ).toEqual([
      { cost: 3, key: 'ai usage', priced: 2, sessions: 3 },
      { cost: 0, key: 'side', priced: 0, sessions: 1 },
    ]);
    expect(
      parseFocusedReportQueryResult('breakdown', JSON.parse(JSON.stringify(breakdown)), { query: allTime.query }),
    ).toEqual(breakdown);
  });

  test('refuses a group measurement off its cost or partial without an unpriced session', () => {
    const request = { query: allTime.query };
    const breakdown = projectFocusedBreakdown([row('one', 1, 1), tokenedUnpriced], support, request);
    const [harness] = breakdown.groups.harnesses;
    const [project] = breakdown.groups.projects;
    if (!(harness && project)) {
      throw new Error('The fixture must give a harness and a project group');
    }
    const parse = (groups: Readonly<Record<string, unknown>>) =>
      parseFocusedReportQueryResult('breakdown', { ...breakdown, groups: { ...breakdown.groups, ...groups } }, request);
    expect(harness.priceMeasurement.state).toBe('partially measured');
    expect(() =>
      parse({ harnesses: [{ ...harness, priceMeasurement: { ...harness.priceMeasurement, knownCost: 2 } }] }),
    ).toThrow('breakdown groups.harnesses[0].priceMeasurement.knownCost must match its aggregate cost');
    expect(() => parse({ harnesses: [{ ...harness, priced: 2, unpriced: 0, unpricedFreshTokens: 0 }] })).toThrow(
      'breakdown groups.harnesses[0].priceMeasurement is partially measured without an unpriced session',
    );
    const { priceMeasurement: _harnessMeasurement, ...harnessWithout } = harness;
    expect(() => parse({ harnesses: [harnessWithout] })).toThrow('unknown or missing');
    expect(project.priceMeasurement.state).toBe('partially measured');
    expect(() =>
      parse({ projects: [{ ...project, priceMeasurement: { ...project.priceMeasurement, knownCost: 2 } }] }),
    ).toThrow('breakdown groups.projects[0].priceMeasurement.knownCost must match its aggregate cost');
    expect(() => parse({ projects: [{ ...project, priced: project.sessions }] })).toThrow(
      'breakdown groups.projects[0].priceMeasurement is partially measured without an unpriced session',
    );
  });
});
