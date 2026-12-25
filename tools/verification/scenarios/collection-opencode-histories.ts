import type { JsonValue } from '../digest';
import { type Action, type Observation, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import type { Fixture } from '../sandbox/fixture';
import {
  allowing,
  changedBetween,
  collecting,
  servedIn,
  sourceStateIn,
  storedSessions,
  warningsIn,
} from './collections';
import { listIn, pick, type Row } from './projections';
import { sharedCases } from './shared-cases';
import { cli, stepsOf } from './step-results';
import { machineFiles, UNPRICED_MODEL } from './synthetic';
import { databaseFile, databaseOf } from './synthetic-database';
import {
  FIRST_LAYOUT,
  FIRST_TABLES,
  LATER_LAYOUT,
  LATER_TABLES,
  LIVE,
  type OpenCodeCall,
  type OpenCodeLayout,
  STABLE,
  summaryMark,
} from './synthetic-opencode';

const SOURCE = 'opencode.sessions';

/** Each Session has an hour of its own, and what is said in it a minute. */
const SESSIONS = [
  'plain',
  'child',
  'unpriced',
  'subscribed',
  'damaged',
  'in a repository',
  'migrated',
  'in both',
  'half handed over',
  'handed over',
  'handed over later',
  'gone later',
  'behind the lock',
  'in the log',
  'in the log of the killed one',
  'while disabled',
  'beside the engine',
  'later',
  'summed up',
  'cut',
  'two models',
  'unfinished',
  'overlapping',
  'untitled',
  'without a name',
  'zen',
  'handed over there',
  'handed over in one',
  'handed over and damaged',
  'in the log again',
  'after the migration',
  'half handed over there',
  'handed over and cut',
] as const;
type Name = (typeof SESSIONS)[number];

const instant = (session: Name, minute: number): string =>
  new Date(Date.UTC(2026, 6, 14, SESSIONS.indexOf(session), minute)).toISOString();
const pass = (number: number): string => new Date(Date.UTC(2026, 6, 15, 10, number * 5)).toISOString();
/** When a database was written last before that pass. */
const written = (number: number): string => new Date(Date.UTC(2026, 6, 15, 9, number * 5)).toISOString();

const idOf = (name: Name): string => `ses_${name.replaceAll(' ', '')}`;
const NAMES: ReadonlyMap<JsonValue, string> = new Map(SESSIONS.map((name) => [idOf(name), name]));
const nameOf = (session: JsonValue): JsonValue => NAMES.get(session) ?? session;

const CALL: OpenCodeCall = { cost: 0.25, input: 600, output: 100, read: 400, reasoning: 20, write: 50 };
const REFUSED: OpenCodeCall = { ...CALL, input: -1 };
/** An answer that failed. */
const UNCOUNTED: OpenCodeCall = {};
const DAY = 24 * 60 * 60;
/** Work that OpenCode gives to Claude Code. The histories of Claude Code tell it. */
const HANDED_OVER: OpenCodeCall = { ...CALL, provider: 'claude-agent' };

interface Said {
  readonly calls?: readonly OpenCodeCall[];
  /** Whether a record of it was cut short. */
  readonly cut?: true;
  readonly directory?: string;
  readonly isMeasured?: boolean;
  readonly parent?: Name;
  /** Whether OpenCode went on by itself. */
  readonly prompted?: true;
  readonly questions?: number;
  readonly title?: string;
}

/** Sessions of one layout, each with a question and then its calls. */
const sessionsIn =
  (layout: OpenCodeLayout) =>
  (
    name: Name,
    {
      calls = [CALL],
      cut,
      directory = '/work/repository',
      isMeasured = true,
      parent,
      prompted,
      questions = 1,
      title = `About ${name}`,
    }: Said = {},
  ): string => {
    const id = idOf(name);
    return [
      layout.session({
        at: instant(name, 0),
        directory,
        id,
        isMeasured,
        title,
        ...(parent === undefined ? {} : { parent: idOf(parent) }),
      }),
      ...Array.from({ length: questions }, (_, index) => layout.asked(id, instant(name, 20 * index))),
      ...calls.map((call, index) => layout.call(id, instant(name, index + 1), call)),
      ...(prompted === undefined ? [] : [layout.prompted(id, instant(name, 10))]),
      ...(cut === undefined ? [] : [layout.cut(id, instant(name, 11))]),
    ].join('\n');
  };
const first = sessionsIn(FIRST_LAYOUT);
const later = sessionsIn(LATER_LAYOUT);

const PLAIN = first('plain', {
  calls: [
    { ...CALL, tools: 2 },
    { cost: 0.5, input: 100, output: 10 },
  ],
  questions: 2,
});

const LIVE_ALONE = [FIRST_TABLES, PLAIN].join('\n');

/**
 * Then the live database is migrated: it has the tables of both layouts, and what was said before stands in both. The
 * later one says that such an answer ended when it was migrated.
 */
const LIVE_MIGRATED = [
  LATER_TABLES,
  first('child', { calls: [CALL, UNCOUNTED], isMeasured: false, parent: 'plain', prompted: true }),
  first('unpriced', { calls: [{ input: 700, model: `maker/${UNPRICED_MODEL}`, output: 70, provider: 'someone' }] }),
  // What a subscription pays costs nothing by the call.
  first('subscribed', { calls: [{ cost: 0, input: 800, model: 'gpt-5.5', output: 80, provider: 'openai' }] }),
  first('damaged', { calls: [REFUSED, CALL] }),
  first('cut', { cut: true }),
  first('in a repository', { directory: '/work/gardens/packages/web' }),
  first('migrated', { calls: [{ ...CALL, tools: 2 }] }),
  later('migrated', { calls: [{ ...CALL, seconds: DAY, tools: 2 }, CALL], title: 'Renamed since' }),
  later('after the migration', { calls: [{ ...CALL, tools: 1 }], parent: 'plain' }),
  first('in both'),
  first('half handed over', {
    calls: [
      { ...HANDED_OVER, tools: 3 },
      { cost: 0.1, input: 50, output: 5, tools: 1 },
    ],
  }),
  first('handed over', { calls: [HANDED_OVER] }),
  first('handed over later'),
  first('handed over in one', { calls: [HANDED_OVER] }),
  first('handed over and damaged'),
  first('handed over and cut'),
  // It does not say whether the call was paid for.
  first('gone later', { calls: [{ input: 600, model: 'gpt-5.5', output: 100, provider: 'openai' }] }),
  first('two models', {
    calls: [
      { input: 500, model: 'claude-haiku-4-5', output: 50 },
      { ...CALL, input: 6000 },
      { input: 500, model: 'claude-haiku-4-5', output: 50 },
    ],
  }),
  first('unfinished', { calls: [CALL, { ...CALL, seconds: null }] }),
  first('overlapping', { calls: [{ ...CALL, seconds: 90 }, CALL], title: 'About\n  overlapping' }),
  first('untitled', { title: ' ' }),
  first('without a name', { title: 'New session' }),
  first('zen', { calls: [{ ...CALL, provider: 'opencode' }] }),
].join('\n');

const STABLE_AT_FIRST = [
  LATER_TABLES,
  later('later', { calls: [{ ...CALL, model: 'gpt-5.5', provider: 'openai', tools: 1 }], cut: true, prompted: true }),
  LATER_LAYOUT.record(idOf('later'), instant('later', 2), 'made up', { input: 9000, output: 900 }),
  later('summed up'),
  LATER_LAYOUT.record(idOf('summed up'), instant('summed up', 2), 'compaction', { cost: 0.05, input: 700, output: 7 }),
  summaryMark(idOf('summed up'), instant('summed up', 3)),
  later('handed over there', { calls: [HANDED_OVER] }),
  later('half handed over there', {
    calls: [
      { ...HANDED_OVER, tools: 3 },
      { cost: 0.1, input: 50, output: 5, tools: 1 },
    ],
  }),
  later('handed over in one'),
  later('in both', { calls: [{ cost: 9, input: 9000, output: 900 }] }),
].join('\n');

/** What was deleted leaves room, so that the file stays as long as it is when a Session is added. */
const ROOM = 'CREATE TABLE room (data BLOB); INSERT INTO room VALUES (zeroblob(65536)); DROP TABLE room;';

/** The live database once it is back. What cannot be read of a Session may be work that was not handed over. */
const LIVE_IN_THE_END = [
  FIRST_TABLES,
  ROOM,
  PLAIN,
  first('damaged', { calls: [REFUSED] }),
  first('handed over later', { calls: [HANDED_OVER] }),
  first('handed over and damaged', { calls: [HANDED_OVER, REFUSED] }),
  first('handed over and cut', { calls: [HANDED_OVER], cut: true }),
].join('\n');

const WHOLE = databaseOf(STABLE_AT_FIRST);
/** It begins like the whole one, and ends in the middle of a page. */
const CUT = WHOLE.slice(0, 6000);
/** Nothing in it is a table of OpenCode. */
const FOREIGN = databaseOf('CREATE TABLE conversation (id TEXT PRIMARY KEY, data TEXT);');

/** A database that was emptied while its log was not, as an interrupted copy leaves it. */
const EMPTIED: Fixture['files'] = {
  [LIVE]: { content: '' },
  [`${LIVE}-wal`]: { content: 'What is left of the Sessions' },
};

/** A Session keeps which repository its directory belongs to, however deep in it OpenCode was started. */
const REPOSITORY: Fixture['files'] = {
  '<work>/gardens/.git/HEAD': { content: 'ref: refs/heads/borders\n' },
  '<work>/gardens/.git/config': { content: '[remote "origin"]\n\turl = https://example.invalid/team/gardens.git\n' },
  '<work>/gardens/packages/web/README.md': { content: 'Gardens\n' },
};

/** Every action that collects, in the order they happen. */
const COLLECTIONS = [
  'alone',
  'closed',
  'unchanged',
  'locked',
  'let go',
  'open',
  'written again',
  'emptied',
  'gone',
  'back',
  'disabled',
  'resumed',
];
const DATABASES = '<home>/.local/share/opencode';
const POLICY = '<home>/.config/ai-usage/config.json';
const LOG_AND_INDEX = ['opencode-stable.db-shm', 'opencode-stable.db-wal', 'opencode.db-shm', 'opencode.db-wal'];
const MEASURES = [
  'calls',
  'tokIn',
  'tokCr',
  'tokCw',
  'tokOut',
  'costActual',
  'costKnown',
  'durationMs',
  'partial',
  'turns',
  'tools',
  'linesAdded',
  'linesDeleted',
];

/** What a call like `CALL` amounts to, but for what is said otherwise. */
const counted = (session: Name, more: Row = {}): Row => ({
  calls: 1,
  costActual: 0.25,
  costKnown: true,
  durationMs: 5000,
  linesAdded: 3,
  linesDeleted: 1,
  partial: false,
  session,
  tokCr: 400,
  tokCw: 50,
  tokIn: 600,
  tokOut: 120,
  tools: 0,
  turns: 1,
  ...more,
});

const described = (session: Name, more: Row = {}): Row => ({
  model: 'anthropic/claude-sonnet-4-5',
  name: `About ${session}`,
  origin: '<absent>',
  parent: null,
  project: 'repository',
  provider: 'Anthropic API',
  repository: null,
  session,
  ...more,
});

/** One call beside those that were handed over. */
const LEFT: Row = { costActual: 0.1, partial: true, tokCr: 0, tokCw: 0, tokIn: 50, tokOut: 5, tools: 1 };

/** Two calls like `CALL`. */
const TWICE: Row = { calls: 2, costActual: 0.5, tokCr: 800, tokCw: 100, tokIn: 1200, tokOut: 240 };

const besideDatabase = (action: string, name: string): Row => ({
  action,
  change: 'added',
  // An index has room for so much from the start.
  content: name.endsWith('-wal') ? '' : { length: 32_768 },
  kind: 'file',
  mode: '600',
  path: `${DATABASES}/${name}`,
});
const indexChanged = (action: string, name: string): Row => ({ ...besideDatabase(action, name), change: 'modified' });

const byCollection = <Value>(tell: (action: string) => Value) =>
  Object.fromEntries(COLLECTIONS.map((action) => [action, tell(action)]));

/** `before` until the collection named, and `after` from it on. */
const from = (collection: string, after: JsonValue, before: JsonValue) =>
  byCollection((action) => (COLLECTIONS.indexOf(action) < COLLECTIONS.indexOf(collection) ? before : after));

const REFUSED_RECORDS = 'metricValidation: 3';
const UNKNOWN_TYPE = 'unrecognizedRecordType: 1';

const read = (sessions: number, outcome = 'warning') => ({
  availability: 'detected',
  outcome,
  reason: 'none',
  sessions,
});
const notRead = (availability: string, reason: string) => ({
  availability,
  outcome: 'not-run',
  reason,
  sessions: '<absent>',
});

/** Sessions as an action stored them, in the order of the names. One that is not stored is left out. */
const measured = (observation: Observation, action: string, names: readonly Name[], measures = MEASURES): Row[] => {
  const sessions = storedSessions(observation, action, nameOf);
  return names.flatMap((name) =>
    sessions.filter(({ session }) => session === name).map((session) => pick(session, ['session', ...measures])),
  );
};

const inOrder = (sessions: readonly Row[]): Row[] =>
  SESSIONS.flatMap((name) => sessions.filter(({ session }) => session === name));

/** From which collection on a Session is stored, and as what: `active`, `deleted` or not at all. */
const statusOf = (observation: Observation, name: Name) =>
  byCollection(
    (action) => storedSessions(observation, action, nameOf).find(({ session }) => session === name)?.status ?? null,
  );

const HANDED_OVER_IN_THE_END: readonly Name[] = ['handed over', 'handed over later', 'handed over there'];
/** All but those whose work was handed over, by the order of their hours. */
const IN_THE_END = SESSIONS.filter((name) => !HANDED_OVER_IN_THE_END.includes(name));

const namesIn = (observation: Observation, step: string): JsonValue[] =>
  listIn(stepsOf(observation, 'served')[step] ?? null, ['stdout'])
    .map(({ source = null }) => nameOf(valueAt(source, ['sourceSessionId']) ?? null))
    .reverse();

export const collectionOpencodeHistories: Scenario = {
  cases: [
    ...sharedCases('collection.opencode-histories', {
      files: [
        // SQLite makes these beside a database that was closed, for a reader that may write there, and leaves them.
        ...LOG_AND_INDEX.filter((name) => name.startsWith('opencode.db')).map((name) => besideDatabase('alone', name)),
        ...LOG_AND_INDEX.map((name) => besideDatabase('closed', name)),
        // A reader notes in the index how far it reads, unless whoever wrote last has read as far.
        indexChanged('let go', 'opencode.db-shm'),
        indexChanged('open', 'opencode-stable.db-shm'),
        // And takes a log away that stands beside an empty database.
        { action: 'emptied', change: 'removed', path: `${DATABASES}/opencode.db-wal` },
        {
          action: 'disable',
          change: 'added',
          content: { sourcePolicies: { [SOURCE]: { enabled: false } } },
          kind: 'file',
          mode: '600',
          path: POLICY,
        },
        { action: 'enable', change: 'modified', content: {}, kind: 'file', mode: '600', path: POLICY },
        // It collects at once, from a database that was closed since.
        ...LOG_AND_INDEX.filter((name) => name.startsWith('opencode.db')).map((name) => besideDatabase('enable', name)),
        indexChanged('served', 'opencode.db-shm'),
      ],
    }),
    {
      expected: [
        counted('plain', {
          calls: 2,
          costActual: 0.75,
          durationMs: 10_000,
          tokIn: 700,
          tokOut: 130,
          tools: 2,
          turns: 2,
        }),
        // An answer that failed is no call, and lines that were not counted are none.
        counted('child', { linesAdded: 0, linesDeleted: 0 }),
        counted('unpriced', { costActual: null, costKnown: false, tokCr: 0, tokCw: 0, tokIn: 700, tokOut: 70 }),
        counted('subscribed', { costActual: 0, tokCr: 0, tokCw: 0, tokIn: 800, tokOut: 80 }),
        counted('damaged'),
        counted('cut'),
        // What one of two answers cost is not what both cost.
        counted('two models', { calls: 3, costActual: null, durationMs: 15_000, tokIn: 7000, tokOut: 220 }),
        counted('unfinished', { ...TWICE, partial: true }),
        counted('overlapping', { ...TWICE, durationMs: 90_000 }),
      ],
      id: 'collection.opencode-histories/first-layout',
      project: (observation) =>
        measured(observation, 'closed', [
          'plain',
          'child',
          'unpriced',
          'subscribed',
          'damaged',
          'cut',
          'two models',
          'unfinished',
          'overlapping',
        ]),
    },
    {
      // A summary is a call of its own. A record of an unknown type counts nothing, nor does the mark of a summary.
      expected: [
        counted('later', { tools: 1 }),
        counted('summed up', { calls: 2, costActual: 0.3, durationMs: 10_000, tokIn: 1300, tokOut: 127 }),
      ],
      id: 'collection.opencode-histories/later-layout',
      project: (observation) => measured(observation, 'closed', ['later', 'summed up']),
    },
    {
      // What was said before the migration is told by the first layout, and the rest by the later one.
      expected: [
        counted('migrated', { ...TWICE, durationMs: 10_000, tools: 2 }),
        counted('after the migration', { tools: 1 }),
      ],
      id: 'collection.opencode-histories/migrated-database',
      project: (observation) => measured(observation, 'closed', ['migrated', 'after the migration']),
    },
    {
      // The live database tells it as long as it can be read and has it.
      expected: { ...from('back', 9000, 600), alone: null, locked: 9000 },
      id: 'collection.opencode-histories/session-in-both-databases',
      project: (observation) =>
        byCollection((action) => measured(observation, action, ['in both'], ['tokIn'])[0]?.tokIn ?? null),
    },
    {
      // What is left of a Session is said to be a part of it. One without a call of its own is none.
      expected: [
        counted('half handed over', LEFT),
        counted('half handed over there', LEFT),
        counted('handed over in one'),
      ],
      id: 'collection.opencode-histories/work-that-claude-code-tells',
      project: (observation) =>
        measured(observation, 'closed', [
          'half handed over',
          'half handed over there',
          'handed over',
          'handed over there',
          'handed over in one',
        ]),
    },
    {
      expected: [
        described('plain'),
        described('child', { origin: 'subagent', parent: 'plain' }),
        described('unpriced', { model: `someone/maker/${UNPRICED_MODEL}`, provider: 'someone' }),
        described('subscribed', { model: 'openai/gpt-5.5', provider: 'Codex sub (OC)' }),
        described('damaged'),
        described('in a repository', { project: 'web', repository: 'team/gardens' }),
        described('migrated', { name: 'Renamed since' }),
        described('in both'),
        described('half handed over'),
        described('handed over later'),
        described('gone later', { model: 'openai/gpt-5.5', provider: 'OpenAI via OpenCode' }),
        described('later', { model: 'openai/gpt-5.5', provider: 'OpenAI API' }),
        described('summed up'),
        described('cut'),
        // The one that did more of the work.
        described('two models'),
        described('unfinished'),
        described('overlapping'),
        described('untitled', { name: 'ses_untitl' }),
        described('without a name', { name: 'ses_withou' }),
        described('zen', { model: 'opencode/claude-sonnet-4-5', provider: 'OpenCode Zen' }),
        described('handed over in one'),
        described('handed over and damaged'),
        described('after the migration', { origin: 'subagent', parent: 'plain' }),
        described('half handed over there'),
        described('handed over and cut'),
      ],
      id: 'collection.opencode-histories/who-and-where',
      project: (observation) =>
        inOrder(storedSessions(observation, 'closed', nameOf)).map((session) => ({
          ...pick(session, ['session', 'name', 'model', 'provider', 'project', 'origin']),
          parent: nameOf(valueAt(session.source ?? null, ['parentSourceSessionId']) ?? null),
          repository: valueAt(session.source ?? null, ['vcs', 'repository', 'ownerPath']) ?? null,
        })),
    },
    {
      expected: from('open', 'active', null),
      id: 'collection.opencode-histories/log-of-a-killed-opencode',
      project: (observation) => statusOf(observation, 'in the log of the killed one'),
    },
    {
      // Nothing but its date tells it: the log is as long as before, and the database is the same. OpenCode has begun to
      // write more, which nobody can see.
      expected: {
        calls: { ...from('written again', 2, null), open: 1 },
        status: from('written again', 'active', null),
      },
      id: 'collection.opencode-histories/log-of-a-running-opencode',
      project: (observation) => ({
        calls: byCollection((action) => measured(observation, action, ['in the log'], ['calls'])[0]?.calls ?? null),
        status: statusOf(observation, 'in the log again'),
      }),
    },
    {
      // Nothing but the lock is gone.
      expected: from('let go', 'active', null),
      id: 'collection.opencode-histories/locked-database-is-read-later',
      project: (observation) => statusOf(observation, 'behind the lock'),
    },
    {
      // That it is no longer found proves nothing.
      expected: from('closed', 'active', null),
      id: 'collection.opencode-histories/session-no-longer-there',
      project: (observation) => statusOf(observation, 'gone later'),
    },
    {
      // What could not be read of them may be work that OpenCode did itself.
      expected: {
        cut: from('closed', 'active', null),
        damaged: from('closed', 'active', null),
        handedOver: from('closed', 'active', null),
      },
      id: 'collection.opencode-histories/session-that-is-damaged-later',
      project: (observation) => ({
        cut: statusOf(observation, 'handed over and cut'),
        damaged: statusOf(observation, 'damaged'),
        handedOver: statusOf(observation, 'handed over and damaged'),
      }),
    },
    {
      expected: { ...from('back', 'deleted', 'active'), alone: null },
      id: 'collection.opencode-histories/session-handed-over-later',
      project: (observation) => statusOf(observation, 'handed over later'),
    },
    {
      // OpenCode was open for a moment, and its database is as long as before.
      expected: from('resumed', 'active', null),
      id: 'collection.opencode-histories/new-while-disabled',
      project: (observation) => statusOf(observation, 'while disabled'),
    },
    {
      expected: {
        absent: notRead('not-detected', 'input-missing'),
        alone: read(1, 'success'),
        back: read(6),
        closed: read(25),
        disabled: notRead('detected', 'policy-disabled'),
        emptied: read(0),
        gone: read(0),
        'let go': read(26),
        locked: read(5),
        open: read(28),
        resumed: read(7),
        unchanged: read(25),
        'written again': read(29),
      },
      id: 'collection.opencode-histories/source-states',
      project: (observation) => ({
        absent: sourceStateIn(observation, 'absent', SOURCE),
        ...byCollection((action) => sourceStateIn(observation, action, SOURCE)),
      }),
    },
    {
      // Neither a database that is not there nor a Session that is told elsewhere is one of them.
      expected: {
        alone: [],
        back: ['metricValidation: 4', UNKNOWN_TYPE],
        closed: [REFUSED_RECORDS, UNKNOWN_TYPE],
        disabled: [],
        emptied: ['opencode.schema: no number'],
        gone: ['openDatabase: no number'],
        'let go': [REFUSED_RECORDS, UNKNOWN_TYPE],
        locked: ['openDatabase: no number', 'metricValidation: 1', UNKNOWN_TYPE],
        open: [REFUSED_RECORDS, UNKNOWN_TYPE],
        resumed: ['metricValidation: 4', UNKNOWN_TYPE],
        unchanged: [REFUSED_RECORDS, UNKNOWN_TYPE],
        'written again': [REFUSED_RECORDS, UNKNOWN_TYPE],
      },
      id: 'collection.opencode-histories/what-was-left-out-is-said',
      project: (observation) => ({
        ...byCollection((action) => warningsIn(observation, action, SOURCE)),
        // Why the emptied database cannot be read depends on whether the log beside it was taken away.
        emptied: warningsIn(observation, 'emptied', SOURCE).slice(1),
      }),
    },
    {
      expected: {
        files: [],
        published: 1,
        report: 'the same',
        revision: 'the same',
        sessions: 'the same',
        term: 'later',
      },
      id: 'collection.opencode-histories/unchanged-histories-write-nothing',
      project: (observation) => changedBetween(observation, ['closed', 'unchanged']),
    },
    {
      expected: {
        alone: 1,
        back: 28,
        closed: 25,
        disabled: 28,
        emptied: 29,
        gone: 29,
        'let go': 26,
        locked: 25,
        open: 28,
        resumed: 29,
        unchanged: 25,
        'written again': 29,
      },
      id: 'collection.opencode-histories/served-sessions',
      project: (observation) => byCollection((action) => servedIn(observation, action)?.row_count ?? null),
    },
    {
      expected: { fresh: IN_THE_END, stored: IN_THE_END },
      id: 'collection.opencode-histories/engine-that-serves',
      project: (observation) => ({ fresh: namesIn(observation, 'fresh'), stored: namesIn(observation, 'stored') }),
    },
  ],
  collects: [`collection.source/${SOURCE}`],
  fixture: { files: { ...machineFiles, ...REPOSITORY }, id: 'collection.opencode-histories', tools: {}, version: 1 },
  id: 'collection.opencode-histories',
  perform: async ({ play, remove, start, write }) => {
    // How many actions there were. Each comes five minutes after the last one.
    let done = 0;
    const next = async (name: string, action: (sequence: number) => Action): Promise<void> => {
      const time = pass(done);
      done += 1;
      await play(name, action(done), time);
    };
    const collect = (name: string) => next(name, (sequence) => collecting(sequence, 'opencode'));
    const allow = (name: string, enabled: boolean) => next(name, (sequence) => allowing(sequence, SOURCE, enabled));
    const opencode = (
      file: string,
      statements: string,
      more: { readonly alone?: true; readonly begun?: string; readonly copied?: true } = {},
    ) => start('database-writer.ts', { ...more, file: `<home>/${file}`, modifiedAt: written(done), statements });
    const used = async (file: string, statements: string) => (await opencode(file, statements)).close();
    const database = (file: string, bytes: Uint8Array) => databaseFile(file, bytes, written(done));

    await collect('absent');
    await used(LIVE, LIVE_ALONE);
    await collect('alone');
    await used(LIVE, LIVE_MIGRATED);
    await used(STABLE, STABLE_AT_FIRST);
    await collect('closed');
    await collect('unchanged');

    const alone = await opencode(LIVE, first('behind the lock'), { alone: true });
    await collect('locked');
    // It leaves the database and its log as they are.
    await alone.kill();
    await collect('let go');

    const killed = await opencode(STABLE, later('in the log of the killed one'));
    await killed.kill();
    const open = await opencode(LIVE, first('in the log'), { copied: true });
    await collect('open');
    const said = [first('in the log again'), FIRST_LAYOUT.call(idOf('in the log'), instant('in the log', 2), CALL)];
    const again = await opencode(LIVE, said.join('\n'), { begun: "UPDATE session SET title = 'Not yet'" });
    await collect('written again');
    await again.close();
    await open.close();

    await remove([`${STABLE}-shm`, `${STABLE}-wal`]);
    await write({ ...EMPTIED, ...database(STABLE, FOREIGN) });
    await collect('emptied');
    await remove([LIVE, `${LIVE}-wal`]);
    await write(database(STABLE, CUT));
    await collect('gone');
    await write({ ...database(LIVE, databaseOf(LIVE_IN_THE_END)), ...database(STABLE, WHOLE) });
    await collect('back');

    await allow('disable', false);
    await used(LIVE, first('while disabled'));
    await collect('disabled');
    await allow('enable', true);
    await collect('resumed');

    const beside = await opencode(LIVE, first('beside the engine'));
    const steps = { fresh: cli('--json'), stored: cli('report', '--stored', '--json') };
    await next('served', () => ({ besideEngine: true, kind: 'steps', steps }));
    await beside.close();
  },
};
