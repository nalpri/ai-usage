import type { JsonValue } from '../digest';
import { NO_EFFECTS, type Observation, recordOf, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { answersOf, effectsOfActions, type Row, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { claudeTranscript, engineRequest, machineFiles, UNPRICED_MODEL } from './synthetic';

const FIRST_COLLECTION = '2026-07-15T10:00:00.000Z';
const SECOND_COLLECTION = '2026-07-15T12:00:00.000Z';
/** Past the term that the second collection left the first revision. Nobody has removed it yet. */
const FIRST_IS_OVER = '2026-07-15T13:00:00.000Z';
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

const MANIFEST = { calls: [{ input: {}, procedure: 'report.revisionManifest' }], kind: 'procedures' } as const;

interface PageOptions {
  readonly cursor?: JsonValue;
  readonly pageSize?: number;
  readonly query?: string;
}

const sessionPage = (revision: JsonValue, options: PageOptions = {}) => ({
  answered: [...(revision === NEVER_PUBLISHED ? [] : ['revision']), ...('cursor' in options ? ['cursor'] : [])],
  input: {
    cursor: options.cursor ?? null,
    filters: { fields: {}, harness: [], machine: [], query: options.query ?? '' },
    pageSize: options.pageSize ?? 10,
    range: { from: null, to: null },
    revision,
    sort: [{ desc: true, id: 'date' }],
  },
  procedure: 'session.page',
});

const publishedRevision = (result: JsonValue): JsonValue =>
  valueAt(result, ['answers', 0, 'value', 'manifest', 'revision']) ?? null;

const PAGE_ACTIONS = ['pages', 'next-page', 'pages-again'];

/**
 * What the application calls each question. The page computes it from the filters, the order and the page size, and
 * drops an answer that names another one, so another implementation spells it the same way.
 */
const QUESTIONS = {
  all: 'session-query-v1:cb9268fad4596be3',
  oneAtATime: 'session-query-v1:22a44dc463adabcf',
  search: 'session-query-v1:6a68c563e64e13a6',
};

type NameRevision = (value: JsonValue | undefined) => JsonValue;

/** Names for the two served revisions. A reader drops a page that names another one than its own. */
const revisionNames = (observation: Observation): NameRevision => {
  const revisions = ['first', 'second'].map((name) => {
    const { result } = recordOf(observation, `${name}-manifest`);
    return [publishedRevision(result), name] as const;
  });
  return (value) => revisions.find(([id]) => id !== null && id === value)?.[1] ?? null;
};

/** Which question and which revision a page says it answers, in the answer and again in its data. */
const identityOf = (answer: JsonValue, nameRevision: NameRevision): JsonValue => ({
  ok: valueAt(answer, ['value', 'ok']) ?? null,
  question: valueAt(answer, ['value', 'requestFingerprint']) ?? null,
  questionOfData: valueAt(answer, ['value', 'data', 'requestFingerprint']) ?? null,
  revision: nameRevision(valueAt(answer, ['value', 'revision'])),
  revisionOfData: nameRevision(valueAt(answer, ['value', 'data', 'revision'])),
  status: valueAt(answer, ['status']) ?? null,
});

const answering = (revision: string, question: string) => ({
  ok: true,
  question,
  questionOfData: question,
  revision,
  revisionOfData: revision,
  status: 200,
});

/** What a reader learns from one page: every Session with its measures, and whether another page follows. */
const readPage = (answer: JsonValue): JsonValue => {
  const data = valueAt(answer, ['value', 'data']) ?? null;
  const items = (valueAt(data, ['items']) ?? []) as readonly Row[];
  return {
    hasMore: (valueAt(data, ['nextCursor']) ?? null) !== null,
    items: valueAt(data, ['itemCount']) ?? null,
    sessions: items.map((item) => ({
      calls: valueAt(item, ['row', 'calls']) ?? null,
      freshTokens: valueAt(item, ['row', 'freshTokens']) ?? null,
      id: valueAt(item, ['row', 'source', 'sourceSessionId']) ?? null,
      price: valueAt(item, ['row', 'priceMeasurement']) ?? null,
    })),
    total: valueAt(data, ['sessionCount']) ?? null,
  };
};

const pagesOf = (observation: Observation, action: string): JsonValue[] => answersOf(observation, action).map(readPage);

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
const FIRST_PAGE = { hasMore: false, items: 2, sessions: [ROWS.unpriced, ROWS.repeated], total: 2 };

const READS = [
  'first-manifest',
  'pages',
  'next-page',
  'second-manifest',
  'pages-again',
  'unknown-revision',
  'expired-revision',
];

const refusalIn = (observation: Observation, action: string): JsonValue => {
  const [answer = {}] = answersOf(observation, action);
  return {
    ok: valueAt(answer, ['value', 'ok']) ?? null,
    status: answer.status ?? null,
    tag: valueAt(answer, ['value', 'error', 'tag']) ?? null,
  };
};
const REFUSED = { ok: false, status: 200, tag: 'RevisionExpired' };

/** A report read names a served revision. It answers from that revision after a newer one, or not at all. */
export const reportPinnedRevision: Scenario = {
  cases: [
    ...sharedCases('report.pinned-revision'),
    {
      expected: [
        FIRST_PAGE,
        { hasMore: true, items: 2, sessions: [ROWS.unpriced], total: 2 },
        { hasMore: false, items: 0, sessions: [], total: 0 },
      ],
      id: 'report.pinned-revision/first-revision',
      project: (observation) => pagesOf(observation, 'pages'),
    },
    {
      expected: [{ hasMore: false, items: 2, sessions: [ROWS.repeated], total: 2 }],
      id: 'report.pinned-revision/next-page',
      project: (observation) => pagesOf(observation, 'next-page'),
    },
    {
      expected: [
        FIRST_PAGE,
        { hasMore: false, items: 3, sessions: [ROWS.later, ROWS.unpriced, ROWS.repeated], total: 3 },
      ],
      id: 'report.pinned-revision/after-a-newer-revision',
      project: (observation) => pagesOf(observation, 'pages-again'),
    },
    {
      // One question stays the same whichever revision or page of its answer is asked for.
      expected: [
        [
          answering('first', QUESTIONS.all),
          answering('first', QUESTIONS.oneAtATime),
          answering('first', QUESTIONS.search),
        ],
        [answering('first', QUESTIONS.oneAtATime)],
        [answering('first', QUESTIONS.all), answering('second', QUESTIONS.all)],
      ],
      id: 'report.pinned-revision/page-identity',
      project: (observation) => {
        const nameRevision = revisionNames(observation);
        return PAGE_ACTIONS.map((action) =>
          answersOf(observation, action).map((answer) => identityOf(answer, nameRevision)),
        );
      },
    },
    {
      expected: REFUSED,
      id: 'report.pinned-revision/unknown-revision',
      project: (observation) => refusalIn(observation, 'unknown-revision'),
    },
    {
      // The store still holds it, whole. Its term alone is over.
      expected: { refusal: REFUSED, stored: 2 },
      id: 'report.pinned-revision/expired-revision',
      project: (observation) => ({
        refusal: refusalIn(observation, 'expired-revision'),
        stored: rowsOf(observation, 'store', 'served_report_revisions').length,
      }),
    },
    {
      expected: READS.map(() => NO_EFFECTS),
      id: 'report.pinned-revision/read-effects',
      project: (observation) => effectsOfActions(observation, READS),
    },
  ],
  collects: ['collection.source/claude.sessions'],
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
    const answered = await play('pages', { calls: pages, kind: 'procedures' }, FIRST_COLLECTION);
    const cursor = valueAt(answered, ['answers', 1, 'value', 'data', 'nextCursor']) ?? null;
    const next = [sessionPage(first, { cursor, pageSize: 1 })];
    await play('next-page', { calls: next, kind: 'procedures' }, FIRST_COLLECTION);
    await write(claudeTranscript(LATER));
    await play('second-collection', collection(2), SECOND_COLLECTION);
    const second = publishedRevision(await play('second-manifest', MANIFEST, SECOND_COLLECTION));
    await play(
      'pages-again',
      { calls: [sessionPage(first), sessionPage(second)], kind: 'procedures' },
      SECOND_COLLECTION,
    );
    await play('unknown-revision', { calls: [sessionPage(NEVER_PUBLISHED)], kind: 'procedures' }, SECOND_COLLECTION);
    await play('expired-revision', { calls: [sessionPage(first)], kind: 'procedures' }, FIRST_IS_OVER);
    await play('store', { kind: 'store' }, FIRST_IS_OVER);
  },
};
