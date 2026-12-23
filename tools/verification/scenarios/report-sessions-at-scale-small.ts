import type { JsonValue } from '../digest';
import {
  type HttpRequest,
  NO_EFFECTS,
  type Observation,
  type ProcedureCall,
  recordOf,
  valueAt,
} from '../replay/action';
import { procedureRequest } from '../replay/procedures';
import type { Scenario } from '../replay/replay';
import type { Fixture } from '../sandbox/fixture';
import { answersOf, effectsOfActions, type Row } from './projections';
import { sharedCases } from './shared-cases';
import { engineRequest, MACHINE, machineFiles, PRICED_MODEL, UNPRICED_MODEL } from './synthetic';
import { claudeAnswer, claudeFile, claudeLines, claudeRequest } from './synthetic-claude';

const COLLECTED = '2026-07-12T12:00:00.000Z';
const FIRST_AT = Date.parse('2026-06-05T00:00:00.000Z');
const THREE_HOURS = 3 * 3_600_000;
const NEVER_PUBLISHED = '40000000-0000-4000-8000-000000000001';
const NO_ROW = 'session-row-v1:0000000000000000';

/** Names that a search may take for one another: composed and not, dotted, with another capital, or with a pattern in it. */
const TELLING_PROJECTS = ['Éclair', 'E\u0301clair', 'İstanbul', 'ΟΔΟΣ', '設計', 'straße', 'sail-⛵', '100%_done'];
const PROJECTS = [
  ...TELLING_PROJECTS,
  ...Array.from({ length: 20 - TELLING_PROJECTS.length }, (_, index) => `project-${String(index).padStart(2, '0')}`),
];

interface Asked {
  readonly at: number;
  readonly id: string;
  /** Its number. The input tokens tell it, so that an answer is read without knowing how rows are named. */
  readonly input: number;
  readonly model: string;
  readonly project: string;
}

/** The Session whose transcript names no model. */
const NAMELESS = 5;

const modelOf = (index: number): string => {
  if (index === NAMELESS) {
    return '';
  }
  return index % 7 === 0 ? UNPRICED_MODEL : PRICED_MODEL;
};

/** One Session every three hours. Each day begins with one at midnight. */
const SESSIONS: readonly Asked[] = Array.from({ length: 300 }, (_, index) => ({
  at: FIRST_AT + index * THREE_HOURS,
  id: `80000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  input: 1000 + index,
  model: modelOf(index),
  project: PROJECTS[index % PROJECTS.length] ?? '',
}));

const PARENT = SESSIONS[290] as Asked;
const CHILDREN: readonly Asked[] = Array.from({ length: 5 }, (_, index) => ({
  ...PARENT,
  at: PARENT.at + index * 60_000,
  id: `agent-child-${index}`,
  input: 5000 + index,
}));
const CAMPAIGN = `${MACHINE.id}:claude:${PARENT.id}`;

const transcript = ({ at, id, input, model, project }: Asked, parent?: string): Fixture['files'] => {
  const askedAt = new Date(at).toISOString();
  const session = parent ?? id;
  const placed = { cwd: `/work/${project}`, ...(parent === undefined ? {} : { agentId: id, isSidechain: true }) };
  const lines = [
    { ...claudeRequest(session, askedAt, 'Synthetic request'), ...placed },
    { ...claudeAnswer(session, { at: askedAt, id, model, usage: { input, output: 10 } }), ...placed },
  ];
  const name = parent === undefined ? `${id}.jsonl` : `${parent}/subagents/${id}.jsonl`;
  return claudeFile(name, claudeLines(lines), askedAt);
};

interface Asking {
  readonly cursor?: JsonValue;
  readonly desc?: boolean;
  readonly filters?: Row;
  readonly pageSize?: number;
  readonly range?: Row;
  readonly sort?: string;
}

const scope = (revision: JsonValue, { filters, range = { from: null, to: null } }: Asking = {}) => ({
  filters: { fields: {}, harness: [], machine: [], query: '', ...filters },
  range,
  revision,
});

const query = (revision: JsonValue, asking: Asking = {}) => ({
  cursor: asking.cursor ?? null,
  ...scope(revision, asking),
  pageSize: asking.pageSize ?? 3,
  sort: [{ desc: asking.desc ?? true, id: asking.sort ?? 'date' }],
});

/** One question, and what the synthetic Sessions say the answer is. */
interface Question {
  readonly asking: Asking;
  /** One for each campaign, when that is fewer than the Sessions. */
  readonly lines?: number;
  /** The first lines, in order, each by the input tokens of the Sessions it is made of. */
  readonly shown: readonly number[];
  readonly total: number;
}

const projectNamed = (name: string) => `source:${MACHINE.id}|/work/${name}`;

/** Each project has one Session in twenty. The newest come first. */
const inProject = (index: number): Pick<Question, 'shown' | 'total'> => ({
  shown: [1280, 1260, 1240].map((newest) => newest + index),
  total: 15,
});
const NOTHING = { shown: [], total: 0 };

const QUESTIONS: Readonly<Record<string, Question>> = {
  'a composed letter': { asking: { filters: { query: 'ÉCLAIR' } }, ...inProject(0) },
  'a day of the week and an hour': {
    asking: { filters: { localTimeCell: { hour: 0, weekday: 3 } } },
    shown: [1272, 1216, 1160],
    total: 5,
  },
  'a decomposed letter': { asking: { filters: { query: 'e\u0301clair' } }, ...inProject(1) },
  'a dotted capital without its dot': { asking: { filters: { query: 'istanbul' } }, ...NOTHING },
  'a last letter with a form of its own': { asking: { filters: { query: 'οδος' } }, ...inProject(3) },
  'a letter that is written as two elsewhere': { asking: { filters: { query: 'STRASSE' } }, ...NOTHING },
  'a model that was not written': {
    asking: { filters: { fields: { model: 'unknown' } } },
    shown: [1000 + NAMELESS],
    total: 1,
  },
  'none that another Session launched': {
    asking: { filters: { origin: ['human'] } },
    shown: [1299, 1298, 1297],
    total: 300,
  },
  'only those that another Session launched': {
    asking: { filters: { origin: ['subagent'] } },
    lines: 1,
    shown: [5000 + 5001 + 5002 + 5003 + 5004],
    total: 5,
  },
  // From the first instant of the day to the last. The Session of the next midnight is out.
  'one day': {
    asking: { range: { from: '2026-07-01T00:00:00.000Z', to: '2026-07-01T23:59:59.999Z' } },
    shown: [1215, 1214, 1213],
    total: 8,
  },
  'one instant': {
    asking: { range: { from: '2026-07-01T00:00:00.000Z', to: '2026-07-01T00:00:00.000Z' } },
    shown: [1208],
    total: 1,
  },
  'signs of a pattern': { asking: { filters: { query: '%_' } }, ...inProject(7) },
  'smallest first': { asking: { desc: false, sort: 'tokIn' }, lines: 300, shown: [1000, 1001, 1002], total: 305 },
  'a tool nobody used': { asking: { filters: { harness: ['Codex'] } }, ...NOTHING },
  // The children of a Session are told within its line, and are counted.
  everything: { asking: {}, lines: 300, shown: [1299, 1298, 1297], total: 305 },
  'two filters': {
    asking: { filters: { fields: { model: UNPRICED_MODEL, project: projectNamed('project-00') } } },
    shown: [1168, 1028],
    total: 2,
  },
  'two projects': {
    asking: { filters: { fields: { project: [projectNamed('project-00'), projectNamed('project-01')] } } },
    shown: [1289, 1288, 1269],
    total: 30,
  },
};

const page = (revision: JsonValue, asking: Asking = {}): ProcedureCall => ({
  answered: ['revision', ...('cursor' in asking ? ['cursor'] : [])],
  input: query(revision, asking),
  procedure: 'session.page',
});

const read = (procedure: string, input: ProcedureCall['input'] = {}): HttpRequest =>
  procedureRequest('GET', { input, procedure });

const activity = (range: string): HttpRequest =>
  read('report.activityRange', { harness: [], machine: [], origin: [], range });

const CURRENT: Readonly<Record<string, HttpRequest>> = {
  manifest: read('report.revisionManifest'),
  'one day': activity('2026-07-01..2026-07-01'),
  'seven days': activity('7d'),
  'names of campaigns': read('campaign.labelOverrides'),
  'no such period': activity('last week'),
  'names asked the wrong way': procedureRequest('POST', { input: {}, procedure: 'campaign.labelOverrides' }),
  'bootstrap asked the wrong way': procedureRequest('POST', { input: {}, procedure: 'report.revisionBootstrap' }),
};

/** The aggregates of a revision that is none, and one asked with a period that is none. */
const REFUSED_AGGREGATES: readonly ProcedureCall[] = [
  ...['day', 'fortnight'].map((granularity) => ({
    input: { includeAdvanced: true, query: scope(NEVER_PUBLISHED), timeline: { dimension: 'model', granularity } },
    procedure: 'report.focusedOverview',
  })),
  { input: { query: scope(NEVER_PUBLISHED) }, procedure: 'report.focusedBreakdown' },
  { input: { revision: NEVER_PUBLISHED }, procedure: 'report.focusedSupport' },
];

const about = (procedure: string, rowId: JsonValue, revision: JsonValue): ProcedureCall => ({
  answered: ['revision', 'rowId'],
  input: { revision, rowId },
  procedure,
});

const neighbours = (rowId: JsonValue, revision: JsonValue, asking?: Asking): ProcedureCall => ({
  answered: ['query', 'rowId'],
  input: { query: query(revision, asking), rowId },
  procedure: 'session.neighbors',
});

const childrenOf = (campaignKey: string, revision: JsonValue, asking?: Asking): ProcedureCall => ({
  answered: ['query'],
  input: { campaignKey, query: query(revision, asking) },
  procedure: 'session.campaignChildren',
});

/** What a page of Sessions leads to: `rows` are those it listed, and `next` is where it ended. */
const followedCalls = (
  revision: JsonValue,
  rows: readonly JsonValue[],
  next: JsonValue,
): Record<string, ProcedureCall> => {
  const [newest = null, , third = null] = rows;
  const child = { harness: 'Claude Code', machineId: MACHINE.id, sourceSessionId: CHILDREN[3]?.id ?? null };
  return {
    'next page': page(revision, { cursor: next }),
    'next page of another question': page(revision, { cursor: next, desc: false }),
    'no such page': page(revision, { cursor: 'nonsense' }),
    'no such size': page(revision, { pageSize: 0 }),
    'page of no revision': page(NEVER_PUBLISHED),
    'by row': about('session.lookup', third, revision),
    'by source': {
      answered: ['revision'],
      input: { revision, rowId: NO_ROW, source: child },
      procedure: 'session.lookup',
    },
    'no such row': about('session.lookup', NO_ROW, revision),
    'row of no revision': about('session.lookup', third, NEVER_PUBLISHED),
    'beside the newest': neighbours(newest, revision),
    'beside the third': neighbours(third, revision),
    'beside one that is filtered out': neighbours(third, revision, { filters: { query: 'project-00' } }),
    'beside one of no revision': neighbours(third, NEVER_PUBLISHED),
    children: childrenOf(CAMPAIGN, revision, { pageSize: 10 }),
    'two smallest children': childrenOf(CAMPAIGN, revision, { desc: false, pageSize: 2, sort: 'tokIn' }),
    'children of nobody': childrenOf('nobody', revision),
    'children of no revision': childrenOf(CAMPAIGN, NEVER_PUBLISHED),
    detail: about('session.detail', third, revision),
    'detail of no row': about('session.detail', NO_ROW, revision),
    repository: about('session.vcs', third, revision),
    'repository of no row': about('session.vcs', NO_ROW, revision),
  };
};
const FOLLOWED = Object.keys(followedCalls(null, [], null));

const sessionNumber = (row: JsonValue | undefined): JsonValue =>
  row === undefined || row === null ? null : (valueAt(row, ['tokIn']) ?? null);

/** Why a question was not answered: the name of the error within the answer, or of the one in its place. */
const refusalOf = (answer: JsonValue): Row | undefined => {
  const status = valueAt(answer, ['status']) ?? null;
  const reason = [
    ['value', 'error', 'tag'],
    ['value', 'reason'],
    ['value', 'code'],
    ['body', 'json', 'code'],
    ['body', 'error', 'tag'],
  ]
    .map((keys) => valueAt(answer, keys))
    .find((value) => value !== undefined);
  return reason === undefined ? undefined : { reason, status };
};

/** What one answer tells of Sessions, by the numbers of the Sessions. */
const toldBy = (answer: JsonValue): JsonValue => {
  const refusal = refusalOf(answer);
  if (refusal !== undefined) {
    return refusal;
  }
  const data = valueAt(answer, ['value', 'data']) ?? valueAt(answer, ['value']) ?? null;
  const items = valueAt(data, ['items']);
  if (Array.isArray(items)) {
    return {
      lines: valueAt(data, ['itemCount']) ?? null,
      more: valueAt(data, ['nextCursor']) !== null,
      shown: items.map((item) => sessionNumber(valueAt(item, ['row']) ?? item)),
      total: valueAt(data, ['sessionCount']) ?? null,
    };
  }
  if (valueAt(data, ['previous']) !== undefined) {
    return {
      found: valueAt(data, ['found']) ?? null,
      next: sessionNumber(valueAt(data, ['next'])),
      previous: sessionNumber(valueAt(data, ['previous'])),
    };
  }
  if (valueAt(data, ['consistency']) !== undefined) {
    return {
      consistency: valueAt(data, ['consistency', 'status']) ?? null,
      of: valueAt(data, ['detail', 'sourceSessionId']) ?? null,
    };
  }
  return { found: valueAt(data, ['found']) ?? null, session: sessionNumber(valueAt(data, ['row'])) };
};

const named = (names: readonly string[], answers: readonly JsonValue[]): Row =>
  Object.fromEntries(names.map((name, index) => [name, toldBy(answers[index] ?? null)]));

const REFUSED = { reason: 'RevisionExpired', status: 200 };
const FAILED = { reason: 'QueryFailed', status: 200 };
const WRONG_WAY = { reason: 'MethodNotAllowed', status: 405 };
const INVALID = { reason: 'BAD_REQUEST', status: 400 };

const responseTo = (observation: Observation, action: string, index: number): JsonValue =>
  valueAt(recordOf(observation, action).result, ['responses', index]) ?? null;

const currentAnswer = (observation: Observation, name: string): JsonValue =>
  responseTo(observation, 'current', Object.keys(CURRENT).indexOf(name));

/** How many Sessions each day of a period has, and the hours of the first day that have one. */
const activityIn = (answer: JsonValue): JsonValue => {
  const range = valueAt(answer, ['body', 'json', 'range']) ?? null;
  const cells = (valueAt(range, ['cells']) ?? []) as readonly (readonly [number, number, number])[];
  const days = new Map<number, number>();
  for (const [day, , sessions] of cells) {
    days.set(day, (days.get(day) ?? 0) + sessions);
  }
  return {
    days: [...days.values()],
    from: valueAt(range, ['from']) ?? null,
    hours: cells.filter(([day]) => day === 0).map(([, hour]) => hour),
    to: valueAt(range, ['to']) ?? null,
  };
};

const listIn = (value: JsonValue, keys: readonly string[]): readonly Row[] => {
  const found = valueAt(value, [...keys]);
  return (Array.isArray(found) ? found : []) as readonly Row[];
};

const READS = ['current', 'pages', 'followed', 'aggregates'];

export const reportSessionsAtScaleSmall: Scenario = {
  cases: [
    ...sharedCases('report.sessions-at-scale-small', {
      files: [
        {
          action: 'named',
          change: 'added',
          content: { campaignLabelOverrides: [{ campaignKey: CAMPAIGN, label: 'Night shift' }] },
          kind: 'file',
          mode: '600',
          path: '<home>/.config/ai-usage/config.json',
        },
      ],
    }),
    {
      expected: Object.fromEntries(
        Object.entries(QUESTIONS).map(([name, { shown, total, lines = total }]) => [
          name,
          { lines, more: lines > shown.length, shown: [...shown], total },
        ]),
      ),
      id: 'report.sessions-at-scale-small/pages',
      project: (observation) => named(Object.keys(QUESTIONS), answersOf(observation, 'pages')),
    },
    {
      expected: {
        'beside one of no revision': REFUSED,
        'beside one that is filtered out': { found: false, next: null, previous: null },
        'beside the newest': { found: true, next: 1298, previous: null },
        'beside the third': { found: true, next: 1296, previous: 1298 },
        'by row': { found: true, session: 1297 },
        'by source': { found: true, session: 5003 },
        children: { lines: 5, more: false, shown: [5004, 5003, 5002, 5001, 5000], total: 5 },
        'children of no revision': REFUSED,
        'children of nobody': { lines: 0, more: false, shown: [], total: 0 },
        detail: { consistency: 'matches-report', of: '80000000-0000-4000-8000-000000000297' },
        'detail of no row': { reason: 'report-row-not-found', status: 200 },
        'next page': { lines: 300, more: true, shown: [1296, 1295, 1294], total: 305 },
        'next page of another question': FAILED,
        'no such page': FAILED,
        'no such row': { found: false, session: null },
        'no such size': INVALID,
        'page of no revision': REFUSED,
        repository: { reason: 'provenance-unavailable', status: 200 },
        'repository of no row': { reason: 'provenance-unavailable', status: 200 },
        'row of no revision': REFUSED,
        'two smallest children': { lines: 5, more: true, shown: [5000, 5001], total: 5 },
      },
      id: 'report.sessions-at-scale-small/followed',
      project: (observation) => named(FOLLOWED, answersOf(observation, 'followed')),
    },
    {
      expected: {
        generatedAt: COLLECTED,
        names: [],
        refused: [INVALID, WRONG_WAY, WRONG_WAY],
      },
      id: 'report.sessions-at-scale-small/current-revision',
      project: (observation) => ({
        generatedAt:
          valueAt(currentAnswer(observation, 'manifest'), ['body', 'json', 'manifest', 'generatedAt']) ?? null,
        names:
          valueAt(currentAnswer(observation, 'names of campaigns'), ['body', 'json', 'campaignLabelOverrides']) ?? null,
        refused: ['no such period', 'names asked the wrong way', 'bootstrap asked the wrong way'].map(
          (name) => refusalOf(currentAnswer(observation, name)) ?? null,
        ),
      }),
    },
    {
      // Seven days end with the running one and begin with the whole of the first. The children count on their day.
      expected: {
        day: { days: [8], from: '2026-07-01', hours: [0, 3, 6, 9, 12, 15, 18, 21], to: '2026-07-01' },
        week: {
          days: [8, 8, 8, 8, 8, 8, 13, 4],
          from: '2026-07-05',
          hours: [0, 3, 6, 9, 12, 15, 18, 21],
          to: '2026-07-12',
        },
      },
      id: 'report.sessions-at-scale-small/activity',
      project: (observation) => ({
        day: activityIn(currentAnswer(observation, 'one day')),
        week: activityIn(currentAnswer(observation, 'seven days')),
      }),
    },
    {
      expected: [REFUSED, INVALID, REFUSED, REFUSED],
      id: 'report.sessions-at-scale-small/refused-aggregates',
      project: (observation) => answersOf(observation, 'aggregates').map((answer) => refusalOf(answer) ?? null),
    },
    {
      expected: { refused: INVALID, stored: [{ campaignKey: CAMPAIGN, label: 'Night shift' }] },
      id: 'report.sessions-at-scale-small/campaign-name',
      project: (observation) => ({
        refused: refusalOf(responseTo(observation, 'named', 1)) ?? null,
        stored: valueAt(responseTo(observation, 'names', 0), ['body', 'json', 'campaignLabelOverrides']) ?? null,
      }),
    },
    {
      expected: READS.map(() => NO_EFFECTS),
      id: 'report.sessions-at-scale-small/read-effects',
      project: (observation) => effectsOfActions(observation, READS),
    },
  ],
  collects: ['collection.source/claude.sessions'],
  fixture: {
    files: {
      ...machineFiles,
      ...Object.assign({}, ...SESSIONS.map((session) => transcript(session))),
      ...Object.assign({}, ...CHILDREN.map((child) => transcript(child, PARENT.id))),
    },
    id: 'report.sessions-at-scale-small',
    tools: {},
    version: 1,
  },
  id: 'report.sessions-at-scale-small',
  perform: async ({ play }) => {
    const collect = { command: 'collect-fresh-report', harness: 'claude', includeCursor: false };
    await play('collect', { kind: 'engine-once', request: engineRequest(1, collect) }, COLLECTED);
    const current = await play('current', { kind: 'web', requests: Object.values(CURRENT) }, COLLECTED);
    const revision = valueAt(current, ['responses', 0, 'body', 'json', 'manifest', 'revision']) ?? null;
    const calls = Object.values(QUESTIONS).map(({ asking }) => page(revision, asking));
    const pages = await play('pages', { calls, kind: 'procedures' }, COLLECTED);
    const newest = valueAt(pages, ['answers', Object.keys(QUESTIONS).indexOf('everything'), 'value', 'data']) ?? null;
    const rows = listIn(newest, ['items']).map((item) => valueAt(item, ['row', 'rowId']) ?? null);
    const followed = followedCalls(revision, rows, valueAt(newest, ['nextCursor']) ?? null);
    await play('followed', { calls: Object.values(followed), kind: 'procedures' }, COLLECTED);
    await play('aggregates', { calls: REFUSED_AGGREGATES, kind: 'procedures' }, COLLECTED);
    const naming = [' Night shift ', ''].map((label) =>
      procedureRequest('POST', { input: { campaignKey: CAMPAIGN, label }, procedure: 'campaign.setLabelOverride' }),
    );
    await play('named', { besideEngine: true, kind: 'web', requests: naming }, COLLECTED);
    await play('names', { kind: 'web', requests: [read('campaign.labelOverrides')] }, COLLECTED);
  },
};
