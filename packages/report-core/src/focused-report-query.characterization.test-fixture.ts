/**
 * Inputs of the focused report characterization table (plan 148, packet C2); the recorded outcomes live
 * in `focused-report-query.characterization.test.ts`. Results are built by the module's own projections
 * from neutral rows, then faulted.
 */
import {
  buildFocusedHeatmapFromAggregates,
  type FocusedBreakdownRequest,
  type FocusedOverviewRequest,
  type FocusedOverviewResult,
  type FocusedReportQueryScope,
  type FocusedReportSupport,
  type FocusedRevisionRequest,
  focusedBreakdownFingerprint,
  focusedOverviewFingerprint,
  focusedRevisionFingerprint,
  parseFocusedBreakdownRequest,
  parseFocusedOverviewRequest,
  parseFocusedReportQueryResult,
  parseFocusedReportQueryScope,
  parseFocusedReportSupport,
  parseFocusedRevisionRequest,
  projectFocusedBreakdown,
  projectFocusedOverview,
  projectFocusedSupport,
} from './focused-report-query';
import {
  type CharacterizationCase,
  casesFor,
  editAt,
  pairedFaults,
  resultReplacementValues,
  singleFaults,
} from './parser-characterization.test-fixture';
import { apiPriceMeasurement } from './provenance';
import type { SerializedRow } from './report-data';
import { enrichSessionPresentationRow } from './session-query';

type Input = readonly [string, unknown];
type Path = readonly (number | string)[];

const at = (root: unknown, path: Path, value: unknown): unknown => editAt(root, path, () => value);

const row = (name: string, day: number, cost: number, project = 'example-project'): SerializedRow => ({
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
  projectGroupConfigs: [{ id: 'group-a', name: 'Group A', sources: [{ project: 'example-project' }] }],
  projectGroups: [],
  timeZone: 'UTC',
  warnings: [{ message: 'warning' }],
};

const scope: FocusedReportQueryScope = {
  filters: { fields: {}, harness: [], machine: [], origin: [], query: '' },
  range: { from: '2026-07-01T00:00:00.000Z', to: '2026-07-04T23:59:59.999Z' },
  revision: 'revision-a',
};

const fullScope = {
  filters: {
    fields: { model: 'gpt', project: 'example-project' },
    harness: [' Codex ', 'Claude Code'],
    localTimeCell: { hour: 10, weekday: 2 },
    machine: ['machine-a'],
    origin: ['human'],
    query: ' One ',
  },
  range: { from: '2026-07-01T00:00:00.000Z', to: '2026-07-31T00:00:00.000Z' },
  revision: 'revision-a',
};

const overviewRequest: FocusedOverviewRequest = {
  includeAdvanced: true,
  query: scope,
  timeline: { dimension: 'model', granularity: 'day' },
};
const basicOverviewRequest: FocusedOverviewRequest = { ...overviewRequest, includeAdvanced: false };
const breakdownRequest: FocusedBreakdownRequest = { query: scope };
const observatoryRequest: FocusedBreakdownRequest = { includeObservatory: true, query: scope };
const revisionRequest: FocusedRevisionRequest = { revision: 'revision-a' };

/** A query of 300 units of U+0130: within its bound as sent, 600 units once lower-cased by the parser. */
const lengtheningQueryScope = (): unknown => at(scope, ['filters', 'query'], 'İ'.repeat(300));

const scopeInputs = (): Input[] => [
  ['the scope', scope],
  ['a query that lengthens when lower-cased', lengtheningQueryScope()],
  ['the full scope', fullScope],
  ['keys in another order', { revision: 'revision-a', range: { to: null, from: null }, filters: scope.filters }],
  ['an extra key', { ...scope, pageSize: 1 }],
  ['a reversed range', at(scope, ['range'], { from: '2026-07-04T00:00:00.000Z', to: '2026-07-01T00:00:00.000Z' })],
  ...singleFaults('full scope', fullScope),
  ...pairedFaults('full scope', fullScope, { limit: 120 }),
];

const overviewRequestInputs = (): Input[] => [
  ['the request', overviewRequest],
  ['with the full scope', { ...overviewRequest, query: fullScope }],
  ['a query that lengthens when lower-cased', { ...overviewRequest, query: lengtheningQueryScope() }],
  ['every dimension and granularity', overviewRequest],
  ...['harness', 'model', 'provider', 'project', 'machine', 'origin', 'nonexistent'].flatMap((dimension) =>
    ['day', 'week', 'month', 'year'].map(
      (granularity) =>
        [
          `timeline ${dimension}/${granularity}`,
          at(overviewRequest, ['timeline'], { dimension, granularity }),
        ] as const,
    ),
  ),
  ['timeline keys reversed', at(overviewRequest, ['timeline'], { granularity: 'day', dimension: 'model' })],
  ...singleFaults('request', overviewRequest, { maxDepth: 2 }),
  ...pairedFaults('request', overviewRequest),
];

const breakdownRequestInputs = (): Input[] => [
  ['the request', breakdownRequest],
  ['with the observatory', observatoryRequest],
  ['includeObservatory undefined', { ...breakdownRequest, includeObservatory: undefined }],
  ['includeObservatory false', { ...breakdownRequest, includeObservatory: false }],
  ['includeObservatory first', { includeObservatory: true, query: scope }],
  ['a query that lengthens when lower-cased', { ...observatoryRequest, query: lengtheningQueryScope() }],
  ...singleFaults('request', observatoryRequest, { maxDepth: 2 }),
  ...pairedFaults('request', observatoryRequest),
];

const revisionRequestInputs = (): Input[] => [
  ['the request', revisionRequest],
  ['revision at 160', { revision: `r${'a'.repeat(159)}` }],
  ['revision at 161', { revision: `r${'a'.repeat(160)}` }],
  ...singleFaults('request', revisionRequest),
];

const insideRow = (path: Path): boolean => {
  const index = path.indexOf('row');
  const providerIndex = path.indexOf('providerRows');
  return (index >= 0 && path.length > index + 1) || (providerIndex >= 0 && path.length > providerIndex + 2);
};

const overviewInputs = (
  overview: FocusedOverviewResult,
  basicOverview: FocusedOverviewResult,
  emptyOverview: FocusedOverviewResult,
): Input[] => [
  ['the overview', overview],
  ['the empty overview', emptyOverview],
  ['the basic overview', basicOverview],
  ['a wrong fingerprint', { ...overview, requestFingerprint: 'focused-overview-v1:0000000000000000' }],
  ['a non-JSON value', at(overview, ['view', 'executive', 'harnesses', 0, 'total'], Number.POSITIVE_INFINITY)],
  [
    'a reversed date domain',
    at(overview, ['dateDomain'], { first: '2026-07-04T00:00:00.000Z', last: '2026-07-01T00:00:00.000Z' }),
  ],
  ['a timeline of another dimension', at(overview, ['timeline', 'dimension'], 'harness')],
  ['a null timeline', at(overview, ['timeline'], null)],
  ['advanced analyses in a basic overview', { ...basicOverview, view: overview.view }],
  ['advanced flags not matching', at(overview, ['view', 'advancedSummary', 'hasPunchcard'], false)],
  ['an advanced summary missing', at(overview, ['view', 'advancedSummary'], null)],
  [
    'a heatmap level 5',
    at(overview, ['view', 'heatmap', 'weeks', 0, 'days', 6], {
      cost: 0,
      date: '2026-07-01T00:00:00.000Z',
      level: 5,
      priceMeasurement: { knownCost: 0, state: 'zero', unpricedFreshTokens: 0 },
      sessions: 0,
    }),
  ],
  ['an executive group with a padded key', at(overview, ['view', 'executive', 'harnesses', 0, 'key'], ' k ')],
  [
    'executive groups with duplicate keys',
    at(overview, ['view', 'executive', 'harnesses', 1, 'key'], overview.view.executive.harnesses[0]?.key),
  ],
  ['a series priceMeasurement disagreeing with its total', at(overview, ['timeline', 'series', 0, 'total'], 999)],
  ['duplicate series keys', at(overview, ['timeline', 'series', 1, 'key'], overview.timeline?.series[0]?.key)],
  [
    'an unknown series key in a bucket',
    at(overview, ['timeline', 'buckets', 0, 'byKey'], {
      unknown: {
        cost: 0,
        priceMeasurement: { knownCost: 0, state: 'zero', unpricedFreshTokens: 0 },
        sessions: 0,
        tokens: 0,
      },
    }),
  ],
  [
    'range totals days out of order',
    at(overview, ['timeline', 'rangeTotals'], {
      byKey: {},
      firstDay: '2026-07-04',
      lastDay: '2026-07-01',
      priceMeasurement: { knownCost: 0, state: 'zero', unpricedFreshTokens: 0 },
      sessions: 0,
      tokens: 0,
      total: 0,
      unclassified: null,
    }),
  ],
  ['a summary priceMeasurement disagreeing', at(overview, ['summary', 'totalCost'], 999)],
  [
    'a gap with repeated causes',
    at(overview, ['timeline', 'unclassified'], {
      causes: [
        { kind: 'harness-recorded', sessions: 1 },
        { kind: 'harness-recorded', sessions: 1 },
      ],
      priceMeasurement: { knownCost: 0, state: 'zero', unpricedFreshTokens: 0 },
      sessions: 1,
      tokens: 0,
      total: 0,
    }),
  ],
  ['an axis domain reversed', at(overview, ['view', 'sessionShape', 'xDomain'], { max: 0, min: 1 })],
  // ADR 0118: the unmeasured count of the summary and of each Overview session item is a non-negative
  // integer that does not exceed the session count beside it (added with the key, after the recording).
  [
    'every session of the summary unmeasured',
    at(overview, ['summary', 'unmeasuredSessions'], overview.summary.sessionCount),
  ],
  [
    'a summary with more unmeasured sessions than sessions',
    at(overview, ['summary', 'unmeasuredSessions'], overview.summary.sessionCount + 1),
  ],
  ['a previous summary', at(overview, ['view', 'previousSummary'], overview.summary)],
  [
    'a previous summary with more unmeasured sessions than sessions',
    at(overview, ['view', 'previousSummary'], {
      ...overview.summary,
      unmeasuredSessions: overview.summary.sessionCount + 1,
    }),
  ],
  [
    'a top session with more unmeasured sessions than sessions',
    at(
      overview,
      ['view', 'topSessions', 0, 'unmeasuredSessions'],
      (overview.view.topSessions[0]?.sessionCount ?? 0) + 1,
    ),
  ],
  [
    'a longest record with more unmeasured sessions than sessions',
    at(
      overview,
      ['view', 'records', 'longest', 'unmeasuredSessions'],
      (overview.view.records?.longest?.sessionCount ?? 0) + 1,
    ),
  ],
  [
    'a top-cost record with more unmeasured sessions than sessions',
    at(
      overview,
      ['view', 'records', 'topCost', 'unmeasuredSessions'],
      (overview.view.records?.topCost?.sessionCount ?? 0) + 1,
    ),
  ],
  [
    'a first session shape outlier with more unmeasured sessions than sessions',
    at(
      overview,
      ['view', 'sessionShape', 'outliers', 0, 'unmeasuredSessions'],
      (overview.view.sessionShape?.outliers[0]?.sessionCount ?? 0) + 1,
    ),
  ],
  [
    'a last session shape outlier with more unmeasured sessions than sessions',
    at(
      overview,
      [
        'view',
        'sessionShape',
        'outliers',
        (overview.view.sessionShape?.outliers.length ?? 1) - 1,
        'unmeasuredSessions',
      ],
      (overview.view.sessionShape?.outliers.at(-1)?.sessionCount ?? 0) + 1,
    ),
  ],
  [
    'a session shape point with more unmeasured sessions than sessions',
    at(
      overview,
      ['view', 'sessionShape', 'points', 0, 'unmeasuredSessions'],
      (overview.view.sessionShape?.points[0]?.sessionCount ?? 0) + 1,
    ),
  ],
  [
    'a session shape point with a fractional unmeasured count',
    at(overview, ['view', 'sessionShape', 'points', 0, 'unmeasuredSessions'], 0.5),
  ],
  ...singleFaults('overview', overview, { maxDepth: 4, skip: insideRow, values: resultReplacementValues }),
  // 203, not the recorded 200: the summary's unmeasured count (ADR 0118) is one more depth-2 path, and the
  // pairs it forms come before the last recorded ones; 203 keeps every recorded pair.
  ...pairedFaults('overview', overview, { limit: 203, maxDepth: 2 }),
];

// Contract parity imports only the request builders. Defer all host-calendar reads to the UTC run.
const overviewCases = (): CharacterizationCase[] => {
  // The projected heatmap reads the clock; the fixture replaces it with one built at a fixed instant, so the
  // recorded outcomes do not change from one day to the next.
  const fixedHeatmap = buildFocusedHeatmapFromAggregates(
    rows.map((entry) => ({
      cost: entry.costApprox,
      priceMeasurement: apiPriceMeasurement({
        costKnown: true,
        freshTokens: entry.freshTokens,
        knownCost: entry.costApprox,
      }),
      sessions: 1,
      time: Date.parse(entry.activeDate ?? ''),
    })),
    new Date('2026-07-13T12:00:00.000Z'),
  );
  const atFixedTime = <T extends { view: { heatmap: unknown } }>(result: T): T =>
    result.view.heatmap === null ? result : { ...result, view: { ...result.view, heatmap: fixedHeatmap } };

  const overview = atFixedTime(projectFocusedOverview(rows, support, overviewRequest));
  const basicOverview = atFixedTime(projectFocusedOverview(rows, support, basicOverviewRequest));
  const emptyOverview = atFixedTime(projectFocusedOverview([], support, overviewRequest));

  return [
    ...casesFor(
      'overview result',
      (input) => parseFocusedReportQueryResult('overview', input, overviewRequest),
      overviewInputs(overview, basicOverview, emptyOverview),
    ),
    ...casesFor(
      'basic overview result',
      (input) => parseFocusedReportQueryResult('overview', input, basicOverviewRequest),
      [
        ['the basic overview', basicOverview],
        ['the advanced overview', overview],
      ],
    ),
  ];
};

const breakdown = projectFocusedBreakdown(rows, support, breakdownRequest);
const observatory = projectFocusedBreakdown(rows, support, observatoryRequest);

const breakdownInputs = (): Input[] => [
  ['the breakdown', breakdown],
  ['with retired attribution', at(breakdown, ['context', 'cursorCommitAttribution'], { anything: true })],
  ['with a token flow', { ...breakdown, tokenFlow: observatory.tokenFlow }],
  [
    'unpriced fresh tokens without unpriced sessions',
    at(breakdown, ['groups', 'harnesses', 0, 'unpricedFreshTokens'], 5),
  ],
  [
    'a project group with inconsistent line measurement',
    at(breakdown, ['groups', 'projects', 0, 'lineMeasurement', 'totalSessions'], 99),
  ],
  ['an invalid project group config', at(breakdown, ['context', 'projectGroupConfigs', 0, 'id'], '')],
  [
    'a project group selector with an unknown key',
    at(breakdown, ['context', 'projectGroupConfigs', 0, 'sources', 0], { colour: 'x' }),
  ],
  ['invalid warnings', at(breakdown, ['context', 'warnings'], [{ nope: 1 }])],
  ['a cacheHitPct of 101', at(breakdown, ['groups', 'harnesses', 0, 'cacheHitPct'], 101)],
  ...singleFaults('breakdown', breakdown, { maxDepth: 4, values: resultReplacementValues }),
  ...pairedFaults('breakdown', breakdown, { limit: 120, maxDepth: 2 }),
];

const observatoryInputs = (): Input[] => [
  ['the observatory breakdown', observatory],
  ['without the token flow', { ...observatory, tokenFlow: undefined }],
  ['an invalid token flow', { ...observatory, tokenFlow: { nodes: [] } }],
  ...singleFaults('observatory', observatory, { maxDepth: 2 }),
];

const supportResult = projectFocusedSupport(
  {
    ...support,
    machineFreshness: {
      kind: 'available',
      machines: [{ id: 'machine-a', label: 'Machine A', lastSeenAt: '2026-07-13T11:00:00.000Z' }],
      observedAt: '2026-07-13T12:00:00.000Z',
      omittedMachines: 0,
      skippedRows: 0,
    },
  },
  { harness: ['Claude Code', 'Codex'], machine: [{ label: 'Machine A', value: 'machine-a' }], truncated: false },
  revisionRequest,
  {
    dateDomain: { first: '2026-07-01T09:00:00.000Z', last: '2026-07-04T10:00:00.000Z' },
    providerRows: [enrichSessionPresentationRow(rows[0] as SerializedRow)],
  },
);
const unavailableSupportResult = projectFocusedSupport(
  support,
  { harness: [], machine: [], truncated: true },
  revisionRequest,
);

const supportResultInputs = (): Input[] => [
  ['the support', supportResult],
  ['the unavailable support', unavailableSupportResult],
  ['a freshness of another time', at(supportResult, ['machineFreshness', 'observedAt'], '2026-07-13T11:00:00.000Z')],
  [
    'an unavailable freshness with an unknown reason',
    at(unavailableSupportResult, ['machineFreshness', 'reason'], 'other'),
  ],
  [
    'duplicate machine options',
    at(
      supportResult,
      ['filterOptions', 'machine'],
      [
        { label: 'A', value: 'a' },
        { label: 'B', value: 'a' },
      ],
    ),
  ],
  ['a machine option with an empty label', at(supportResult, ['filterOptions', 'machine', 0, 'label'], '')],
  [
    '101 harness options',
    at(
      supportResult,
      ['filterOptions', 'harness'],
      Array.from({ length: 101 }, (_, i) => `h${i}`),
    ),
  ],
  [
    '101 provider rows',
    at(
      supportResult,
      ['providerRows'],
      Array.from({ length: 101 }, () => supportResult.providerRows[0]),
    ),
  ],
  ['datasets with an unknown key', at(supportResult, ['support', 'datasets'], { other: 1 })],
  ['an invalid provider status', at(supportResult, ['support', 'datasets'], { providerStatus: { nope: 1 } })],
  ['an invalid time zone', at(supportResult, ['support', 'timeZone'], 'Mars/Base')],
  [
    'duplicate machine freshness IDs',
    at(
      supportResult,
      ['machineFreshness', 'machines'],
      [
        { id: 'a', label: 'A', lastSeenAt: '2026-07-13T11:00:00.000Z' },
        { id: 'a', label: 'B', lastSeenAt: '2026-07-13T11:00:00.000Z' },
      ],
    ),
  ],
  ...singleFaults('support', supportResult, { maxDepth: 4, skip: insideRow, values: resultReplacementValues }),
  ...singleFaults('unavailable support', unavailableSupportResult, { maxDepth: 2 }),
  ...pairedFaults('support', supportResult, { limit: 150, maxDepth: 2 }),
];

const storedSupport = {
  ...support,
  datasets: { futureDataset: { payload: [1, 2], schemaVersion: 1 } },
  facets: { cursorCommitAttribution: { retired: true }, retained: { ok: true } },
  machineFreshness: {
    kind: 'unavailable',
    observedAt: '2026-07-13T12:00:00.000Z',
    omittedMachines: 0,
    reason: 'not-captured',
    skippedRows: 0,
  },
};

const supportInputs = (): Input[] => [
  ['the support', support],
  ['the stored support', storedSupport],
  ['with rows', { ...support, rows: [] }],
  ['with table rows', { ...support, tableRows: [] }],
  ['with a non-object facets', { ...support, facets: [] }],
  ['with available freshness', { ...support, machineFreshness: supportResult.machineFreshness }],
  ['freshness of an unknown kind', at(storedSupport, ['machineFreshness', 'kind'], 'other')],
  ...singleFaults('stored support', storedSupport, { maxDepth: 3, values: resultReplacementValues }),
  ...pairedFaults('stored support', storedSupport, { limit: 120, maxDepth: 1 }),
];

const fingerprintInputs = (): Input[] => [
  ['the request', overviewRequest],
  [
    'keys in another order',
    {
      timeline: { granularity: 'day', dimension: 'model' },
      query: { revision: 'revision-a', range: { to: scope.range.to, from: scope.range.from }, filters: scope.filters },
      includeAdvanced: true,
    },
  ],
  ['with the full scope', { ...overviewRequest, query: fullScope }],
];

export const focusedReportQueryCharacterizationCases = (): CharacterizationCase[] => [
  ...casesFor('parseFocusedReportQueryScope', parseFocusedReportQueryScope, scopeInputs()),
  ...casesFor('parseFocusedOverviewRequest', parseFocusedOverviewRequest, overviewRequestInputs()),
  ...casesFor('parseFocusedBreakdownRequest', parseFocusedBreakdownRequest, breakdownRequestInputs()),
  ...casesFor('parseFocusedRevisionRequest', parseFocusedRevisionRequest, revisionRequestInputs()),
  ...casesFor('parseFocusedReportSupport', parseFocusedReportSupport, supportInputs()),
  ...overviewCases(),
  ...casesFor(
    'breakdown result',
    (input) => parseFocusedReportQueryResult('breakdown', input, breakdownRequest),
    breakdownInputs(),
  ),
  ...casesFor(
    'observatory result',
    (input) => parseFocusedReportQueryResult('breakdown', input, observatoryRequest),
    observatoryInputs(),
  ),
  ...casesFor(
    'support result',
    (input) => parseFocusedReportQueryResult('support', input, revisionRequest),
    supportResultInputs(),
  ),
  ...casesFor(
    'focusedOverviewFingerprint',
    (input) => focusedOverviewFingerprint(input as FocusedOverviewRequest),
    fingerprintInputs(),
  ),
  ...casesFor(
    'focusedBreakdownFingerprint',
    (input) =>
      focusedBreakdownFingerprint({ includeObservatory: true, query: (input as FocusedOverviewRequest).query }),
    fingerprintInputs(),
  ),
  ...casesFor(
    'focusedRevisionFingerprint',
    (input) => focusedRevisionFingerprint('support', input as FocusedRevisionRequest),
    [['the request', revisionRequest]],
  ),
];

/** The request inputs, for the contract parity test (plan 148, packet C2 step 4). */
export const focusedRequestContractInputs = () => ({
  breakdown: breakdownRequestInputs(),
  overview: overviewRequestInputs(),
  revision: revisionRequestInputs(),
});
