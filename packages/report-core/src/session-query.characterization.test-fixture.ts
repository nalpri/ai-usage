/**
 * Inputs of the session query characterization table (plan 148, packet C2); the recorded outcomes live
 * in `session-query.characterization.test.ts`. Results are built by the module's own projections from
 * neutral rows, then faulted.
 */
import {
  type CharacterizationCase,
  casesFor,
  editAt,
  pairedFaults,
  singleFaults,
  withLeadingHole,
} from './parser-characterization.test-fixture';
import type { SerializedRow } from './report-data';
import {
  enrichSessionPresentationRow,
  parseSessionCampaignChildrenRequest,
  parseSessionCampaignChildrenResult,
  parseSessionCampaignChildrenServerResult,
  parseSessionLookupRequest,
  parseSessionLookupResult,
  parseSessionLookupServerResult,
  parseSessionNeighborRequest,
  parseSessionNeighborResult,
  parseSessionNeighborServerResult,
  parseSessionPageResult,
  parseSessionPageServerResult,
  parseSessionPresentationRow,
  parseSessionQueryRequest,
  projectSessionCampaignChildren,
  projectSessionLookup,
  projectSessionNeighbors,
  projectSessionPage,
  type SessionCampaignChildrenRequest,
  type SessionLookupRequest,
  type SessionNeighborRequest,
  type SessionQueryRequest,
  sessionCampaignChildrenFingerprint,
  sessionLookupFingerprint,
  sessionNeighborFingerprint,
  sessionQueryFingerprint,
} from './session-query';

type Input = readonly [string, unknown];
type Path = readonly (number | string)[];

const at = (root: unknown, path: Path, value: unknown): unknown => editAt(root, path, () => value);

const baseRow: SerializedRow = {
  activeDate: '2026-06-10T12:00:00.000Z',
  calls: 1,
  costActual: 1,
  costApprox: 1,
  costKnown: true,
  date: '2026-06-10T11:00:00.000Z',
  durationMs: 60_000,
  endDate: '2026-06-10T12:00:00.000Z',
  freshTokens: 17,
  harness: 'Codex',
  lineDelta: 5,
  linesAdded: 4,
  linesDeleted: 1,
  model: 'openai/gpt-5.4-high',
  name: 'Base session',
  project: 'alpha',
  provider: 'Codex API',
  sessionLabel: 'Base session',
  tokCr: 3,
  tokCw: 2,
  tokIn: 10,
  tokOut: 5,
  tokenTotal: 20,
  tools: 3,
  turns: 2,
};

const sourcedRow = (sourceSessionId: string, root = sourceSessionId, overrides: Partial<SerializedRow> = {}) => ({
  ...baseRow,
  name: sourceSessionId,
  sessionLabel: sourceSessionId,
  source: {
    harnessKey: 'codex',
    machineId: 'machine-a',
    machineLabel: 'Machine A',
    rootSourceSessionId: root,
    sourceSessionId,
  },
  ...overrides,
});

const rows: SerializedRow[] = [
  sourcedRow('alpha'),
  sourcedRow('alpha-child', 'alpha', {
    activeDate: '2026-06-10T12:30:00.000Z',
    date: '2026-06-10T12:10:00.000Z',
    endDate: '2026-06-10T12:30:00.000Z',
    subagent: true,
  }),
  sourcedRow('beta', 'beta', {
    date: null,
    endDate: '2026-06-09T10:00:00.000Z',
    activeDate: '2026-06-09T10:00:00.000Z',
  }),
  sourcedRow('gamma', 'gamma', { costActual: null, origin: 'human' }),
];

const fullRequest = {
  cursor: null,
  filters: {
    fields: { campaign: 'x', model: 'gpt', project: 'alpha', provider: 'Codex API' },
    harness: ['Codex', ' Claude ', 'Codex'],
    localTimeCell: { hour: 12, weekday: 2 },
    machine: ['machine-a'],
    origin: ['subagent', 'human'],
    query: '  Alpha Beta ',
  },
  pageSize: 2,
  range: { from: '2026-06-01T00:00:00.000Z', to: '2026-06-30T00:00:00.000Z' },
  revision: 'revision-1',
  sort: [
    { desc: true, id: 'date' },
    { desc: false, id: 'cost' },
  ],
};

const plainRequest: SessionQueryRequest = {
  cursor: null,
  filters: { fields: {}, harness: [], machine: [], origin: [], query: '' },
  pageSize: 2,
  range: { from: null, to: null },
  revision: 'revision-1',
  sort: [{ desc: true, id: 'date' }],
};

/** A query of 300 units of U+0130: within its bound as sent, 600 units once lower-cased by the parser. */
const lengtheningQueryRequest = (): unknown => at(plainRequest, ['filters', 'query'], 'İ'.repeat(300));

const requestInputs = (): Input[] => [
  ['the full request', fullRequest],
  ['the plain request', plainRequest],
  [
    'without origin',
    editAt(plainRequest, ['filters'], (filters) => {
      const { origin: _origin, ...rest } = filters as Record<string, unknown>;
      return rest;
    }),
  ],
  [
    'keys in another order',
    {
      sort: [{ id: 'date', desc: true }],
      revision: 'revision-1',
      range: { to: null, from: null },
      pageSize: 2,
      filters: { query: '', origin: [], machine: [], harness: [], fields: {} },
      cursor: null,
    },
  ],
  ['field filters in another order', at(plainRequest, ['filters', 'fields'], { project: 'p', campaign: 'c' })],
  ['an unknown field filter', at(plainRequest, ['filters', 'fields'], { team: 'x' })],
  ['an unknown field filter after a bad one', at(plainRequest, ['filters', 'fields'], { model: '', team: 'x' })],
  ['a padded field filter', at(plainRequest, ['filters', 'fields', 'model'], ' gpt ')],
  ['a field filter at 512', at(plainRequest, ['filters', 'fields', 'model'], 'a'.repeat(512))],
  ['a field filter at 513', at(plainRequest, ['filters', 'fields', 'model'], 'a'.repeat(513))],
  [
    'a field filter of astral characters at the UTF-16 bound',
    at(plainRequest, ['filters', 'fields', 'model'], '😀'.repeat(256)),
  ],
  [
    'a field filter of astral characters one unit over',
    at(plainRequest, ['filters', 'fields', 'model'], `${'😀'.repeat(256)}a`),
  ],
  [
    'harness with 100 entries',
    at(
      plainRequest,
      ['filters', 'harness'],
      Array.from({ length: 100 }, (_, i) => `h${i}`),
    ),
  ],
  [
    'harness with 101 entries',
    at(
      plainRequest,
      ['filters', 'harness'],
      Array.from({ length: 101 }, (_, i) => `h${i}`),
    ),
  ],
  ['harness with a blank entry', at(plainRequest, ['filters', 'harness'], ['  '])],
  ['harness with an entry of 512 after trim', at(plainRequest, ['filters', 'harness'], [` ${'a'.repeat(512)} `])],
  ['harness with an entry of 513', at(plainRequest, ['filters', 'harness'], ['a'.repeat(513)])],
  ['harness with a number', at(plainRequest, ['filters', 'harness'], ['a', 1])],
  ['harness with a hole', at(plainRequest, ['filters', 'harness'], withLeadingHole(['a']))],
  ['machine sorted by code unit', at(plainRequest, ['filters', 'machine'], ['b', 'B', 'a', 'é', 'e'])],
  ['an unknown origin', at(plainRequest, ['filters', 'origin'], ['robot'])],
  ['origin duplicates', at(plainRequest, ['filters', 'origin'], ['human', ' human'])],
  ['origin undefined', at(plainRequest, ['filters', 'origin'], undefined)],
  ['localTimeCell undefined', at(fullRequest, ['filters', 'localTimeCell'], undefined)],
  ['localTimeCell hour 23', at(fullRequest, ['filters', 'localTimeCell', 'hour'], 23)],
  ['localTimeCell hour 24', at(fullRequest, ['filters', 'localTimeCell', 'hour'], 24)],
  ['localTimeCell weekday 6', at(fullRequest, ['filters', 'localTimeCell', 'weekday'], 6)],
  ['localTimeCell weekday 7', at(fullRequest, ['filters', 'localTimeCell', 'weekday'], 7)],
  ['localTimeCell keys reversed', at(fullRequest, ['filters', 'localTimeCell'], { weekday: 1, hour: 2 })],
  ['query at 512', at(plainRequest, ['filters', 'query'], 'A'.repeat(512))],
  ['query at 513', at(plainRequest, ['filters', 'query'], 'A'.repeat(513))],
  ['a query that lengthens when lower-cased', lengtheningQueryRequest()],
  ['query of astral characters', at(plainRequest, ['filters', 'query'], '😀'.repeat(256))],
  ['pageSize 1', at(plainRequest, ['pageSize'], 1)],
  ['pageSize 200', at(plainRequest, ['pageSize'], 200)],
  ['pageSize 201', at(plainRequest, ['pageSize'], 201)],
  ['pageSize as a string', at(plainRequest, ['pageSize'], '2')],
  ['range reversed', at(plainRequest, ['range'], { from: '2026-06-02T00:00:00.000Z', to: '2026-06-01T00:00:00.000Z' })],
  ['range equal', at(plainRequest, ['range'], { from: '2026-06-02T00:00:00.000Z', to: '2026-06-02T00:00:00.000Z' })],
  ['range with a non-canonical timestamp', at(plainRequest, ['range', 'from'], '2026-06-02T00:00:00Z')],
  ['range with a date only', at(plainRequest, ['range', 'to'], '2026-06-02')],
  ['range with an extended year', at(plainRequest, ['range', 'to'], '+020000-01-01T00:00:00.000Z')],
  ['range keys reversed', at(plainRequest, ['range'], { to: '2026-06-02T00:00:00.000Z', from: null })],
  [
    'sort with every field',
    at(
      plainRequest,
      ['sort'],
      [
        'date',
        'session',
        'harness',
        'machine',
        'provider',
        'project',
        'model',
        'tokIn',
        'tokOut',
        'cache',
        'tokCw',
        'fresh',
        'total',
        'rtkSaved',
        'cost',
        'actual',
        'quota',
        'duration',
        'calls',
        'turns',
        'tools',
        'lines',
        'subagent',
        'partial',
        'ambiguous',
      ].map((id) => ({ desc: false, id })),
    ),
  ],
  [
    'sort with 26 entries',
    at(
      plainRequest,
      ['sort'],
      Array.from({ length: 26 }, () => ({ desc: false, id: 'date' })),
    ),
  ],
  [
    'sort with a duplicate',
    at(
      plainRequest,
      ['sort'],
      [
        { desc: true, id: 'date' },
        { desc: false, id: 'date' },
      ],
    ),
  ],
  ['sort with an unknown field', at(plainRequest, ['sort'], [{ desc: true, id: 'colour' }])],
  ['sort keys reversed', at(plainRequest, ['sort'], [{ id: 'date', desc: true }])],
  ['sort with a hole', at(plainRequest, ['sort'], withLeadingHole([{ desc: true, id: 'date' }]))],
  ['cursor at 4096', at(plainRequest, ['cursor'], 'c'.repeat(4096))],
  ['cursor at 4097', at(plainRequest, ['cursor'], 'c'.repeat(4097))],
  ['revision at 160', at(plainRequest, ['revision'], `r${'a'.repeat(159)}`)],
  ['revision at 161', at(plainRequest, ['revision'], `r${'a'.repeat(160)}`)],
  ['several faults: pageSize and filters', { ...plainRequest, filters: null, pageSize: 0 }],
  ['several faults: cursor, filters and sort', { ...plainRequest, cursor: 1, filters: null, sort: [] }],
  ['several faults: range and revision', { ...plainRequest, range: null, revision: '' }],
  ['several faults: revision and sort', { ...plainRequest, revision: '', sort: [] }],
  ['a class instance', Object.assign(Object.create({ inherited: 1 }), plainRequest)],
  ...singleFaults('full request', fullRequest),
  ...pairedFaults('full request', fullRequest, { limit: 250 }),
];

const childrenInputs = (): Input[] => {
  const valid = { campaignKey: 'machine-a:codex:alpha', query: plainRequest };
  return [
    ['valid', valid],
    ['campaignKey padded', { ...valid, campaignKey: ' key ' }],
    ['campaignKey at 512', { ...valid, campaignKey: 'k'.repeat(512) }],
    ['campaignKey at 513', { ...valid, campaignKey: 'k'.repeat(513) }],
    ['a bad key and a bad query', { campaignKey: '', query: null }],
    ['a query that lengthens when lower-cased', { ...valid, query: lengtheningQueryRequest() }],
    ...singleFaults('children request', valid, { maxDepth: 2 }),
    ...pairedFaults('children request', valid),
  ];
};

const neighborInputs = (): Input[] => {
  const valid = { query: plainRequest, rowId: 'session-row-v1:0123456789abcdef' };
  return [
    ['valid', valid],
    ['rowId at 4096', { ...valid, rowId: 'r'.repeat(4096) }],
    ['rowId at 4097', { ...valid, rowId: 'r'.repeat(4097) }],
    ['rowId padded', { ...valid, rowId: ' r ' }],
    ['a bad query and a bad rowId', { query: null, rowId: '' }],
    ['a query that lengthens when lower-cased', { ...valid, query: lengtheningQueryRequest() }],
    ...singleFaults('neighbor request', valid, { maxDepth: 2 }),
    ...pairedFaults('neighbor request', valid),
  ];
};

const lookupInputs = (): Input[] => {
  const valid = { revision: 'revision-1', rowId: 'session-row-v1:0123456789abcdef' };
  const sourced = { ...valid, source: { harness: 'Codex', machineId: 'machine-a', sourceSessionId: ' padded id ' } };
  return [
    ['valid', valid],
    ['with a source', sourced],
    ['source undefined', { ...valid, source: undefined }],
    ['revision padded', { ...valid, revision: ' revision-1 ' }],
    ['revision at 4096', { ...valid, revision: 'r'.repeat(4096) }],
    ['revision at 4097', { ...valid, revision: 'r'.repeat(4097) }],
    ['source id at 4096', at(sourced, ['source', 'sourceSessionId'], 's'.repeat(4096))],
    ['source id at 4097', at(sourced, ['source', 'sourceSessionId'], 's'.repeat(4097))],
    ['source keys in another order', at(sourced, ['source'], { sourceSessionId: 's', machineId: 'm', harness: 'h' })],
    ...singleFaults('lookup request', valid),
    ...singleFaults('sourced lookup request', sourced),
    ...pairedFaults('sourced lookup request', sourced),
  ];
};

const pageRequest: SessionQueryRequest = { ...plainRequest, pageSize: 3 };
const page = projectSessionPage(rows, pageRequest);
const campaignItem = page.items[0];
const campaignRow = campaignItem?.row;
const plainRow = enrichSessionPresentationRow(rows[3] as SerializedRow);

const rowInputs = (): Input[] => [
  ['a plain row', plainRow],
  ['a campaign row', campaignRow],
  ['a campaign row without priceMeasurement', at(campaignRow, ['priceMeasurement'], undefined)],
  ['a plain row with campaign counts', { ...plainRow, campaignTotalCount: 2 }],
  ['an unknown actual count without a subtotal', { ...plainRow, campaignActualUnknownCount: 1, costActual: null }],
  ['an unknown quota count with a subtotal', { ...plainRow, campaignQuotaUnknownCount: 1, costQuota: 1 }],
  ['an unknown quota count of 0', { ...plainRow, campaignQuotaUnknownCount: 0, costQuota: 1 }],
  ['a priceMeasurement disagreeing with costApprox', at(campaignRow, ['priceMeasurement', 'knownCost'], 99)],
  ['a priceMeasurement disagreeing with costKnown', at(campaignRow, ['costKnown'], false)],
  ['an empty rowId', at(plainRow, ['rowId'], '')],
  ['a padded campaignKey', at(campaignRow, ['campaignKey'], ' k ')],
  ['inconsistent totals', at(plainRow, ['tokenTotal'], 999)],
  ['inconsistent totals on a campaign row', at(campaignRow, ['tokenTotal'], 999)],
  ['an unknown origin', at(plainRow, ['origin'], 'robot')],
  ['children', { ...plainRow, children: [] }],
  ...singleFaults('plain row', plainRow, { maxDepth: 2 }),
  ...singleFaults('campaign row', campaignRow, { maxDepth: 1 }),
  ...pairedFaults('campaign row', campaignRow, { limit: 150, maxDepth: 1 }),
];

/** Paths inside a presentation row of a result: rows have their own table, so results fault the row node only. */
const insideRow =
  (rowDepths: readonly Path[]) =>
  (path: Path): boolean =>
    rowDepths.some(
      (rowPath) =>
        path.length > rowPath.length && rowPath.every((segment, index) => segment === '*' || segment === path[index]),
    );

const pageInputs = (): Input[] => {
  const chronology = campaignItem?.chronology;
  const item = (patch: Record<string, unknown>) => ({ ...page, items: [{ ...campaignItem, ...patch }] });
  return [
    ['the page', page],
    ['an empty page', projectSessionPage([], pageRequest)],
    ['a page over the page size', { ...page, items: [...page.items, ...page.items, ...page.items, ...page.items] }],
    ['counts smaller than the page', { ...page, itemCount: 0 }],
    ['a next cursor', { ...page, nextCursor: 'sq1.0123456789abcdef.2' }],
    ['a malformed next cursor', { ...page, nextCursor: 'sq1.0123456789ABCDEF.2' }],
    ['a wrong fingerprint', { ...page, requestFingerprint: 'session-query-v1:0000000000000000' }],
    ['a wrong revision', { ...page, revision: 'revision-2' }],
    ['a session item', item({ kind: 'session' })],
    ['a chronology of another count', item({ chronology: { ...chronology, sessionCount: 3 } })],
    ['a chronology with an incomplete envelope', item({ chronology: { ...chronology, observedFrom: null } })],
    [
      'a chronology reversed',
      item({
        chronology: { ...chronology, observedFrom: chronology?.observedTo, observedTo: chronology?.observedFrom },
      }),
    ],
    [
      'a chronology with a bound outside',
      item({ chronology: { ...chronology, startedAt: '2026-06-01T00:00:00.000Z' } }),
    ],
    [
      'a chronology without bounds',
      item({ chronology: { ...chronology, endedAt: null, startedAt: null, timedSessionCount: 0 } }),
    ],
    ['a chronology with more timed members', item({ chronology: { ...chronology, timedSessionCount: 9 } })],
    ['a chronology with no member', item({ chronology: { ...chronology, sessionCount: 0 } })],
    ['a chronology non-canonical', item({ chronology: { ...chronology, observedTo: '2026-06-10T12:30:00Z' } })],
    ['a padded campaign key', item({ campaignKey: ' k ' })],
    ['an oversized page', { ...page, items: [item({ campaignKey: 'k'.repeat(3_000_000) }).items[0]] }],
    [
      'a cyclic page',
      (() => {
        const cyclic: Record<string, unknown> = { ...page };
        cyclic.self = cyclic;
        return cyclic;
      })(),
    ],
    ...singleFaults('page', page, { skip: insideRow([['items', '*', 'row']]) }),
    ...pairedFaults('page', page, { limit: 150, maxDepth: 3 }),
  ];
};

const childRequest: SessionCampaignChildrenRequest = { campaignKey: 'machine-a:codex:alpha', query: pageRequest };
const children = projectSessionCampaignChildren(rows, childRequest);

const childrenResultInputs = (): Input[] => [
  ['the children', children],
  ['a mismatched campaign key', { ...children, campaignKey: 'other' }],
  ['a root of another campaign', { ...children, root: enrichSessionPresentationRow(rows[2] as SerializedRow) }],
  ['a null root', { ...children, root: null }],
  [
    'too many items',
    { ...children, items: [...children.items, ...children.items, ...children.items, ...children.items] },
  ],
  ...singleFaults('children', children, { skip: insideRow([['items', '*'], ['root']]) }),
  ...pairedFaults('children', children, { maxDepth: 1 }),
];

const neighborRequest: SessionNeighborRequest = { query: pageRequest, rowId: plainRow.rowId };
const neighbors = projectSessionNeighbors(rows, neighborRequest);

const neighborResultInputs = (): Input[] => [
  ['the neighbors', neighbors],
  ['missing with neighbors', { ...neighbors, found: false }],
  ['missing without neighbors', { ...neighbors, found: false, next: null, previous: null }],
  ...singleFaults('neighbors', neighbors, { skip: insideRow([['next'], ['previous']]) }),
  ...pairedFaults('neighbors', neighbors, { maxDepth: 1 }),
];

const lookupRequest: SessionLookupRequest = { revision: 'revision-1', rowId: plainRow.rowId };
const sourcedLookupRequest: SessionLookupRequest = {
  revision: 'revision-1',
  rowId: 'session-row-v1:ffffffffffffffff',
  source: { harness: 'Codex', machineId: 'machine-a', sourceSessionId: 'gamma' },
};
const lookup = projectSessionLookup(rows, lookupRequest);
const sourcedLookup = projectSessionLookup(rows, sourcedLookupRequest);

const lookupResultInputs = (): Input[] => [
  ['the lookup', lookup],
  ['found without a row', { ...lookup, row: null }],
  ['missing with a row', { ...lookup, found: false }],
  ['a row of another identity', { ...lookup, row: enrichSessionPresentationRow(rows[2] as SerializedRow) }],
  ...singleFaults('lookup', lookup, { skip: insideRow([['row']]) }),
  ...pairedFaults('lookup', lookup, { maxDepth: 1 }),
];

const envelope = (data: unknown, fingerprint: string, revision = 'revision-1') => ({
  data,
  ok: true,
  requestFingerprint: fingerprint,
  revision,
});
const failure = (fingerprint: string, revision = 'revision-1') => ({
  error: { message: 'failed', revision, tag: 'QueryFailed' },
  ok: false,
  requestFingerprint: fingerprint,
  revision,
});

const serverInputs = (data: unknown, fingerprint: string): Input[] => {
  const ok = envelope(data, fingerprint);
  const failed = failure(fingerprint);
  return [
    ['ok', ok],
    ['failed', failed],
    ['failed with RevisionExpired', at(failed, ['error', 'tag'], 'RevisionExpired')],
    ['ok as a string', { ...ok, ok: 'true' }],
    ...singleFaults('ok', ok, { skip: (path) => path.length > 1 && path[0] === 'data' }),
    ...singleFaults('failed', failed),
    ...pairedFaults('failed', failed),
  ];
};

const fingerprintInputs = (): Input[] => [
  ['the full request', fullRequest],
  ['the plain request', plainRequest],
  ['keys in another order', requestInputs()[3]?.[1]],
];

export const sessionQueryCharacterizationCases = (): CharacterizationCase[] => [
  ...casesFor('parseSessionQueryRequest', parseSessionQueryRequest, requestInputs()),
  ...casesFor('parseSessionCampaignChildrenRequest', parseSessionCampaignChildrenRequest, childrenInputs()),
  ...casesFor('parseSessionNeighborRequest', parseSessionNeighborRequest, neighborInputs()),
  ...casesFor('parseSessionLookupRequest', parseSessionLookupRequest, lookupInputs()),
  ...casesFor('parseSessionPresentationRow', (input) => parseSessionPresentationRow(input, 'row'), rowInputs()),
  ...casesFor('parseSessionPageResult', (input) => parseSessionPageResult(input, pageRequest), pageInputs()),
  ...casesFor(
    'parseSessionCampaignChildrenResult',
    (input) => parseSessionCampaignChildrenResult(input, childRequest),
    childrenResultInputs(),
  ),
  ...casesFor(
    'parseSessionNeighborResult',
    (input) => parseSessionNeighborResult(input, neighborRequest),
    neighborResultInputs(),
  ),
  ...casesFor(
    'parseSessionLookupResult',
    (input) => parseSessionLookupResult(input, lookupRequest),
    lookupResultInputs(),
  ),
  ...casesFor('parseSessionLookupResult (sourced)', (input) => parseSessionLookupResult(input, sourcedLookupRequest), [
    ['the sourced lookup', sourcedLookup],
    ['the exact lookup', { ...lookup, requestFingerprint: sourcedLookup.requestFingerprint }],
  ]),
  ...casesFor(
    'parseSessionPageServerResult',
    (input) => parseSessionPageServerResult(input, pageRequest),
    serverInputs(page, page.requestFingerprint),
  ),
  ...casesFor(
    'parseSessionCampaignChildrenServerResult',
    (input) => parseSessionCampaignChildrenServerResult(input, childRequest),
    serverInputs(children, children.requestFingerprint),
  ),
  ...casesFor(
    'parseSessionNeighborServerResult',
    (input) => parseSessionNeighborServerResult(input, neighborRequest),
    serverInputs(neighbors, neighbors.requestFingerprint),
  ),
  ...casesFor(
    'parseSessionLookupServerResult',
    (input) => parseSessionLookupServerResult(input, lookupRequest),
    serverInputs(lookup, lookup.requestFingerprint),
  ),
  ...casesFor(
    'sessionQueryFingerprint',
    (input) => sessionQueryFingerprint(input as SessionQueryRequest),
    fingerprintInputs(),
  ),
  ...casesFor(
    'sessionCampaignChildrenFingerprint',
    (input) => sessionCampaignChildrenFingerprint({ campaignKey: 'k', query: input as SessionQueryRequest }),
    fingerprintInputs(),
  ),
  ...casesFor(
    'sessionNeighborFingerprint',
    (input) => sessionNeighborFingerprint({ query: input as SessionQueryRequest, rowId: 'r' }),
    fingerprintInputs(),
  ),
  ...casesFor(
    'sessionLookupFingerprint',
    (input) => sessionLookupFingerprint(input as SessionLookupRequest),
    lookupInputs().slice(0, 3),
  ),
];

/** The request inputs, for the contract parity test (plan 148, packet C2 step 4). */
export const sessionQueryRequestContractInputs = () => ({
  children: childrenInputs(),
  lookup: lookupInputs(),
  neighbor: neighborInputs(),
  query: requestInputs(),
});
