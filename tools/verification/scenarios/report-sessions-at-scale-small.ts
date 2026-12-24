import type { JsonValue } from '../digest';
import { NO_EFFECTS, type Observation, type ProcedureCall, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import type { Fixture } from '../sandbox/fixture';
import { answersOf, effectsOfActions, listIn, type Row } from './projections';
import { sharedCases } from './shared-cases';
import { stepsOf } from './step-results';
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
  readonly output: number;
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

/**
 * One Session every three hours. Each day begins with one at midnight. The output follows another order than the date,
 * and each value of it is that of two Sessions, a hundred and fifty apart.
 */
const SESSIONS: readonly Asked[] = Array.from({ length: 300 }, (_, index) => ({
  at: FIRST_AT + index * THREE_HOURS,
  id: `80000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  input: 1000 + index,
  model: modelOf(index),
  output: 10 + ((index * 7) % 150),
  project: PROJECTS[index % PROJECTS.length] ?? '',
}));

const PARENT = SESSIONS[290] as Asked;
/** A minute apart, and not in the order of what they used. */
const CHILDREN: readonly Asked[] = [5003, 5001, 5004, 5000, 5002].map((input, index) => ({
  ...PARENT,
  at: PARENT.at + index * 60_000,
  id: `agent-child-${index}`,
  input,
}));
const WITH_CHILDREN = 1290 + 5000 + 5001 + 5002 + 5003 + 5004;
const CAMPAIGN = `${MACHINE.id}:claude:${PARENT.id}`;

const transcript = ({ at, id, input, model, output, project }: Asked, parent?: string): Fixture['files'] => {
  const askedAt = new Date(at).toISOString();
  const session = parent ?? id;
  const placed = { cwd: `/work/${project}`, ...(parent === undefined ? {} : { agentId: id, isSidechain: true }) };
  const lines = [
    { ...claudeRequest(session, askedAt, 'Synthetic request'), ...placed },
    { ...claudeAnswer(session, { at: askedAt, id, model, usage: { input, output } }), ...placed },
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
  /** The lines of the next page, where there is one. */
  readonly next?: readonly number[];
  /** The first lines, in order, each by the input tokens of the Sessions it is made of. */
  readonly shown: readonly number[];
  readonly total: number;
}

const projectNamed = (name: string) => `source:${MACHINE.id}|/work/${name}`;

/** Each project has one Session in twenty. The newest come first. */
const inProject = (index: number): Pick<Question, 'next' | 'shown' | 'total'> => ({
  next: [1220, 1200, 1180].map((newest) => newest + index),
  shown: [1280, 1260, 1240].map((newest) => newest + index),
  total: 15,
});
const NOTHING = { shown: [], total: 0 };

const QUESTIONS: Readonly<Record<string, Question>> = {
  'a composed letter': { asking: { filters: { query: 'ÉCLAIR' } }, ...inProject(0) },
  'a day of the week and an hour': {
    asking: { filters: { localTimeCell: { hour: 0, weekday: 3 } } },
    next: [1104, 1048],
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
    next: [1296, 1295, 1294],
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
    next: [1212, 1211, 1210],
    shown: [1215, 1214, 1213],
    total: 8,
  },
  'one instant': {
    asking: { range: { from: '2026-07-01T00:00:00.000Z', to: '2026-07-01T00:00:00.000Z' } },
    shown: [1208],
    total: 1,
  },
  'signs of a pattern': { asking: { filters: { query: '%_' } }, ...inProject(7) },
  // The line of a Session counts what its children used.
  'largest first': {
    asking: { sort: 'tokIn' },
    lines: 300,
    next: [1297, 1296, 1295],
    shown: [WITH_CHILDREN, 1299, 1298],
    total: 305,
  },
  // Two Sessions wrote as little as each other: the third line and the fourth, which is on the next page.
  'least written first': {
    asking: { desc: false, sort: 'tokOut' },
    lines: 300,
    next: [1193, 1086, 1236],
    shown: [1000, 1150, 1043],
    total: 305,
  },
  'a tool nobody used': { asking: { filters: { harness: ['Codex'] } }, ...NOTHING },
  // The children of a Session are told within its line, and are counted.
  everything: { asking: {}, lines: 300, next: [1296, 1295, 1294], shown: [1299, 1298, 1297], total: 305 },
  'two filters': {
    asking: { filters: { fields: { model: UNPRICED_MODEL, project: projectNamed('project-00') } } },
    shown: [1168, 1028],
    total: 2,
  },
  'two projects': {
    asking: { filters: { fields: { project: [projectNamed('project-00'), projectNamed('project-01')] } } },
    next: [1268, 1249, 1248],
    shown: [1289, 1288, 1269],
    total: 30,
  },
};

/** The fields that repeat an answer. A revision that never was is no answer: the scenario chose it. */
const repeated = (revision: JsonValue, field: 'query.revision' | 'revision', others: readonly string[] = []) =>
  revision === NEVER_PUBLISHED ? others : [field, ...others];

const page = (revision: JsonValue, asking: Asking = {}, repeating: readonly string[] = []): ProcedureCall => ({
  answered: repeated(revision, 'revision', repeating),
  input: query(revision, asking),
  procedure: 'session.page',
});

const activity = (range: string): ProcedureCall => ({
  input: { harness: [], machine: [], origin: [], range },
  procedure: 'report.activityRange',
});
const NAMES: ProcedureCall = { input: {}, procedure: 'campaign.labelOverrides' };

const CURRENT: Readonly<Record<string, ProcedureCall>> = {
  manifest: { input: {}, procedure: 'report.revisionManifest' },
  'one day': activity('2026-07-01..2026-07-01'),
  'seven days': activity('7d'),
  'names of campaigns': NAMES,
};

const about = (procedure: string, rowId: JsonValue, revision: JsonValue): ProcedureCall => ({
  answered: repeated(revision, 'revision', rowId === NO_ROW ? [] : ['rowId']),
  input: { revision, rowId },
  procedure,
});

const neighbours = (rowId: JsonValue, revision: JsonValue, asking?: Asking): ProcedureCall => ({
  answered: repeated(revision, 'query.revision', ['rowId']),
  input: { query: query(revision, asking), rowId },
  procedure: 'session.neighbors',
});

const overview = (granularity: string): ProcedureCall => ({
  input: { includeAdvanced: true, query: scope(NEVER_PUBLISHED), timeline: { dimension: 'model', granularity } },
  procedure: 'report.focusedOverview',
});

const childrenOf = (
  campaignKey: string,
  revision: JsonValue,
  asking: Asking = {},
  repeating: readonly string[] = [],
): ProcedureCall => ({
  answered: repeated(revision, 'query.revision', repeating),
  input: { campaignKey, query: query(revision, asking) },
  procedure: 'session.campaignChildren',
});

const SMALLEST_CHILDREN: Asking = { desc: false, pageSize: 2, sort: 'tokIn' };

/** What a page of Sessions leads to: `rows` are those it listed. */
const followedCalls = (revision: JsonValue, rows: readonly JsonValue[]): Record<string, ProcedureCall> => {
  const [newest = null, , third = null] = rows;
  const child = { harness: 'Claude Code', machineId: MACHINE.id, sourceSessionId: CHILDREN[3]?.id ?? null };
  return {
    'by row': about('session.lookup', third, revision),
    'by source': {
      answered: ['revision'],
      input: { revision, rowId: NO_ROW, source: child },
      procedure: 'session.lookup',
    },
    'no such row': about('session.lookup', NO_ROW, revision),
    'beside the newest': neighbours(newest, revision),
    'beside the third': neighbours(third, revision),
    'beside one that is filtered out': neighbours(third, revision, { filters: { query: 'project-00' } }),
    children: childrenOf(CAMPAIGN, revision, { pageSize: 10 }),
    'smallest children': childrenOf(CAMPAIGN, revision, SMALLEST_CHILDREN),
    'children of nobody': childrenOf('nobody', revision),
    detail: about('session.detail', third, revision),
    repository: about('session.vcs', third, revision),
  };
};
const FOLLOWED = Object.keys(followedCalls(null, []));

/** The questions whose answer has a next page. */
const LONGER = Object.entries(QUESTIONS).filter(([, { next }]) => next !== undefined);

/** Every page that a cursor leads to, by the cursor of the page before. */
const nextPages = (
  revision: JsonValue,
  cursorAfter: (question: string) => JsonValue,
  childCursor: JsonValue,
): readonly ProcedureCall[] => [
  ...LONGER.map(([name, { asking }]) => page(revision, { ...asking, cursor: cursorAfter(name) }, ['cursor'])),
  childrenOf(CAMPAIGN, revision, { ...SMALLEST_CHILDREN, cursor: childCursor }, ['query.cursor']),
];

/** The numbers of the Sessions of which this holds, by their place in time. */
const numbersWhere = (holds: (index: number) => boolean): number[] =>
  SESSIONS.flatMap(({ input }, index) => (holds(index) ? [input] : []));
const inProjects = (...places: readonly number[]): number[] =>
  numbersWhere((index) => places.includes(index % PROJECTS.length));
/** The line of the parent counts what its children used. */
const EVERY_LINE = numbersWhere(() => true).map((input) => (input === PARENT.input ? WITH_CHILDREN : input));

/** Every line of each question that has a next page, in whatever order. */
const WHOLE: Readonly<Record<string, readonly number[]>> = {
  'a composed letter': inProjects(0),
  'a day of the week and an hour': numbersWhere((index) => index % 56 === 48),
  'a decomposed letter': inProjects(1),
  'a last letter with a form of its own': inProjects(3),
  'none that another Session launched': numbersWhere(() => true),
  'one day': numbersWhere((index) => index >= 208 && index < 216),
  'signs of a pattern': inProjects(7),
  'largest first': EVERY_LINE,
  'least written first': EVERY_LINE,
  everything: EVERY_LINE,
  'two projects': inProjects(8, 9),
  children: CHILDREN.map(({ input }) => input),
};
/** So many lines that the list ends on its third or fourth page, which only a cursor of a later page leads to. */
const sizeOf = (name: string): number => Math.ceil((WHOLE[name]?.length ?? 0) / 3.5);
const LISTS_BY_ROUND: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
  [1, 2, 3, 4].map((round) => [
    `whole-${round}`,
    Object.entries(WHOLE).flatMap(([name, lines]) => (Math.ceil(lines.length / sizeOf(name)) >= round ? [name] : [])),
  ]),
);
const partOf = (name: string, revision: JsonValue, cursor: JsonValue): ProcedureCall => {
  const asking = { ...QUESTIONS[name]?.asking, cursor, pageSize: sizeOf(name) };
  return name === 'children'
    ? childrenOf(CAMPAIGN, revision, asking, ['query.cursor'])
    : page(revision, asking, ['cursor']);
};

/** Questions that have no answer. `row` and `next` are those that a page listed and ended with. */
const refusedCalls = (revision: JsonValue, row: JsonValue, next: JsonValue): Record<string, ProcedureCall> => ({
  'next page of another question': page(revision, { cursor: next, desc: false }, ['cursor']),
  'no such page': page(revision, { cursor: 'nonsense' }),
  'no such size': page(revision, { pageSize: 0 }),
  'page of no revision': page(NEVER_PUBLISHED),
  'row of no revision': about('session.lookup', row, NEVER_PUBLISHED),
  'beside one of no revision': neighbours(row, NEVER_PUBLISHED),
  'children of no revision': childrenOf(CAMPAIGN, NEVER_PUBLISHED),
  'detail of no row': about('session.detail', NO_ROW, revision),
  'repository of no row': about('session.vcs', NO_ROW, revision),
  'no such period': activity('last week'),
  'overview of no revision': overview('day'),
  'overview by a period that is none': overview('fortnight'),
  'breakdown of no revision': { input: { query: scope(NEVER_PUBLISHED) }, procedure: 'report.focusedBreakdown' },
  'support of no revision': { input: { revision: NEVER_PUBLISHED }, procedure: 'report.focusedSupport' },
});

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

/** Whether an answer says that more follows. One that says nothing about it is no last page. */
const isLonger = (data: JsonValue): JsonValue => {
  const cursor = valueAt(data, ['nextCursor']);
  if (cursor === null) {
    return false;
  }
  return typeof cursor === 'string' ? true : 'not said';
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
      more: isLonger(data),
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

/** What a list told once every cursor of it was followed: its lines in the order of their numbers, and where it ended. */
const toldInWhole = (observation: Observation, name: string): JsonValue => {
  const pages = Object.entries(LISTS_BY_ROUND).flatMap(([round, names]) =>
    names.includes(name)
      ? [valueAt(answersOf(observation, round)[names.indexOf(name)] ?? null, ['value', 'data']) ?? null]
      : [],
  );
  return {
    lines: pages
      .flatMap((data) => listIn(data, ['items']).map((item) => sessionNumber(valueAt(item, ['row']) ?? item)))
      .sort((one, other) => Number(one) - Number(other)),
    more: pages.map(isLonger),
  };
};

const named = (names: readonly string[], answers: readonly JsonValue[]): Row =>
  Object.fromEntries(names.map((name, index) => [name, toldBy(answers[index] ?? null)]));

const REFUSED = { reason: 'RevisionExpired', status: 200 };
const FAILED = { reason: 'QueryFailed', status: 200 };
const NO_PROVENANCE = { reason: 'provenance-unavailable', status: 200 };
const INVALID = { reason: 'BAD_REQUEST', status: 400 };

const currentAnswer = (observation: Observation, name: string): JsonValue =>
  answersOf(observation, 'current')[Object.keys(CURRENT).indexOf(name)] ?? null;

/** Each cell of a period: the number of a day, an hour of it, and how many Sessions began in that hour. */
type Cell = readonly [day: number, hour: number, sessions: number];

/** What a period holds, by the number of the day, and the hours of the first day that hold something. */
const activityIn = (answer: JsonValue): JsonValue => {
  const range = valueAt(answer, ['value', 'range']) ?? null;
  const cells = (valueAt(range, ['cells']) ?? []) as readonly Cell[];
  const days = [...new Set(cells.map(([day]) => day))];
  return {
    days: days.map((day) => [
      day,
      cells.filter(([other]) => other === day).reduce((total, [, , sessions]) => total + sessions, 0),
    ]),
    from: valueAt(range, ['from']) ?? null,
    hours: cells.filter(([day]) => day === 0).map(([, hour]) => hour),
    to: valueAt(range, ['to']) ?? null,
  };
};

/** The names of campaigns that an answer tells, with its status. */
const namesIn = (answer: JsonValue): Row => ({
  names: valueAt(answer, ['value', 'campaignLabelOverrides']) ?? null,
  status: valueAt(answer, ['status']) ?? null,
});
const NIGHT_SHIFT = { names: [{ campaignKey: CAMPAIGN, label: 'Night shift' }], status: 200 };

const nameAnswer = (observation: Observation, index: number): JsonValue =>
  valueAt(stepsOf(observation, 'named').name ?? null, ['answers', index]) ?? null;

const READS = ['current', 'pages', 'followed', 'next-pages', ...Object.keys(LISTS_BY_ROUND), 'refused', 'names'];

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
        Object.entries(QUESTIONS).map(([name, { next, shown, total, lines = total }]) => [
          name,
          { lines, more: next !== undefined, shown: [...shown], total },
        ]),
      ),
      id: 'report.sessions-at-scale-small/pages',
      project: (observation) => named(Object.keys(QUESTIONS), answersOf(observation, 'pages')),
    },
    {
      // Every page that ended with a cursor is gone on with, whatever was asked.
      expected: [
        ...LONGER.map(([, { next = [], shown, total, lines = total }]) => ({
          lines,
          more: lines > shown.length + next.length,
          shown: [...next],
          total,
        })),
        { lines: 5, more: true, shown: [5002, 5003], total: 5 },
      ],
      id: 'report.sessions-at-scale-small/next-pages',
      project: (observation) => answersOf(observation, 'next-pages').map(toldBy),
    },
    {
      // Followed to the end, each list tells every line once and then says that nothing follows.
      expected: Object.fromEntries(
        Object.entries(WHOLE).map(([name, lines]) => {
          const pages = Object.values(LISTS_BY_ROUND).filter((names) => names.includes(name)).length;
          return [
            name,
            {
              lines: [...lines].sort((one, other) => one - other),
              more: Array.from({ length: pages }, (_, index) => index < pages - 1),
            },
          ];
        }),
      ),
      id: 'report.sessions-at-scale-small/whole-lists',
      project: (observation) =>
        Object.fromEntries(Object.keys(WHOLE).map((name) => [name, toldInWhole(observation, name)])),
    },
    {
      expected: {
        'beside one that is filtered out': { found: false, next: null, previous: null },
        'beside the newest': { found: true, next: 1298, previous: null },
        'beside the third': { found: true, next: 1296, previous: 1298 },
        'by row': { found: true, session: 1297 },
        'by source': { found: true, session: 5000 },
        children: { lines: 5, more: false, shown: [5002, 5000, 5004, 5001, 5003], total: 5 },
        'children of nobody': { lines: 0, more: false, shown: [], total: 0 },
        detail: { consistency: 'matches-report', of: '80000000-0000-4000-8000-000000000297' },
        'no such row': { found: false, session: null },
        repository: NO_PROVENANCE,
        'smallest children': { lines: 5, more: true, shown: [5000, 5001], total: 5 },
      },
      id: 'report.sessions-at-scale-small/followed',
      project: (observation) => named(FOLLOWED, answersOf(observation, 'followed')),
    },
    {
      expected: {
        'beside one of no revision': REFUSED,
        'breakdown of no revision': REFUSED,
        'children of no revision': REFUSED,
        'detail of no row': { reason: 'report-row-not-found', status: 200 },
        'next page of another question': FAILED,
        'no such page': FAILED,
        'no such period': INVALID,
        'no such size': INVALID,
        'overview by a period that is none': INVALID,
        'overview of no revision': REFUSED,
        'page of no revision': REFUSED,
        'repository of no row': NO_PROVENANCE,
        'row of no revision': REFUSED,
        'support of no revision': REFUSED,
      },
      id: 'report.sessions-at-scale-small/refusals',
      project: (observation) => named(Object.keys(refusedCalls(null, null, null)), answersOf(observation, 'refused')),
    },
    {
      expected: { generatedAt: COLLECTED, names: { names: [], status: 200 } },
      id: 'report.sessions-at-scale-small/current-revision',
      project: (observation) => ({
        generatedAt: valueAt(currentAnswer(observation, 'manifest'), ['value', 'manifest', 'generatedAt']) ?? null,
        names: namesIn(currentAnswer(observation, 'names of campaigns')),
      }),
    },
    {
      // Seven days end with the running one and begin with the whole of the first. The children count on their day.
      expected: {
        day: { days: [[0, 8]], from: '2026-07-01', hours: [0, 3, 6, 9, 12, 15, 18, 21], to: '2026-07-01' },
        week: {
          days: [8, 8, 8, 8, 8, 8, 13, 4].map((sessions, day) => [day, sessions]),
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
      expected: { answered: NIGHT_SHIFT, refused: INVALID, stored: NIGHT_SHIFT },
      id: 'report.sessions-at-scale-small/campaign-name',
      project: (observation) => ({
        answered: namesIn(nameAnswer(observation, 0)),
        refused: refusalOf(nameAnswer(observation, 1)) ?? null,
        stored: namesIn(answersOf(observation, 'names')[0] ?? null),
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
    const current = await play('current', { calls: Object.values(CURRENT), kind: 'procedures' }, COLLECTED);
    const revision = valueAt(current, ['answers', 0, 'value', 'manifest', 'revision']) ?? null;
    const calls = Object.values(QUESTIONS).map(({ asking }) => page(revision, asking));
    const pages = await play('pages', { calls, kind: 'procedures' }, COLLECTED);
    const answerTo = (question: string): JsonValue =>
      valueAt(pages, ['answers', Object.keys(QUESTIONS).indexOf(question), 'value', 'data']) ?? null;
    const cursorAfter = (question: string): JsonValue => valueAt(answerTo(question), ['nextCursor']) ?? null;
    const rows = listIn(answerTo('everything'), ['items']).map((item) => valueAt(item, ['row', 'rowId']) ?? null);
    const followedCalling = Object.values(followedCalls(revision, rows));
    const followed = await play('followed', { calls: followedCalling, kind: 'procedures' }, COLLECTED);
    const children = ['answers', FOLLOWED.indexOf('smallest children'), 'value', 'data', 'nextCursor'];
    const continued = nextPages(revision, cursorAfter, valueAt(followed, children) ?? null);
    await play('next-pages', { calls: continued, kind: 'procedures' }, COLLECTED);
    let cursors: Readonly<Record<string, JsonValue>> = {};
    for (const [round, names] of Object.entries(LISTS_BY_ROUND)) {
      const asked = names.map((list) => partOf(list, revision, cursors[list] ?? null));
      const told = await play(round, { calls: asked, kind: 'procedures' }, COLLECTED);
      const next = (index: number) => valueAt(told, ['answers', index, 'value', 'data', 'nextCursor']) ?? null;
      cursors = Object.fromEntries(names.map((list, index) => [list, next(index)]));
    }
    const refused = Object.values(refusedCalls(revision, rows[2] ?? null, cursorAfter('everything')));
    await play('refused', { calls: refused, kind: 'procedures' }, COLLECTED);
    const naming = [' Night shift ', ''].map((label) => ({
      input: { campaignKey: CAMPAIGN, label },
      procedure: 'campaign.setLabelOverride',
    }));
    const name = { calls: naming, kind: 'procedures' } as const;
    await play('named', { besideEngine: true, kind: 'steps', steps: { name } }, COLLECTED);
    await play('names', { calls: [NAMES], kind: 'procedures' }, COLLECTED);
  },
};
