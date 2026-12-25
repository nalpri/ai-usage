import type { JsonValue } from '../digest';
import { type Action, type Observation, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import type { Fixture } from '../sandbox/fixture';
import { allowing, changedBetween, collecting, servedRevision, sourceStateIn, warningsIn } from './collections';
import { listIn, type Row, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { cli, stepsOf } from './step-results';
import { machineFiles } from './synthetic';
import { claudeAnswer, claudeFile, claudeLines, claudeRequest, openedAndClosed } from './synthetic-claude';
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
import { HISTORY, HISTORY_ELSEWHERE, onlyColumns, RTK_TABLES, type RtkCommand, rtkCommand } from './synthetic-rtk';

const SOURCE = 'rtk.savings';
const pass = (number: number): string => new Date(Date.UTC(2026, 6, 15, 10, number * 5)).toISOString();
const written = (number: number): string => new Date(Date.UTC(2026, 6, 15, 9, number * 5)).toISOString();

interface Placed {
  readonly directory: string | null;
  readonly from: number;
  readonly hour: number;
  readonly to: number;
}
const placed = (hour: number, directory: string | null, from = 10, to = 20): Placed => ({ directory, from, hour, to });

/** A Session of Codex begins with its first turn, a second after it was opened. */
const FIRST_TURN = 1 / 60;

/** Each Session has a directory and minutes of an hour. Those that can take a command from each other share both. */
const SESSIONS = {
  plain: placed(0, '/work/plain'),
  // It does not say where it ran.
  nowhere: placed(0, null, 12, 17),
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
  'other tokens': placed(19, '/work/tokens'),
  'other number': placed(20, '/work/number'),
  'longer inside': placed(21, '/work/pair/app', 10, 40),
  'shorter above': placed(21, '/work/pair', 20, 30),
  // The two are as long and end together.
  'both in codex': placed(22, '/work/both'),
  'both in claude': placed(22, '/work/both', 10 + FIRST_TURN),
  retired: placed(23, '/work/retired', 14, 18),
  'beside the retired': placed(23, '/work/retired'),
  instant: placed(24, '/work/instant', 15, 15),
  slash: placed(25, '/work/slash/'),
  composed: placed(26, '/work/caf\u00E9'),
  relative: placed(27, 'work/./relative'),
  'largest input': placed(29, '/work/input'),
  'largest output': placed(30, '/work/output'),
  'first there': placed(31, '/work/came', 10, 50),
  'came later': placed(31, '/work/came', 20, 30),
  dated: placed(32, '/work/dated'),
  // The last one, so that whoever does not read to the end loses its commands.
  busy: placed(28, '/work/busy'),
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

const OF_CLAUDE_CODE: readonly Name[] = ['of claude code', 'both in claude', 'retired', 'instant', 'relative'];
const ofClaudeCode = (name: Name): Fixture['files'] => {
  const { directory, from, to } = SESSIONS[name];
  const [id, end, place] = [idOf(name), instant(name, to), directory === null ? {} : { cwd: directory }];
  const records = [
    claudeRequest(id, instant(name, from), `About ${name}`, place),
    claudeAnswer(id, { at: end, id: 'one', usage: { input: 600, output: 60 } }, place),
  ];
  return claudeFile(`${id}.jsonl`, claudeLines(records), end);
};

/** One that was opened and closed is no Session, and one that is known is retired. */
const withoutCall = (name: Name): Fixture['files'] =>
  claudeFile(`${idOf(name)}.jsonl`, claudeLines(openedAndClosed(idOf(name), instant(name, 50))), instant(name, 50));

/** A command in the directory of a Session, unless it is said where. */
const command = (name: Name, minute: number, saved: RtkCommand['saved'], more: Partial<RtkCommand> = {}): string =>
  rtkCommand({ at: instant(name, minute), directory: SESSIONS[name].directory, saved, ...more });

const MILLISECOND = 1 / 60_000;
const LARGEST = Number.MAX_SAFE_INTEGER;

/** What RTK noted of each Session, whoever reads it. */
const COMMANDS: Partial<Readonly<Record<Name, readonly string[]>>> = {
  alike: [command('alike', 15, 10)],
  'both in codex': [command('both in codex', 15, 10)],
  // Each of them is one, also when all of it is said of another one too.
  busy: Array.from({ length: 1200 }, () => command('busy', 15, 1)),
  composed: [
    command('composed', 15, 1),
    // Its last letter is spelled with two characters, or is a capital.
    command('composed', 15, 100, { directory: '/work/cafe\u0301' }),
    command('composed', 15, 1000, { directory: '/work/CAF\u00C9' }),
    // The name of the directory below ends with a byte that is no text.
    command('composed', 15, 2, { directory: Buffer.concat([Buffer.from('/work/caf\u00E9/'), Buffer.of(0xff)]) }),
  ],
  dated: [
    // Without a zone it is a time of this machine.
    command('dated', 15, 1, { at: instant('dated', 15).replace('T', ' ').slice(0, 19) }),
    // What is less than a millisecond after the last instant still belongs to it.
    command('dated', 22, 2, { at: instant('dated', 22).replace('Z', '999999+00:00') }),
    command('dated', 22 + MILLISECOND, 100),
    // As a program prints it that does not write ISO 8601.
    command('dated', 15, 4, { at: instant('dated', 15).replace('T', ' ').replace('Z', '456789 +00:00') }),
    command('dated', 15, 1000, { at: '1969-12-31T23:59:59Z' }),
  ],
  edges: [
    // Two minutes before and after are still a part of it.
    command('edges', 8 + FIRST_TURN, 1),
    command('edges', 22, 2),
    command('edges', 8 + FIRST_TURN - MILLISECOND, 100),
    command('edges', 22 + MILLISECOND, 1000),
  ],
  forgotten: [command('forgotten', 15, 30)],
  'first there': [command('first there', 25, 10)],
  // The second one belongs to nobody until the Session goes on.
  growing: [command('growing', 15, 10), command('growing', 35, 20)],
  'half forgotten': [command('half forgotten', 12, 10), command('half forgotten', 18, 20)],
  instant: [command('instant', 17, 10), command('instant', 17 + MILLISECOND, 100)],
  // Of each three the second one is too much for one of the sums, and the last one is not.
  largest: [command('largest', 12, LARGEST - 5), command('largest', 15, 10), command('largest', 18, 5)],
  'largest input': [
    command('largest input', 12, 1, { input: LARGEST }),
    command('largest input', 15, 10, { input: 1 }),
    command('largest input', 18, 100),
  ],
  'largest output': [
    command('largest output', 12, 1, { output: LARGEST }),
    command('largest output', 15, 10, { output: 1 }),
    command('largest output', 18, 100),
  ],
  'later twin': [command('later twin', 17, 10)],
  // The first one goes to the shorter Session in the directory above.
  'longer inside': [command('longer inside', 25, 10), command('longer inside', 35, 20)],
  miscounted: [
    command('miscounted', 11, LARGEST + 1),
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
  'other number': [command('other number', 12, 10), command('other number', 18, 20)],
  'other tokens': [command('other tokens', 15, 10)],
  plain: [
    // RTK writes more digits than a date of the application has, and may be anywhere.
    command('plain', 12, 100, { at: '2026-07-14T00:12:00.123456789+00:00', input: 147, output: 50 }),
    command('plain', 18, 30, { at: '2026-07-14T02:18:00+02:00', input: 40, output: 10 }),
    // A command that saved nothing is none of them.
    command('plain', 15, 0, { input: 5000, output: 5000 }),
    command('plain', 15, -5, { input: 5, output: 10 }),
    command('plain', 15, 1000, { at: 'yesterday' }),
    command('plain', 15, 1000, { directory: '' }),
    command('plain', 15, 1000, { directory: null }),
  ],
  relative: [command('relative', 15, 10, { directory: 'work//relative' })],
  retired: [command('retired', 15, 10)],
  short: [command('short', 19, 5), command('short', 22, 10), command('long', 40, 20)],
  slash: [
    command('slash', 15, 1, { directory: '/work/slash' }),
    command('slash', 15, 100, { directory: '/work/slash/docs' }),
    command('slash', 15, 1000, { directory: '/' }),
  ],
};

/** The same command, which saved something else. */
const OTHER_TOKENS = [command('other tokens', 15, 25)];
/** One command, which saved as much as two did. */
const OTHER_NUMBER = [command('other number', 15, 30)];
/** It saved as much as before, of another output. */
const OTHER_OUTPUT = [command('alike', 15, 10, { output: 3 })];
const but = (...names: readonly Name[]) => NAMES.filter((name) => !names.includes(name)).map((name) => COMMANDS[name]);

const historyOf = (...commands: readonly (readonly string[] | undefined)[]): string =>
  [RTK_TABLES, ...commands.flatMap((some) => some ?? [])].join('\n');
const AT_FIRST = but();

const LOGGED = [command('in the log', 15, 50)];
const LOCKED = [command('behind the lock', 15, 60)];
const WHILE_DAMAGED = [command('while damaged', 15, 70)];
const WHILE_DISABLED = [command('while disabled', 15, 90)];
const AFTER_CODEX = [command('after codex alone', 15, 85)];
const BESIDE = [command('beside the engine', 15, 95)];

/** RTK forgets what is old, and every count that is none but one, which is of no Session. */
const REFUSED_BEFORE = ['miscounted', 'largest', 'largest input', 'largest output'] as const;
const KEPT = [
  ...but('alike', 'forgotten', 'half forgotten', 'other number', 'other tokens', ...REFUSED_BEFORE),
  [command('plain', 15, 1.5, { directory: '/elsewhere' })],
  OTHER_NUMBER,
  OTHER_OUTPUT,
  OTHER_TOKENS,
  [command('half forgotten', 18, 20)],
  LOGGED,
  LOCKED,
];
const IN_THE_END = [...KEPT, WHILE_DAMAGED];

/** Its last page cannot be read any more. The first command still can. */
const DAMAGED = databaseOf(historyOf(WHILE_DAMAGED, ...AT_FIRST));
DAMAGED.fill(7, DAMAGED.length - 4096);
/** Nothing in it is a table of RTK. */
const FOREIGN = databaseOf('CREATE TABLE savings (id INTEGER PRIMARY KEY, data TEXT);');

/** What RTK has at the place of another platform. None of it is refused: what counts nowhere is left out in silence. */
const ELSEWHERE = [
  // As many commands saved as much as before, of another input.
  command('plain', 12, 100, { input: 4900, output: 50 }),
  command('plain', 18, 30, { input: 100, output: 10 }),
  command('plain', 15, 0),
  command('plain', 15, -5),
  command('plain', 15, 1000, { at: 'yesterday' }),
  command('plain', 15, 1000, { directory: '' }),
  command('plain', 15, 1000, { directory: null }),
];

/** All that is asked for of the table of RTK. */
const COLUMNS = ['timestamp', 'project_path', 'input_tokens', 'output_tokens', 'saved_tokens'];

/** Every action that collects, in the order they happen. */
const COLLECTIONS = [
  'absent',
  'first',
  'unchanged',
  'open',
  'locked',
  'let go',
  'other tokens',
  'other number',
  'damaged',
  'foreign',
  'short of a column',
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

/** The generation of the store, which tells whoever serves a report that there is another one to make. */
const generationOf = (observation: Observation, action: string): number =>
  Number(rowsOf(observation, action, 'usage_store_metadata')[0]?.value ?? 0);
/** How often one collection changed it. */
const advancedIn = (observation: Observation, action: string): number =>
  generationOf(observation, action) - generationOf(observation, COLLECTIONS[COLLECTIONS.indexOf(action) - 1] ?? action);
/** Of each one something else changes than of the others. */
const CHANGED_IN_PART = ['alike', 'other tokens', 'other number', 'plain'] as const;
/** How many commands people read of in a Session, what they saved, of how much and what was left of that. */
type Counts = readonly [commands: number, tokens: number, input: number, output: number];
const servedCounts = (observation: Observation, action: string, name: Name): JsonValue[] => {
  const { source_row_json = null } =
    servedRows(observation, action).find((row) => valueAt(row.source_row_json ?? null, SESSION_ID) === idOf(name)) ??
    {};
  return ['rtkCommandCount', 'rtkSavedTokens', 'rtkInputTokens', 'rtkOutputTokens'].map(
    (key) => valueAt(source_row_json, ['json', key]) ?? null,
  );
};
const changedInPart = (
  steps: Readonly<Record<string, Readonly<Record<'input' | 'number' | 'output' | 'tokens', Counts>>>>,
): JsonValue =>
  Object.fromEntries(
    Object.entries(steps).map(([action, { input, number, output, tokens }]) => {
      const counts = [output, tokens, number, input];
      const stored = CHANGED_IN_PART.map((name, index) => savedOf(name, ...(counts[index] as Counts)));
      return [action, { served: counts, stored }];
    }),
  );
/** Of how much the commands of one Session saved something, which is all that the other place tells otherwise. */
const PLACES = changing({ back: 187, elsewhere: 5000, first: 187 });
const STORED_SAVINGS = changing({ absent: 0, back: 33, first: 28, 'let go': 31, open: 30, resumed: 34 });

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

const CSV_COLUMNS = [
  'rtk_saved_tokens',
  'rtk_input_tokens',
  'rtk_output_tokens',
  'rtk_savings_pct',
  'rtk_command_count',
];
/** What the table of a report and its CSV say of a Session. */
const printedOf = (observation: Observation, name: Name): Row => {
  const lines = (step: string): string[] =>
    String(valueAt(stepsOf(observation, 'served')[step] ?? null, ['stdout']) ?? '').split('\n');
  const lineOf = (step: string): string => lines(step).find((line) => line.includes(`About ${name}`)) ?? '';
  const columns = lines('csv')[0]?.split(',') ?? [];
  const cells = lineOf('csv').split(',');
  // The columns of a table end where their headings do.
  const end = (lines('table')[0]?.indexOf('  RTK') ?? 0) + '  RTK'.length;
  return {
    csv: CSV_COLUMNS.map((column) => cells[columns.indexOf(column)] ?? null),
    session: name,
    table: lineOf('table')
      .slice(end - 8, end)
      .trim(),
  };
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
      expected: [savedOf('plain', 2, 130, 187, 60), savedOf('of claude code', 1, 40, 60, 20)],
      id: 'collection.rtk-savings/commands-of-a-session',
      project: (observation) => savedIn(observation, 'first', ['plain', 'of claude code', 'quiet', 'nowhere']),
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
      expected: [
        savedOf('miscounted', 1, 5, 7, 2),
        savedOf('largest', 2, LARGEST),
        savedOf('largest input', 2, 101, LARGEST),
        savedOf('largest output', 2, 101, 0, LARGEST),
      ],
      id: 'collection.rtk-savings/counts-that-are-none',
      project: (observation) =>
        savedIn(observation, 'first', ['miscounted', 'largest', 'largest input', 'largest output']),
    },
    {
      // A shorter one goes first, although the longer one has the directory of the command. Of two that are alike it is the
      // one of Claude Code, whose key comes first, and not the one with the first name.
      expected: [savedOf('longer inside', 1, 20), savedOf('shorter above', 1, 10), savedOf('both in claude', 1, 10)],
      id: 'collection.rtk-savings/sessions-that-overlap',
      project: (observation) =>
        savedIn(observation, 'first', ['longer inside', 'shorter above', 'both in codex', 'both in claude']),
    },
    {
      expected: [savedOf('dated', 3, 7), savedOf('instant', 1, 10)],
      id: 'collection.rtk-savings/dates-as-they-are-written',
      project: (observation) => savedIn(observation, 'first', ['dated', 'instant']),
    },
    {
      expected: [savedOf('slash', 1, 1), savedOf('composed', 2, 3), savedOf('relative', 1, 10)],
      id: 'collection.rtk-savings/directories-as-they-are-spelled',
      project: (observation) => savedIn(observation, 'first', ['slash', 'composed', 'relative']),
    },
    {
      expected: [savedOf('busy', 1200, 1200)],
      id: 'collection.rtk-savings/many-commands-that-are-alike',
      project: (observation) => savedIn(observation, 'first', ['busy']),
    },
    {
      // What the first one was given stays with it, so the command counts twice from then on.
      expected: { came: changing({ open: 10 }), there: changing({ first: 10 }) },
      id: 'collection.rtk-savings/shorter-session-that-comes-later',
      project: (observation) => ({
        came: savedBy(observation, 'came later'),
        there: savedBy(observation, 'first there'),
      }),
    },
    {
      expected: { beside: changing({ back: 10 }), retired: changing({ first: 10 }) },
      id: 'collection.rtk-savings/session-that-is-retired',
      project: (observation) => ({
        beside: savedBy(observation, 'beside the retired'),
        retired: savedBy(observation, 'retired'),
      }),
    },
    {
      // One of the counts is enough to change what is stored and the report. In the last three collections nothing else
      // changed, and the generation of the store follows the tokens, the number and the input.
      expected: {
        advanced: { elsewhere: 1, 'other number': 1, 'other tokens': 1 },
        savings: changedInPart({
          elsewhere: { input: [2, 130, 5000, 60], number: [1, 30, 0, 0], output: [1, 10, 0, 3], tokens: [1, 25, 0, 0] },
          'let go': { input: [2, 130, 187, 60], number: [2, 30, 0, 0], output: [1, 10, 0, 3], tokens: [1, 10, 0, 0] },
          locked: { input: [2, 130, 187, 60], number: [2, 30, 0, 0], output: [1, 10, 0, 0], tokens: [1, 10, 0, 0] },
          'other number': {
            input: [2, 130, 187, 60],
            number: [1, 30, 0, 0],
            output: [1, 10, 0, 3],
            tokens: [1, 25, 0, 0],
          },
          'other tokens': {
            input: [2, 130, 187, 60],
            number: [2, 30, 0, 0],
            output: [1, 10, 0, 3],
            tokens: [1, 25, 0, 0],
          },
        }),
      },
      id: 'collection.rtk-savings/savings-that-change-in-part',
      project: (observation) => {
        const inEach = (actions: readonly string[], tell: (action: string) => JsonValue): JsonValue =>
          Object.fromEntries(actions.map((action) => [action, tell(action)]));
        const alone = ['elsewhere', 'other number', 'other tokens'];
        return {
          advanced: inEach(alone, (action) => advancedIn(observation, action)),
          savings: inEach([...alone, 'let go', 'locked'], (action) => ({
            served: CHANGED_IN_PART.map((name) => servedCounts(observation, action, name)),
            stored: savedIn(observation, action, CHANGED_IN_PART),
          })),
        };
      },
    },
    {
      // Whoever opens the store with the application in use finds them all.
      expected: { readBack: STORED_SAVINGS, stored: STORED_SAVINGS },
      id: 'collection.rtk-savings/savings-are-read-back',
      project: (observation) => {
        const savings = (action: string) => rowsOf(observation, action, 'usage_row_enrichments');
        return {
          readBack: byCollection((action) => savings(action).filter(({ areReadBack }) => areReadBack === true).length),
          stored: byCollection((action) => savings(action).length),
        };
      },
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
      expected: { served: PLACES, stored: PLACES },
      id: 'collection.rtk-savings/database-at-another-place',
      project: (observation) => ({
        served: byCollection((action) => servedCounts(observation, action, 'plain')[2] ?? null),
        stored: byCollection((action) => savedIn(observation, action, ['plain'])[0]?.input ?? null),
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
        back: read(26),
        damaged: read(0),
        disabled: notRead('detected', 'policy-disabled'),
        elsewhere: read(1, 'success'),
        first: read(28),
        foreign: read(0),
        gone: notRead('not-detected', 'input-missing'),
        'let go': read(30),
        locked: read(0),
        open: read(29),
        // The sums that are too large are all that is refused then.
        'other number': read(29),
        'other tokens': read(30),
        resumed: read(27),
        'short of a column': read(0),
        unchanged: read(28),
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
        'short of a column': UNREAD,
      }),
      id: 'collection.rtk-savings/what-was-left-out-is-said',
      project: (observation) => byCollection((action) => warningsIn(observation, action, SOURCE)),
    },
    {
      expected: {
        advanced: 0,
        files: [],
        published: 1,
        report: 'the same',
        revision: 'the same',
        sessions: 'the same',
        term: 'later',
      },
      id: 'collection.rtk-savings/unchanged-histories-write-nothing',
      project: (observation) => ({
        ...changedBetween(observation, ['first', 'unchanged']),
        advanced: advancedIn(observation, 'unchanged'),
      }),
    },
    {
      // A Session that came while RTK could not be read is there without its savings.
      expected: changing({
        absent: { saved: 0, sessions: 36 },
        back: { saved: 32, sessions: 38 },
        damaged: { saved: 31, sessions: 39 },
        first: { saved: 28, sessions: 36 },
        'let go': { saved: 31, sessions: 38 },
        locked: { saved: 30, sessions: 38 },
        open: { saved: 30, sessions: 37 },
        resumed: { saved: 33, sessions: 38 },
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
    {
      expected: [
        { csv: ['130', '187', '60', '69.52', '2'], session: 'plain', table: '70%' },
        { csv: ['', '', '', '', ''], session: 'quiet', table: '' },
      ],
      id: 'collection.rtk-savings/savings-as-they-are-printed',
      project: (observation) => (['plain', 'quiet'] as const).map((name) => printedOf(observation, name)),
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

    const later: readonly Name[] = [
      'behind the lock',
      'while damaged',
      'after codex alone',
      'came later',
      'beside the engine',
    ];
    const atFirst = NAMES.filter((name) => !later.includes(name));
    await write(
      Object.assign(
        {},
        ...atFirst.map((name) => (OF_CLAUDE_CODE.includes(name) ? ofClaudeCode(name) : sessionOf(name))),
      ),
    );
    await collect('absent');
    await history(historyOf(...AT_FIRST));
    await collect('first');
    await collect('unchanged');

    await write({ ...sessionOf('growing', 40), ...sessionOf('came later') });
    const open = await rtk(LOGGED);
    await collect('open');
    await open.close();

    await write(sessionOf('behind the lock'));
    const alone = await rtk(LOCKED, { alone: true });
    await collect('locked');
    await alone.close();
    await history(historyOf(...but('alike'), OTHER_OUTPUT, LOGGED, LOCKED));
    await collect('let go');
    await history(historyOf(...but('alike', 'other tokens'), OTHER_OUTPUT, LOGGED, LOCKED, OTHER_TOKENS));
    await collect('other tokens');
    const settled = but('alike', 'miscounted', 'other number', 'other tokens');
    await history(historyOf(...settled, OTHER_OUTPUT, LOGGED, LOCKED, OTHER_NUMBER, OTHER_TOKENS));
    await collect('other number');

    await write(sessionOf('while damaged'));
    // Nobody asks there while there is one at the place of this platform, whether that one can be read or not.
    await history(historyOf([command('plain', 15, 5000)]), HISTORY_ELSEWHERE);
    await history(DAMAGED);
    await collect('damaged');
    await history(FOREIGN);
    await collect('foreign');
    await history(historyOf(...AT_FIRST, [onlyColumns(...COLUMNS.filter((column) => column !== 'output_tokens'))]));
    await collect('short of a column');
    await remove([HISTORY, HISTORY_ELSEWHERE]);
    await write(sessionOf('forgotten', 30));
    await collect('gone');
    await history(historyOf(ELSEWHERE, [onlyColumns(...COLUMNS)]), HISTORY_ELSEWHERE);
    await collect('elsewhere');
    // The one that belongs to this platform tells, whatever the other one says.
    await write(withoutCall('retired'));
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

    await write(sessionOf('beside the engine'));
    await history(historyOf(...IN_THE_END, WHILE_DISABLED, AFTER_CODEX, BESIDE));
    const stored = (...more: readonly string[]) => cli('report', '--stored', ...more);
    const steps = { csv: stored('--csv'), fresh: cli('--json'), stored: stored('--json'), table: stored() };
    await next('served', () => ({ besideEngine: true, kind: 'steps', steps }));
  },
};
