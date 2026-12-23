import type { JsonValue } from '../digest';
import { type Observation, recordOf, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { effectsOfActions, type Row, responsesOf } from './projections';
import { claudeTranscript, engineRequest, machineFiles, procedureCall, UNPRICED_MODEL } from './synthetic';

const FIRST_COLLECTION = '2026-07-15T10:00:00.000Z';
const SECOND_COLLECTION = '2026-07-15T12:00:00.000Z';
const NEVER_PUBLISHED = '40000000-0000-4000-8000-000000000001';

const REPEATED = {
  at: '2026-07-14T09:00:00.000Z',
  id: '30000000-0000-4000-8000-000000000001',
  inputTokens: 1000,
  outputTokens: 100,
  timesWritten: 2,
};
const UNPRICED = {
  at: '2026-07-15T09:00:00.000Z',
  id: '30000000-0000-4000-8000-000000000002',
  inputTokens: 2000,
  model: UNPRICED_MODEL,
  outputTokens: 200,
};
const LATER = {
  at: '2026-07-15T11:00:00.000Z',
  id: '30000000-0000-4000-8000-000000000003',
  inputTokens: 4000,
  outputTokens: 400,
};

const collection = (sequence: number) => {
  const command = { command: 'collect-fresh-report', harness: null, includeCursor: false };
  return { kind: 'engine-once', request: engineRequest(sequence, command) } as const;
};

const MANIFEST = { kind: 'web', requests: [procedureCall('GET', 'report.revisionManifest')] } as const;

const sessionPage = (revision: JsonValue, options: { readonly pageSize?: number; readonly query?: string } = {}) =>
  procedureCall('POST', 'session.page', {
    cursor: null,
    filters: { fields: {}, harness: [], machine: [], query: options.query ?? '' },
    pageSize: options.pageSize ?? 10,
    range: { from: null, to: null },
    revision,
    sort: [{ desc: true, id: 'date' }],
  });

const publishedRevision = (web: JsonValue): JsonValue =>
  valueAt(web, ['responses', 0, 'body', 'json', 'manifest', 'revision']) ?? null;

/** What a reader learns from one page: which revision answered, and every Session with its measures. */
const readPage = (body: JsonValue): JsonValue => {
  const data = valueAt(body, ['json', 'data']) ?? null;
  const items = (valueAt(data, ['items']) ?? []) as readonly Row[];
  return {
    hasMore: (valueAt(data, ['nextCursor']) ?? null) !== null,
    sessions: items.map((item) => ({
      calls: valueAt(item, ['row', 'calls']) ?? null,
      freshTokens: valueAt(item, ['row', 'freshTokens']) ?? null,
      id: valueAt(item, ['row', 'source', 'sourceSessionId']) ?? null,
      price: valueAt(item, ['row', 'priceMeasurement']) ?? null,
    })),
    total: valueAt(data, ['sessionCount']) ?? null,
  };
};

const pagesOf = (observation: Observation, action: string): JsonValue[] =>
  responsesOf(observation, action).map(({ body }) => readPage(body));

const measured = (knownCost: number) => ({ knownCost, state: 'measured', unpricedFreshTokens: 0 });
const ROWS = {
  later: { calls: 1, freshTokens: 4400, id: LATER.id, price: measured(0.018) },
  repeated: { calls: 1, freshTokens: 1100, id: REPEATED.id, price: measured(0.0045) },
  unpriced: {
    calls: 1,
    freshTokens: 2200,
    id: UNPRICED.id,
    price: { knownCost: 0, state: 'partially measured', unpricedFreshTokens: 2200 },
  },
};
const FIRST_PAGE = { hasMore: false, sessions: [ROWS.unpriced, ROWS.repeated], total: 2 };

/** A report read names a served revision. It answers from that revision after a newer one, or not at all. */
export const reportPinnedRevision: Scenario = {
  cases: [
    {
      expected: [
        FIRST_PAGE,
        { hasMore: true, sessions: [ROWS.unpriced], total: 2 },
        { hasMore: false, sessions: [], total: 0 },
      ],
      id: 'report.pinned-revision/first-revision',
      project: (observation) => pagesOf(observation, 'pages'),
    },
    {
      expected: [FIRST_PAGE, { hasMore: false, sessions: [ROWS.later, ROWS.unpriced, ROWS.repeated], total: 3 }],
      id: 'report.pinned-revision/after-a-newer-revision',
      project: (observation) => pagesOf(observation, 'pages-again'),
    },
    {
      expected: { areDifferent: true, answers: ['first', 'second'] },
      id: 'report.pinned-revision/answering-revision',
      project: (observation) => {
        const names = ['first', 'second'];
        const published = names.map((name) => publishedRevision(recordOf(observation, `${name}-manifest`).result));
        const answers = responsesOf(observation, 'pages-again').map(({ body }) => {
          const revision = valueAt(body, ['json', 'data', 'revision']) ?? null;
          return names[published.indexOf(revision)] ?? null;
        });
        return { areDifferent: published[0] !== published[1], answers };
      },
    },
    {
      expected: { ok: false, status: 200, tag: 'RevisionExpired' },
      id: 'report.pinned-revision/unknown-revision',
      project: (observation) => {
        const { body, status } = responsesOf(observation, 'unknown-revision')[0] ?? { body: null, status: 0 };
        return {
          ok: valueAt(body, ['json', 'ok']) ?? null,
          status,
          tag: valueAt(body, ['json', 'error', 'tag']) ?? null,
        };
      },
    },
    {
      expected: [{ calls: 0, files: [] }],
      id: 'report.pinned-revision/read-effects',
      project: (observation) => effectsOfActions(observation, ['unknown-revision']),
    },
  ],
  fixture: {
    files: { ...machineFiles, ...claudeTranscript(REPEATED), ...claudeTranscript(UNPRICED) },
    id: 'report.pinned-revision',
    tools: {},
    version: 1,
  },
  id: 'report.pinned-revision',
  perform: async ({ play, write }) => {
    await play('first-collection', collection(1), FIRST_COLLECTION);
    const first = publishedRevision(await play('first-manifest', MANIFEST, FIRST_COLLECTION));
    const pages = [sessionPage(first), sessionPage(first, { pageSize: 1 }), sessionPage(first, { query: 'nothing' })];
    await play('pages', { kind: 'web', requests: pages }, FIRST_COLLECTION);
    await write(claudeTranscript(LATER));
    await play('second-collection', collection(2), SECOND_COLLECTION);
    const second = publishedRevision(await play('second-manifest', MANIFEST, SECOND_COLLECTION));
    await play('pages-again', { kind: 'web', requests: [sessionPage(first), sessionPage(second)] }, SECOND_COLLECTION);
    await play('unknown-revision', { kind: 'web', requests: [sessionPage(NEVER_PUBLISHED)] }, SECOND_COLLECTION);
    await play('store', { kind: 'store' }, SECOND_COLLECTION);
  },
};
