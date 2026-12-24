import type { JsonValue } from '../digest';
import { type Action, type Observation, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import type { Fixture } from '../sandbox/fixture';
import { allowing, changedBetween, collecting, servedRevision, sourceStateIn, warningsIn } from './collections';
import { listIn, type Row, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { cli, stepsOf } from './step-results';
import { machineFiles } from './synthetic';
import { claudeAnswer, claudeFile, claudeLines, claudeRequest } from './synthetic-claude';
import {
  type CodexUsage,
  linesOf,
  rolloutEnd,
  rolloutFile,
  rolloutPath,
  rolloutStart,
  tokenCount,
} from './synthetic-codex';
import { databaseFile, databaseOf } from './synthetic-database';
import { HISTORY, HISTORY_ELSEWHERE, RTK_TABLES, type RtkCommand, rtkCommand } from './synthetic-rtk';

const SOURCE = 'rtk.savings';
const pass = (number: number): string => new Date(Date.UTC(2026, 6, 15, 10, number * 5)).toISOString();
const written = (number: number): string => new Date(Date.UTC(2026, 6, 15, 9, number * 5)).toISOString();

interface Placed {
  readonly directory: string;
  readonly from: number;
  readonly hour: number;
  readonly to: number;
}
const placed = (hour: number, directory: string, from = 10, to = 20): Placed => ({ directory, from, hour, to });

/** Each Session has a directory and minutes of an hour. Those that can take a command from each other share both. */
const SESSIONS = {
  plain: placed(0, '/work/plain'),
  'of claude code': placed(1, '/work/claude'),
  quiet: placed(2, '/work/quiet'),
  edges: placed(3, '/work/edges'),
  nested: placed(4, '/work/nested'),
  long: placed(5, '/work/shared', 0, 55),
  short: placed(5, '/work/shared', 20, 25),
  'earlier twin': placed(6, '/work/twins', 10, 20),
  'later twin': placed(6, '/work/twins', 14, 24),
  alike: placed(7, '/work/alike'),
  'just alike': placed(7, '/work/alike'),
  miscounted: placed(8, '/work/miscounted'),
  largest: placed(9, '/work/largest'),
  growing: placed(10, '/work/growing'),
  'half forgotten': placed(11, '/work/half'),
  forgotten: placed(12, '/work/forgotten'),
  'in the log': placed(13, '/work/log'),
  'behind the lock': placed(14, '/work/lock'),
  'while damaged': placed(15, '/work/damaged'),
  'after codex alone': placed(16, '/work/alone'),
  'while disabled': placed(17, '/work/disabled'),
  'beside the engine': placed(18, '/work/engine'),
} as const satisfies Readonly<Record<string, Placed>>;
type Name = keyof typeof SESSIONS;
const NAMES = Object.keys(SESSIONS) as readonly Name[];

const instant = (name: Name, minute: number): string =>
  new Date(Date.UTC(2026, 6, 14, SESSIONS[name].hour, 0, 0, Math.round(minute * 60_000))).toISOString();
const idOf = (name: Name): string => `60000000-0000-4000-8000-${String(NAMES.indexOf(name)).padStart(12, '0')}`;
const NAME_OF: ReadonlyMap<JsonValue, Name> = new Map(NAMES.map((name) => [idOf(name), name]));
const nameOf = (id: JsonValue): JsonValue => NAME_OF.get(id) ?? id;

const USE: CodexUsage = { cached: 400, input: 1000, output: 100 };

/** A Session of Codex, which may go on for longer than was planned. */
const sessionOf = (name: Name, to: number = SESSIONS[name].to): Fixture['files'] => {
  const { directory, from } = SESSIONS[name];
  const [at, end, id] = [instant(name, from), instant(name, to), idOf(name)];
  const lines = [
    ...rolloutStart({ at, directory, id, prompt: `About ${name}` }),
    tokenCount(end, USE),
    rolloutEnd(id, end),
  ];
  return rolloutFile(rolloutPath(at, id), linesOf(lines), end);
};

const ofClaudeCode = (name: Name): Fixture['files'] => {
  const { directory: cwd, from, to } = SESSIONS[name];
  const [id, end] = [idOf(name), instant(name, to)];
  const records = [
    claudeRequest(id, instant(name, from), `About ${name}`, { cwd }),
    claudeAnswer(id, { at: end, id: 'one', usage: { input: 600, output: 60 } }, { cwd }),
  ];
  return claudeFile(`${id}.jsonl`, claudeLines(records), end);
};

/** A command in the directory of a Session, unless it is said where. */
const command = (name: Name, minute: number, saved: RtkCommand['saved'], more: Partial<RtkCommand> = {}): string =>
  rtkCommand({ at: instant(name, minute), directory: SESSIONS[name].directory, saved, ...more });

const MILLISECOND = 1 / 60_000;
/** A Session of Codex begins with its first turn, a second after it was opened. */
const FIRST_TURN = 1 / 60;
const LARGEST = Number.MAX_SAFE_INTEGER;

/** What RTK noted of each Session, whoever reads it. */
const COMMANDS: Partial<Readonly<Record<Name, readonly string[]>>> = {
  alike: [command('alike', 15, 10)],
  edges: [
    // Two minutes before and after are still a part of it.
    command('edges', 8 + FIRST_TURN, 1),
    command('edges', 22, 2),
    command('edges', 8 + FIRST_TURN - MILLISECOND, 100),
    command('edges', 22 + MILLISECOND, 1000),
  ],
  forgotten: [command('forgotten', 15, 30)],
  // The second one belongs to nobody until the Session goes on.
  growing: [command('growing', 15, 10), command('growing', 35, 20)],
  'half forgotten': [command('half forgotten', 12, 10), command('half forgotten', 18, 20)],
  largest: [command('largest', 12, LARGEST), command('largest', 15, 1), command('largest', 18, LARGEST + 1)],
  'later twin': [command('later twin', 17, 10)],
  miscounted: [
    command('miscounted', 11, 1.5),
    command('miscounted', 12, 'many'),
    command('miscounted', 13, 100, { input: -1 }),
    command('miscounted', 14, 100, { output: 'few' }),
    command('miscounted', 15, 5, { input: 7, output: 2 }),
  ],
  nested: [
    command('nested', 15, 1, { directory: '/work/nested/packages/web' }),
    command('nested', 15, 2, { directory: '/work' }),
    command('nested', 15, 4, { directory: '/work/other/../nested/./docs/' }),
    command('nested', 15, 100, { directory: '/work/nested-too' }),
    command('nested', 15, 1000, { directory: '/elsewhere/nested' }),
  ],
  'of claude code': [command('of claude code', 15, 40, { input: 60, output: 20 })],
  plain: [
    // RTK writes more digits than a date of the application has, and may be anywhere.
    command('plain', 12, 100, { at: '2026-07-14T00:12:00.123456789+00:00', input: 150, output: 50 }),
    command('plain', 18, 30, { at: '2026-07-14T02:18:00+02:00', input: 40, output: 10 }),
    // A command that saved nothing is none of them.
    command('plain', 15, 0, { input: 5000, output: 5000 }),
    command('plain', 15, -5, { input: 5, output: 10 }),
    command('plain', 15, 1000, { at: 'yesterday' }),
    command('plain', 15, 1000, { directory: '' }),
  ],
  short: [command('short', 19, 5), command('short', 22, 10), command('long', 40, 20)],
};

const historyOf = (...commands: readonly (readonly string[] | undefined)[]): string =>
  [RTK_TABLES, ...commands.flatMap((some) => some ?? [])].join('\n');
const AT_FIRST = Object.values(COMMANDS);

const LOGGED = [command('in the log', 15, 50)];
const LOCKED = [command('behind the lock', 15, 60)];
const WHILE_DAMAGED = [command('while damaged', 15, 70)];
const WHILE_DISABLED = [command('while disabled', 15, 90)];
const AFTER_CODEX = [command('after codex alone', 15, 85)];
const BESIDE = [command('beside the engine', 15, 95)];

/** RTK forgets what is old. */
const KEPT = [
  ...NAMES.filter((name) => name !== 'forgotten' && name !== 'half forgotten').map((name) => COMMANDS[name]),
  [command('half forgotten', 18, 20)],
  LOGGED,
  LOCKED,
];
const IN_THE_END = [...KEPT, WHILE_DAMAGED];

/** Its first page says what tables there are, and nothing after it can be read. */
const DAMAGED = databaseOf(historyOf(...AT_FIRST)).fill(7, 4096);
/** Nothing in it is a table of RTK. */
const FOREIGN = databaseOf('CREATE TABLE savings (id INTEGER PRIMARY KEY, data TEXT);');

/** Every action that collects, in the order they happen. */
const COLLECTIONS = [
  'absent',
  'first',
  'unchanged',
  'open',
  'locked',
  'let go',
  'damaged',
  'foreign',
  'gone',
  'elsewhere',
  'back',
  'disabled',
  'resumed',
];
const POLICY = '<home>/.config/ai-usage/config.json';

const byCollection = <Value>(tell: (action: string) => Value) =>
  Object.fromEntries(COLLECTIONS.map((action) => [action, tell(action)]));

/** A value for each collection: the one of the last collection named that is not after it. */
const changing = (steps: Readonly<Record<string, JsonValue>>) => {
  let value: JsonValue = null;
  return byCollection((action) => {
    value = steps[action] === undefined ? value : steps[action];
    return value;
  });
};

const savedOf = (name: Name, commands: number, tokens: number, input = 0, output = 0): Row => ({
  commands,
  input,
  output,
  saved: tokens,
  session: name,
});

/** What is stored that RTK saved in these Sessions, in the order of the names. */
const savedIn = (observation: Observation, action: string, names: readonly Name[]): Row[] => {
  const sessions = new Map(
    rowsOf(observation, action, 'usage_rows').map((row) => [row.row_key, nameOf(row.source_session_id ?? null)]),
  );
  const savings = rowsOf(observation, action, 'usage_row_enrichments').map(({ payload_json = null, row_key }) => {
    const told = (key: string): JsonValue => valueAt(payload_json, ['json', key]) ?? null;
    return {
      commands: told('rtkCommandCount'),
      input: told('rtkInputTokens'),
      output: told('rtkOutputTokens'),
      saved: told('rtkSavedTokens'),
      session: sessions.get(row_key) ?? null,
    };
  });
  return names.flatMap((name) => savings.filter(({ session: of }) => of === name));
};

const savedBy = (observation: Observation, name: Name) =>
  byCollection((action) => savedIn(observation, action, [name])[0]?.saved ?? null);

const SESSION_ID = ['json', 'source', 'sourceSessionId'];
const servedRows = (observation: Observation, action: string): Row[] => {
  const revision = servedRevision(observation, action);
  return rowsOf(observation, action, 'served_report_rows').filter((row) => row.revision === revision);
};

/** How many Sessions people read of, and in how many of them RTK saved something. */
const servedIn = (observation: Observation, action: string): Row => {
  const sessions = servedRows(observation, action);
  return { saved: sessions.filter((row) => Number(row.rtk_saved_tokens) > 0).length, sessions: sessions.length };
};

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

/** What people read that RTK saved in a Session. */
const servedOf = (observation: Observation, action: string, name: Name): JsonValue =>
  servedRows(observation, action).find((row) => valueAt(row.source_row_json ?? null, SESSION_ID) === idOf(name))
    ?.rtk_saved_tokens ?? null;
const PLACES = changing({ back: 130, elsewhere: 5000, first: 130 });

/** That counts were refused is said, and not how many. */
const REFUSED = ['metricValidation: no number'];
const UNREAD = ['sqlite.all: no number'];

/** What a report says of some Sessions. */
const reportedIn = (observation: Observation, step: string): Row[] => {
  const sessions = listIn(stepsOf(observation, 'served')[step] ?? null, ['stdout']);
  const names: readonly Name[] = ['plain', 'quiet', 'beside the engine'];
  return names.flatMap((name) =>
    sessions
      .filter(({ source = null }) => valueAt(source, ['sourceSessionId']) === idOf(name))
      .map((row) => ({ commands: row.rtkCommandCount ?? null, saved: row.rtkSavedTokens ?? null, session: name })),
  );
};
const REPORTED = [
  { commands: 2, saved: 130, session: 'plain' },
  { commands: null, saved: null, session: 'quiet' },
  { commands: 1, saved: 95, session: 'beside the engine' },
];

export const collectionRtkSavings: Scenario = {
  cases: [
    ...sharedCases('collection.rtk-savings', {
      files: [
        // A reader notes in the index how far it reads.
        {
          action: 'open',
          change: 'modified',
          content: { length: 32_768 },
          kind: 'file',
          mode: '600',
          path: `<home>/${HISTORY}-shm`,
        },
        {
          action: 'disable',
          change: 'added',
          content: { sourcePolicies: { [SOURCE]: { enabled: false } } },
          kind: 'file',
          mode: '600',
          path: POLICY,
        },
        { action: 'enable', change: 'modified', content: {}, kind: 'file', mode: '600', path: POLICY },
      ],
    }),
    {
      expected: [savedOf('plain', 2, 130, 190, 60), savedOf('of claude code', 1, 40, 60, 20)],
      id: 'collection.rtk-savings/commands-of-a-session',
      project: (observation) => savedIn(observation, 'first', ['plain', 'of claude code', 'quiet']),
    },
    {
      expected: [savedOf('edges', 2, 3)],
      id: 'collection.rtk-savings/minutes-around-a-session',
      project: (observation) => savedIn(observation, 'first', ['edges']),
    },
    {
      // A name that only begins like the one of the directory is another directory.
      expected: [savedOf('nested', 3, 7)],
      id: 'collection.rtk-savings/directories-above-and-below',
      project: (observation) => savedIn(observation, 'first', ['nested']),
    },
    {
      expected: [savedOf('long', 1, 20), savedOf('short', 2, 15)],
      id: 'collection.rtk-savings/shortest-session',
      project: (observation) => savedIn(observation, 'first', ['long', 'short']),
    },
    {
      // The one that ended last, and then the one whose name comes first.
      expected: [savedOf('later twin', 1, 10), savedOf('alike', 1, 10)],
      id: 'collection.rtk-savings/sessions-of-the-same-length',
      project: (observation) => savedIn(observation, 'first', ['earlier twin', 'later twin', 'alike', 'just alike']),
    },
    {
      // What cannot be counted, or not together with the rest, is left out with all that the command tells.
      expected: [savedOf('miscounted', 1, 5, 7, 2), savedOf('largest', 1, LARGEST)],
      id: 'collection.rtk-savings/counts-that-are-none',
      project: (observation) => savedIn(observation, 'first', ['miscounted', 'largest']),
    },
    {
      expected: changing({ first: 10, open: 30 }),
      id: 'collection.rtk-savings/session-that-goes-on',
      project: (observation) => savedBy(observation, 'growing'),
    },
    {
      // No Session changed for it, and RTK is still running.
      expected: changing({ open: 50 }),
      id: 'collection.rtk-savings/log-of-a-running-rtk',
      project: (observation) => savedBy(observation, 'in the log'),
    },
    {
      // Neither a database that cannot be read, nor one that is gone, nor what RTK forgot takes any away.
      expected: {
        'behind the lock': changing({ 'let go': 60 }),
        forgotten: changing({ first: 30 }),
        'half forgotten': changing({ back: 20, first: 30 }),
        'while damaged': changing({ back: 70 }),
      },
      id: 'collection.rtk-savings/savings-that-stay',
      project: (observation) =>
        Object.fromEntries(
          (['behind the lock', 'forgotten', 'half forgotten', 'while damaged'] as const).map((name) => [
            name,
            savedBy(observation, name),
          ]),
        ),
    },
    {
      // Nothing else changed then, and the report says it.
      expected: { served: { ...PLACES, absent: 0 }, stored: PLACES },
      id: 'collection.rtk-savings/database-at-another-place',
      project: (observation) => ({
        served: byCollection((action) => servedOf(observation, action, 'plain')),
        stored: savedBy(observation, 'plain'),
      }),
    },
    {
      expected: changing({ resumed: 90 }),
      id: 'collection.rtk-savings/new-while-disabled',
      project: (observation) => savedBy(observation, 'while disabled'),
    },
    {
      expected: {
        absent: notRead('not-detected', 'input-missing'),
        back: read(15),
        damaged: read(0),
        disabled: notRead('detected', 'policy-disabled'),
        elsewhere: read(1, 'success'),
        first: read(13),
        foreign: read(0),
        gone: notRead('not-detected', 'input-missing'),
        'let go': read(15),
        locked: read(0),
        open: read(14),
        resumed: read(16),
        unchanged: read(13),
      },
      id: 'collection.rtk-savings/source-states',
      project: (observation) => byCollection((action) => sourceStateIn(observation, action, SOURCE)),
    },
    {
      expected: changing({
        absent: [],
        back: REFUSED,
        damaged: UNREAD,
        disabled: [],
        elsewhere: [],
        first: REFUSED,
        foreign: UNREAD,
        gone: [],
        'let go': REFUSED,
        locked: ['openDatabase: no number'],
        resumed: REFUSED,
      }),
      id: 'collection.rtk-savings/what-was-left-out-is-said',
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
      id: 'collection.rtk-savings/unchanged-histories-write-nothing',
      project: (observation) => changedBetween(observation, ['first', 'unchanged']),
    },
    {
      // A Session that came while RTK could not be read is there without its savings.
      expected: changing({
        absent: { saved: 0, sessions: 19 },
        back: { saved: 16, sessions: 21 },
        damaged: { saved: 15, sessions: 21 },

        first: { saved: 13, sessions: 19 },
        'let go': { saved: 15, sessions: 20 },
        locked: { saved: 14, sessions: 20 },
        open: { saved: 14, sessions: 19 },
        resumed: { saved: 17, sessions: 21 },
      }),
      id: 'collection.rtk-savings/served-savings',
      project: (observation) => byCollection((action) => servedIn(observation, action)),
    },
    {
      // Whoever asks for the histories of Codex is told what RTK saved in them.
      expected: { served: 85, stored: [savedOf('after codex alone', 1, 85)] },
      id: 'collection.rtk-savings/session-that-codex-alone-tells',
      project: (observation) => ({
        served: servedOf(observation, 'codex alone', 'after codex alone'),
        stored: savedIn(observation, 'codex alone', ['after codex alone']),
      }),
    },
    {
      expected: { fresh: REPORTED, stored: REPORTED },
      id: 'collection.rtk-savings/engine-that-serves',
      project: (observation) => ({
        fresh: reportedIn(observation, 'fresh'),
        stored: reportedIn(observation, 'stored'),
      }),
    },
  ],
  collects: [`collection.source/${SOURCE}`],
  fixture: { files: { ...machineFiles }, id: 'collection.rtk-savings', tools: {}, version: 1 },
  id: 'collection.rtk-savings',
  perform: async ({ play, remove, start, write }) => {
    // How many actions there were. Each comes five minutes after the last one.
    let done = 0;
    const next = async (name: string, action: (sequence: number) => Action): Promise<void> => {
      const time = pass(done);
      done += 1;
      await play(name, action(done), time);
    };
    const collect = (name: string) => next(name, (sequence) => collecting(sequence, null));
    const allow = (name: string, enabled: boolean) => next(name, (sequence) => allowing(sequence, SOURCE, enabled));
    const history = (bytes: Uint8Array | string, file = HISTORY) =>
      write(databaseFile(file, typeof bytes === 'string' ? databaseOf(bytes) : bytes, written(done)));
    const rtk = (commands: readonly string[], more: { readonly alone?: true } = {}) =>
      start('database-writer.ts', {
        ...more,
        file: `<home>/${HISTORY}`,
        modifiedAt: written(done),
        statements: commands.join('\n'),
      });

    const later: readonly Name[] = ['behind the lock', 'while damaged', 'of claude code', 'after codex alone'];
    await write({
      ...Object.assign({}, ...NAMES.filter((name) => !later.includes(name)).map((name) => sessionOf(name))),
      ...ofClaudeCode('of claude code'),
    });
    await collect('absent');
    await history(historyOf(...AT_FIRST));
    await collect('first');
    await collect('unchanged');

    await write(sessionOf('growing', 40));
    const open = await rtk(LOGGED);
    await collect('open');
    await open.close();

    await write(sessionOf('behind the lock'));
    const alone = await rtk(LOCKED, { alone: true });
    await collect('locked');
    await alone.close();
    await history(historyOf(...AT_FIRST, LOGGED, LOCKED));
    await collect('let go');

    await write(sessionOf('while damaged'));
    await history(DAMAGED);
    await collect('damaged');
    await history(FOREIGN);
    await collect('foreign');
    await remove([HISTORY]);
    await write(sessionOf('forgotten', 30));
    await collect('gone');
    await history(historyOf([command('plain', 15, 5000)]), HISTORY_ELSEWHERE);
    await collect('elsewhere');
    // The one that belongs to this platform tells, whatever the other one says.
    await history(historyOf(...IN_THE_END));
    await collect('back');

    await allow('disable', false);
    await history(historyOf(...IN_THE_END, WHILE_DISABLED));
    await collect('disabled');
    await allow('enable', true);
    await collect('resumed');

    await write(sessionOf('after codex alone'));
    await history(historyOf(...IN_THE_END, WHILE_DISABLED, AFTER_CODEX));
    await next('codex alone', (sequence) => collecting(sequence, 'codex'));

    await history(historyOf(...IN_THE_END, WHILE_DISABLED, AFTER_CODEX, BESIDE));
    const steps = { fresh: cli('--json'), stored: cli('report', '--stored', '--json') };
    await next('served', () => ({ besideEngine: true, kind: 'steps', steps }));
  },
};
