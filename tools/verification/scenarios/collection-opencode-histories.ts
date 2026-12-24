import type { JsonValue } from '../digest';
import { type Observation, valueAt } from '../replay/action';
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
import {
  databaseFile,
  databaseOf,
  FIRST_LAYOUT,
  FIRST_TABLES,
  LATER_LAYOUT,
  LATER_TABLES,
  LIVE,
  type OpenCodeCall,
  type OpenCodeLayout,
  STABLE,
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

const CALL: OpenCodeCall = { cost: 0.25, input: 600, output: 100, read: 400 };
/** Work that OpenCode gives to Claude Code. The histories of Claude Code tell it. */
const HANDED_OVER: OpenCodeCall = { ...CALL, provider: 'claude-agent' };

interface Said {
  readonly calls?: readonly OpenCodeCall[];
  readonly directory?: string;
  readonly parent?: Name;
  readonly title?: string;
}

/** Sessions of one layout, each with a question and then its calls. */
const sessionsIn =
  (layout: OpenCodeLayout) =>
  (
    name: Name,
    { calls = [CALL], directory = '/work/repository', parent, title = `About ${name}` }: Said = {},
  ): string => {
    const id = idOf(name);
    return [
      layout.session({
        directory,
        id,
        title,
        ...(parent === undefined ? {} : { parent: idOf(parent) }),
      }),
      layout.asked(id, instant(name, 0)),
      ...calls.map((call, index) => layout.call(id, instant(name, index + 1), call)),
    ].join('\n');
  };
const first = sessionsIn(FIRST_LAYOUT);
const later = sessionsIn(LATER_LAYOUT);

const PLAIN = first('plain', {
  calls: [
    { ...CALL, tools: 2 },
    { cost: 0.5, input: 100, output: 10 },
  ],
});

/** The live database was migrated: it has the tables of both layouts, and what was said before stands in both. */
const LIVE_AT_FIRST = [
  FIRST_TABLES,
  LATER_TABLES,
  PLAIN,
  first('child', { parent: 'plain' }),
  first('unpriced', { calls: [{ input: 700, model: UNPRICED_MODEL, output: 70, provider: 'someone' }] }),
  // What a subscription pays costs nothing by the call.
  first('subscribed', { calls: [{ cost: 0, input: 800, model: 'gpt-5.5', output: 80, provider: 'openai' }] }),
  first('damaged', { calls: [{ ...CALL, input: -1 }, CALL] }),
  first('in a repository', { directory: '/work/gardens/packages/web' }),
  first('migrated'),
  later('migrated', { calls: [{ ...CALL, input: 9000 }, CALL], title: 'Renamed since' }),
  first('in both'),
  first('half handed over', { calls: [HANDED_OVER, { cost: 0.1, input: 50, output: 5 }] }),
  first('handed over', { calls: [HANDED_OVER] }),
  first('handed over later'),
  first('gone later'),
].join('\n');

const STABLE_AT_FIRST = [
  LATER_TABLES,
  later('later', { calls: [{ ...CALL, tools: 1 }] }),
  LATER_LAYOUT.record(idOf('later'), instant('later', 2), 'made up', { input: 9000, output: 900 }),
  later('summed up'),
  LATER_LAYOUT.record(idOf('summed up'), instant('summed up', 2), 'compaction', { cost: 0.05, input: 700, output: 7 }),
  later('in both', { calls: [{ cost: 9, input: 9000, output: 900 }] }),
].join('\n');

/** The live database once it is back: one Session of the first ones as it was, and one whose work was all handed over. */
const LIVE_IN_THE_END = [FIRST_TABLES, PLAIN, first('handed over later', { calls: [HANDED_OVER] })].join('\n');
const LIVE_WHILE_DISABLED = [LIVE_IN_THE_END, first('while disabled')].join('\n');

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

/** Which one it is decides under what a Session is listed, whatever directory of it OpenCode was started in. */
const REPOSITORY: Fixture['files'] = {
  '<work>/gardens/.git/HEAD': { content: 'ref: refs/heads/borders\n' },
  '<work>/gardens/.git/config': { content: '[remote "origin"]\n\turl = https://example.invalid/team/gardens.git\n' },
  '<work>/gardens/packages/web/README.md': { content: 'Gardens\n' },
};

/** Every action that collects, in the order they happen. */
const COLLECTIONS = ['closed', 'unchanged', 'locked', 'open', 'emptied', 'gone', 'back', 'disabled', 'resumed'];
const DATABASES = '<home>/.local/share/opencode';
const POLICY = '<home>/.config/ai-usage/config.json';
const LOG_AND_INDEX = ['opencode-stable.db-shm', 'opencode-stable.db-wal', 'opencode.db-shm', 'opencode.db-wal'];
const MEASURES = ['calls', 'tokIn', 'tokCr', 'tokOut', 'costActual', 'costKnown', 'partial', 'turns', 'tools'];

/** What a call like `CALL` amounts to, but for what is said otherwise. */
const counted = (session: Name, more: Row = {}): Row => ({
  calls: 1,
  costActual: 0.25,
  costKnown: true,
  partial: false,
  session,
  tokCr: 400,
  tokIn: 600,
  tokOut: 100,
  tools: 0,
  turns: 1,
  ...more,
});

const described = (session: Name, more: Row = {}): Row => ({
  name: `About ${session}`,
  origin: '<absent>',
  parent: null,
  project: 'repository',
  provider: 'Anthropic API',
  repository: null,
  session,
  ...more,
});

const byCollection = <Value>(tell: (action: string) => Value) =>
  Object.fromEntries(COLLECTIONS.map((action) => [action, tell(action)]));

/** `before` until the collection named, and `after` from it on. */
const from = (collection: string, after: JsonValue, before: JsonValue) =>
  byCollection((action) => (COLLECTIONS.indexOf(action) < COLLECTIONS.indexOf(collection) ? before : after));

const REFUSED_CALL = 'metricValidation: 1';
const UNKNOWN_TYPE = 'unrecognizedRecordType: 1';

const read = (sessions: number) => ({ availability: 'detected', outcome: 'warning', reason: 'none', sessions });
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

/** From which collection on a Session is stored, and as what: `active`, `deleted` or not at all. */
const statusOf = (observation: Observation, name: Name) =>
  byCollection(
    (action) => storedSessions(observation, action, nameOf).find(({ session }) => session === name)?.status ?? null,
  );

/** All but those whose work was handed over, by the order of their hours. */
const IN_THE_END = SESSIONS.filter((name) => name !== 'handed over' && name !== 'handed over later');

const namesIn = (observation: Observation, step: string): JsonValue[] =>
  listIn(stepsOf(observation, 'served')[step] ?? null, ['stdout'])
    .map(({ source = null }) => nameOf(valueAt(source, ['sourceSessionId']) ?? null))
    .reverse();

export const collectionOpencodeHistories: Scenario = {
  cases: [
    ...sharedCases('collection.opencode-histories', {
      files: [
        // SQLite makes these beside a database that was closed, for a reader that may write there, and leaves them.
        ...LOG_AND_INDEX.map((name) => ({
          action: 'closed',
          change: 'added',
          ...(name.endsWith('-wal') ? { content: '' } : {}),
          kind: 'file',
          mode: '600',
          path: `${DATABASES}/${name}`,
        })),
        // It counts its readers in the index.
        ...['opencode-stable.db-shm', 'opencode.db-shm'].map((name) => ({
          action: 'open',
          change: 'modified',
          kind: 'file',
          mode: '600',
          path: `${DATABASES}/${name}`,
        })),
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
        { action: 'served', change: 'modified', kind: 'file', mode: '600', path: `${DATABASES}/opencode.db-shm` },
      ],
    }),
    {
      expected: [
        counted('plain', { calls: 2, costActual: 0.75, tokIn: 700, tokOut: 110, tools: 2 }),
        counted('child'),
        counted('unpriced', { costActual: null, costKnown: false, tokCr: 0, tokIn: 700, tokOut: 70 }),
        counted('subscribed', { costActual: 0, tokCr: 0, tokIn: 800, tokOut: 80 }),
        counted('damaged'),
      ],
      id: 'collection.opencode-histories/first-layout',
      project: (observation) =>
        measured(observation, 'closed', ['plain', 'child', 'unpriced', 'subscribed', 'damaged']),
    },
    {
      // A summary is a call of its own, and a record of an unknown type counts nothing.
      expected: [
        counted('later', { tools: 1 }),
        counted('summed up', { calls: 2, costActual: 0.3, tokIn: 1300, tokOut: 107 }),
      ],
      id: 'collection.opencode-histories/later-layout',
      project: (observation) => measured(observation, 'closed', ['later', 'summed up']),
    },
    {
      // What was said before the migration is told by the first layout, and the rest by the later one.
      expected: [counted('migrated', { calls: 2, costActual: 0.5, tokCr: 800, tokIn: 1200, tokOut: 200 })],
      id: 'collection.opencode-histories/migrated-database',
      project: (observation) => measured(observation, 'closed', ['migrated']),
    },
    {
      // The live database tells it as long as it can be read and has it.
      expected: { ...from('back', 9000, 600), locked: 9000 },
      id: 'collection.opencode-histories/session-in-both-databases',
      project: (observation) =>
        byCollection((action) => measured(observation, action, ['in both'], ['tokIn'])[0]?.tokIn ?? null),
    },
    {
      // What is left of a Session is said to be a part of it. One without a call of its own is none.
      expected: [counted('half handed over', { costActual: 0.1, partial: true, tokCr: 0, tokIn: 50, tokOut: 5 })],
      id: 'collection.opencode-histories/work-that-claude-code-tells',
      project: (observation) => measured(observation, 'closed', ['half handed over', 'handed over']),
    },
    {
      expected: [
        described('plain'),
        described('child', { origin: 'subagent', parent: 'plain' }),
        described('unpriced', { provider: 'someone' }),
        described('subscribed', { provider: 'Codex sub (OC)' }),
        described('damaged'),
        described('in a repository', { project: 'web', repository: 'team/gardens' }),
        described('migrated', { name: 'Renamed since' }),
        described('in both'),
        described('half handed over'),
        described('handed over later'),
        described('gone later'),
        described('later'),
        described('summed up'),
      ],
      id: 'collection.opencode-histories/who-and-where',
      project: (observation) =>
        storedSessions(observation, 'closed', nameOf).map((session) => ({
          ...pick(session, ['session', 'name', 'provider', 'project', 'origin']),
          parent: nameOf(valueAt(session.source ?? null, ['parentSourceSessionId']) ?? null),
          repository: valueAt(session.source ?? null, ['vcs', 'repository', 'ownerPath']) ?? null,
        })),
    },
    {
      expected: from('open', 'active', null),
      id: 'collection.opencode-histories/log-of-a-running-opencode',
      project: (observation) => statusOf(observation, 'in the log'),
    },
    {
      expected: from('open', 'active', null),
      id: 'collection.opencode-histories/log-of-a-killed-opencode',
      project: (observation) => statusOf(observation, 'in the log of the killed one'),
    },
    {
      expected: from('open', 'active', null),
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
      expected: from('back', 'deleted', 'active'),
      id: 'collection.opencode-histories/session-handed-over-later',
      project: (observation) => statusOf(observation, 'handed over later'),
    },
    {
      expected: from('resumed', 'active', null),
      id: 'collection.opencode-histories/new-while-disabled',
      project: (observation) => statusOf(observation, 'while disabled'),
    },
    {
      expected: {
        absent: notRead('not-detected', 'input-missing'),
        back: read(4),
        closed: read(13),
        disabled: notRead('detected', 'policy-disabled'),
        emptied: read(0),
        gone: read(0),
        locked: read(3),
        open: read(16),
        resumed: read(5),
        unchanged: read(13),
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
        back: [UNKNOWN_TYPE],
        closed: [REFUSED_CALL, UNKNOWN_TYPE],
        disabled: [],
        emptied: ['sqlite.identityChanged: no number', 'opencode.schema: no number'],
        gone: ['openDatabase: no number'],
        locked: ['openDatabase: no number', UNKNOWN_TYPE],
        open: [REFUSED_CALL, UNKNOWN_TYPE],
        resumed: [UNKNOWN_TYPE],
        unchanged: [REFUSED_CALL, UNKNOWN_TYPE],
      },
      id: 'collection.opencode-histories/what-was-left-out-is-said',
      project: (observation) => byCollection((action) => warningsIn(observation, action, SOURCE)),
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
        back: 15,
        closed: 13,
        disabled: 15,
        emptied: 16,
        gone: 16,
        locked: 13,
        open: 16,
        resumed: 16,
        unchanged: 13,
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
    const opencode = (file: string, statements: string, number: number, more: { readonly alone?: true } = {}) =>
      start('opencode-writer.ts', { ...more, file: `<home>/${file}`, modifiedAt: written(number), statements });
    const database = (file: string, statements: string, number: number) =>
      databaseFile(file, databaseOf(statements), written(number));

    await play('absent', collecting(1, 'opencode'), pass(0));
    for (const [file, statements] of [
      [LIVE, LIVE_AT_FIRST],
      [STABLE, STABLE_AT_FIRST],
    ] as const) {
      const used = await opencode(file, statements, 1);
      await used.close();
    }
    await play('closed', collecting(2, 'opencode'), pass(1));
    await play('unchanged', collecting(3, 'opencode'), pass(2));

    const alone = await opencode(LIVE, first('behind the lock'), 3, { alone: true });
    await play('locked', collecting(4, 'opencode'), pass(3));
    await alone.close();

    const killed = await opencode(STABLE, later('in the log of the killed one'), 4);
    await killed.kill();
    const open = await opencode(LIVE, first('in the log'), 4);
    await play('open', collecting(5, 'opencode'), pass(4));
    await open.close();

    await remove([`${STABLE}-shm`, `${STABLE}-wal`]);
    await write({ ...EMPTIED, ...databaseFile(STABLE, FOREIGN, written(5)) });
    await play('emptied', collecting(6, 'opencode'), pass(5));
    await remove([LIVE, `${LIVE}-wal`]);
    await write(databaseFile(STABLE, CUT, written(6)));
    await play('gone', collecting(7, 'opencode'), pass(6));
    await write({ ...database(LIVE, LIVE_IN_THE_END, 7), ...databaseFile(STABLE, WHOLE, written(7)) });
    await play('back', collecting(8, 'opencode'), pass(7));

    await play('disable', allowing(9, SOURCE, false), pass(8));
    await write(database(LIVE, LIVE_WHILE_DISABLED, 9));
    await play('disabled', collecting(10, 'opencode'), pass(9));
    await play('enable', allowing(11, SOURCE, true), pass(10));
    await play('resumed', collecting(12, 'opencode'), pass(11));

    const beside = await opencode(LIVE, first('beside the engine'), 12);
    const steps = { fresh: cli('--json'), stored: cli('report', '--stored', '--json') };
    await play('served', { besideEngine: true, kind: 'steps', steps }, pass(12));
    await beside.close();
  },
};
