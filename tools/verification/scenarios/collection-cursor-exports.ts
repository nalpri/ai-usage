import { type JsonValue, sha256 } from '../digest';
import { type Observation, recordOf, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import type { Fixture } from '../sandbox/fixture';
import {
  ALL_SOURCES,
  allowing,
  asking,
  changedBetween,
  collecting,
  sourceStateIn,
  storedSessions,
  warningsIn,
} from './collections';
import { listIn, pick, type Row, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { cli, stepsOf, textOf } from './step-results';
import { machineFiles, UNPRICED_MODEL } from './synthetic';
import { answer, type CursorUse, conversation, question, STATE, STATE_TABLES } from './synthetic-cursor';
import { databaseFile, databaseOf } from './synthetic-database';

const SOURCE = 'cursor.sessions';
const ABSENT = '<absent>';
const MINUTE = 60_000;
const pass = (number: number): string => new Date(Date.UTC(2026, 6, 15, 10, number * 5)).toISOString();
const written = (number: number): string => new Date(Date.UTC(2026, 6, 15, 9, number * 5)).toISOString();
/** An instant of the day of all conversations. */
const at = (hour: number, minute = 0, second = 0, millisecond = 0): string =>
  new Date(Date.UTC(2026, 6, 14, hour, minute, second, millisecond)).toISOString();

/** Who the exports are about, and somebody else who is in them. Neither is told anywhere. */
const OWNER = 'owner@example.invalid';
const COLLEAGUE = 'colleague@example.invalid';
/** What stands in a line that is left out: a formula and a place on somebody's machine. */
const FORMULA = '=HYPERLINK("https://otter-3391.invalid")';
const PLACE = '/home/somebody/heron-5521';
/** What stands in a column that nothing is read from, and in one that Cursor's exports do not have. */
const AGENT = 'lynx-4410';
const NOTE = 'badger-8830';

const COLUMNS = [
  'Date',
  'User',
  'Cloud Agent ID',
  'Automation ID',
  'Kind',
  'Model',
  'Max Mode',
  'Input (w/ Cache Write)',
  'Input (w/o Cache Write)',
  'Cache Read',
  'Output Tokens',
  'Total Tokens',
  'Cost',
] as const;
type Line = Partial<Record<(typeof COLUMNS)[number], string>>;

interface Turn {
  readonly agent?: string;
  readonly at: string;
  readonly cached?: string;
  readonly cost?: string;
  readonly input?: string;
  readonly kept?: string;
  readonly kind?: string;
  readonly model?: string;
  readonly output?: string;
  readonly user?: string;
}
const turn = ({
  agent = '',
  at: date,
  cached = '0',
  cost = '0.20',
  input = '0',
  kept = '0',
  kind = 'Included',
  model = 'gpt-5.5',
  output = '0',
  user = OWNER,
}: Turn): Line => ({
  'Cache Read': cached,
  'Cloud Agent ID': agent,
  Cost: cost,
  Date: date,
  'Input (w/ Cache Write)': kept,
  'Input (w/o Cache Write)': input,
  Kind: kind,
  Model: model,
  'Output Tokens': output,
  User: user,
});
const cell = (text: string): string => `"${text.replaceAll('"', '""')}"`;
/** The usage events of Cursor as its page exports them. */
const exported = (lines: readonly Line[], columns: readonly (typeof COLUMNS)[number][] = COLUMNS): string =>
  [columns.join(','), ...lines.map((line) => columns.map((column) => cell(line[column] ?? '')).join(','))]
    .map((line) => `${line}\n`)
    .join('');

const NAMES = [
  'worked',
  'edges',
  'first of two',
  'second of two',
  'soon followed',
  'soon after',
  'untouched',
  'without counts',
  'unplaced',
  'come later',
] as const;
type Name = (typeof NAMES)[number];
const idOf = (name: Name): string => `${String(NAMES.indexOf(name)).padStart(2, '0')}-${name.replaceAll(' ', '-')}`;
const NAME_OF: ReadonlyMap<JsonValue, Name> = new Map(NAMES.map((name) => [idOf(name), name]));
/** A Session that no conversation of Cursor claims has no identifier, and begins with its first line. */
const nameOf = (id: JsonValue): JsonValue => NAME_OF.get(id) ?? id;

const begun = (
  name: Name,
  beginning: string | null,
  answers: readonly CursorUse[],
  { asked = true } = {},
): string[] => [
  ...(beginning === null
    ? []
    : [
        conversation(idOf(name), {
          createdAt: Date.parse(beginning),
          modelConfig: { modelName: 'gpt-5.3' },
          name,
          totalLinesAdded: 4,
          usageData: { 'gpt-5.3': { amount: 1, costInCents: 7 } },
        }),
      ]),
  ...(asked ? [question(idOf(name), 'q0', `On ${name}`)] : []),
  ...answers.map((use, index) => answer(idOf(name), `a${index}`, use)),
];
const CONVERSATIONS = [
  ...begun('worked', at(8), [{ input: 1, output: 1 }]),
  ...begun('edges', at(10), [{ input: 2 }]),
  // Four minutes lie between the two, and a line in the middle is as far from one as from the other.
  ...begun('first of two', at(13), [{ input: 30 }]),
  ...begun('second of two', at(13, 4), [{ input: 3 }]),
  ...begun('soon followed', at(14), [{ input: 7 }]),
  ...begun('soon after', at(14, 2), [{ input: 8 }], { asked: false }),
  ...begun('untouched', at(16), [{ input: 5 }]),
  ...begun('without counts', at(17), []),
  ...begun('unplaced', null, [{ input: 6 }]),
];
/** It covers lines that belonged to nobody. */
const COME_LATER = begun('come later', at(19, 58), [{ input: 9 }]);
const stateOf = (...conversations: readonly (readonly string[])[]): Uint8Array =>
  databaseOf([STATE_TABLES, ...conversations.flat()].join('\n'));

/** Five minutes may lie between two lines of a Session that no conversation claims, and not a millisecond more. */
const ALONE = [
  turn({ at: at(20), input: '100' }),
  turn({ at: at(20, 5), input: '101' }),
  turn({ at: at(20, 10, 0, 1), input: '102' }),
];
const ALONE_LATER = turn({ at: at(20, 12), input: '103', output: '1234' });

const JULY = exported([
  turn({ at: at(8, 10), cached: '7', cost: '0.20', input: '300', kept: '5', model: 'gpt-5.3', output: '30' }),
  turn({ agent: AGENT, at: at(8, 5), cost: '0.30', input: '200', kind: 'On-Demand', output: '20' }),
  // Neither included nor paid for.
  turn({ at: at(8, 12), cost: '0.40', input: '40', kind: 'Errored, No Charge', model: UNPRICED_MODEL }),
  // Three minutes before a conversation and an hour after it are a part of it.
  turn({ at: at(9, 57), input: '11' }),
  turn({ at: at(9, 56, 59, 999), input: '12' }),
  turn({ at: at(11), input: '13' }),
  turn({ at: at(11, 0, 0, 1), input: '14' }),
  turn({ at: at(13, 2), input: '21' }),
  turn({ at: at(13, 3), input: '22' }),
  turn({ at: at(13, 0, 30), input: '23' }),
  // Three minutes after a conversation that is over, as the next one had begun.
  turn({ at: at(14, 3), input: '51' }),
  turn({ at: at(14, 4), input: '52' }),
  turn({ at: at(17, 1), input: '41', output: '4' }),
  ...ALONE,
  // As people write numbers.
  turn({ at: at(21), cached: '', cost: '$1.50', input: '1,234', output: ' 56 ' }),
  turn({ at: at(21, 1), cost: '', input: '1', model: '' }),
  turn({ at: at(21, 1, 30), cost: ' $0.0000001 ', input: '0012', model: ' gpt-5.5 ' }),
  turn({ at: at(21, 2), input: '2', model: '=1+1', user: COLLEAGUE }),
  turn({ at: at(21, 30), input: '3', model: '=2+2' }),
  // Of no use, which is no mistake.
  turn({ at: at(21, 3), cost: '9' }),
  // Two models with as many tokens, of which the later one stands first, and a sum that depends on the order.
  turn({ at: at(22, 32), cost: '0.3', input: '5', model: 'gpt-5.3' }),
  turn({ at: at(22, 31), cost: '0.2', input: '1', model: 'composer-2' }),
  turn({ at: at(22, 30), cached: '3', cost: '0.1', input: '2' }),
  // The same line twice, one that differs in what no comparison looks at, and one that differs in its price.
  turn({ at: at(22, 45), input: '4' }),
  turn({ at: at(22, 45), input: '4' }),
  turn({ at: at(22, 45), output: '4' }),
  turn({ at: at(22, 45), cost: '0.25', input: '4' }),
  turn({ at: at(22, 46), cost: '9', input: '1', kind: 'included' }),
  // An hour of another zone, and a day alone.
  turn({ at: '2026-07-15T01:20:00+02:00', input: '6' }),
  turn({ at: '2026-07-14', input: '7' }),
]);
/** Lines of which nothing is told but how many they are. */
const USELESS = [
  ...[
    { input: '-1' },
    { input: '+1' },
    { input: '1.5' },
    { input: '1e3' },
    { input: '1,23' },
    { input: '9007199254740991', output: '1' },
    { cost: 'free', input: '1' },
    { cost: '-0.2', input: '1' },
    { cost: '1,000.00', input: '1' },
  ].map((use) => turn({ at: at(22), ...use })),
  { ...turn({ agent: PLACE, at: 'yesterday', input: '1', model: FORMULA }) },
];
/** A later export has some of the same lines, and one more that goes on where the first one ended. */
const LATER = exported([
  ...ALONE,
  ALONE_LATER,
  turn({ at: at(8, 10), cached: '7', input: '300', kept: '5', model: 'gpt-5.3', output: '30' }),
]);
/** Somebody saved it while it was still coming in. Its last line ends within a number. */
const CUT = exported([...ALONE, ALONE_LATER]).slice(0, -'34","","0.20"\n'.length);
/** Its columns stand in another order, with one that nobody knows, and its lines end as on Windows. */
const REORDERED = [
  ...exported([turn({ at: at(23), input: '77' }), ...USELESS], [...COLUMNS].reverse())
    .trimEnd()
    .split('\n')
    .map((line, index) => (index === 0 ? `\uFEFF${line},Note` : `${line},"a ""note"", of ${NOTE}"`)),
  '',
  '   ',
  // Nothing puts a line together again that ends within a cell.
  `"0.20","1","0","0","1","0","","of two\nlines","Included","","","${OWNER}","${at(22)}"`,
  '',
].join('\r\n');
/** All the columns that an import looks at, and not all that are read. */
const SHORT = exported([turn({ at: at(23, 30), input: '1' })], ['Date', 'User', 'Kind', 'Model', 'Cost']);

const EXPORTS = '<installation>/.ai-usage/cursor-exports';
const POLICY = '<home>/.config/ai-usage/config.json';
const DOWNLOADS = 'downloads';
const file = (name: string, content: string): Fixture['files'] => ({ [`${DOWNLOADS}/${name}`]: { content } });
/** The same as a program asks the engine for it, which then tells of the source too. */
const askingFor = (name: string) => (number: number) =>
  asking(number, {
    command: 'import-cursor',
    input: { filePath: `<home>/${DOWNLOADS}/${name}`, kind: 'operator-file' },
  });
const importing = (name: string) => cli('cursor', 'import', `<home>/${DOWNLOADS}/${name}`);
/** The copy that the installation keeps of an export, by its content and its name. */
const copyOf = (name: string, content: string): string => `${EXPORTS}/${sha256(content).slice(0, 12)}-${name}`;

/** Lines of another day, which the settings of an installation divide in another way. */
const SETTINGS = {
  cursor: {
    clusterGapMs: MINUTE,
    maxSessionSpanMs: 30 * MINUTE,
    reconcileWindowMs: MINUTE,
    usageExportDir: './exports',
    usageExportPaths: ['./gone.csv'],
    user: OWNER,
  },
};

/** Every action after which the store holds what the exports tell, in the order they happen. */
const ACTIONS = [
  'import',
  'again',
  'later',
  'unchanged',
  'locked',
  'let go',
  'gone',
  'back',
  'disabled',
  'cut',
  'enabled',
  'refused',
  'settings',
  'short',
  'served',
] as const;
type Named = (typeof ACTIONS)[number];
/** Those that answer with the state of the source: a collection, or an import that a program asks for. */
const COLLECTIONS = [
  'later',
  'unchanged',
  'locked',
  'let go',
  'gone',
  'back',
  'disabled',
  'cut',
  'enabled',
  'settings',
  'short',
] as const;
const IMPORTS: ReadonlySet<string> = new Set(['later', 'locked', 'disabled', 'cut', 'enabled', 'short']);
const toldAt = (action: string) => (IMPORTS.has(action) ? ALL_SOURCES : undefined);
const byAction = <Value>(actions: readonly Named[], tell: (action: Named) => Value) =>
  Object.fromEntries(actions.map((action) => [action, tell(action)]));

const LONE = 'Cursor export 2026-07-14T';
const timeOf = (instant: JsonValue | undefined): JsonValue =>
  typeof instant === 'string' ? instant.slice('2026-07-14T'.length, -1) : (instant ?? null);
/** Sessions as the store holds them. One that no conversation claims is told by its first line. */
const sessionsIn = (observation: Observation, action: string): Row[] => {
  const rows = rowsOf(observation, action, 'usage_rows');
  const labels = new Map(
    rows.map((row) => {
      const name = String(valueAt(row.row_json ?? null, ['json', 'name']));
      const id = row.source_session_id ?? null;
      return [row.row_key ?? null, id === null ? `from ${name.slice(LONE.length, -1)}` : nameOf(id)] as const;
    }),
  );
  return storedSessions(observation, action, nameOf).map((session, index) => ({
    ...session,
    begins: timeOf(session.date),
    ends: timeOf(session.endDate),
    heldBy: labels.get(rows[index]?.superseded_by ?? null) ?? null,
    segments: listIn(session, ['modelSegments']).map(({ model = null, tokIn = null }) => [model, tokIn]),
    session: labels.get(rows[index]?.row_key ?? null) ?? null,
  }));
};
const activeIn = (observation: Observation, action: string): Row[] =>
  sessionsIn(observation, action).filter(({ status }) => status === 'active');
const namedIn = (observation: Observation, action: string, names: readonly string[], keys: readonly string[]): Row[] =>
  names.flatMap((name) =>
    activeIn(observation, action)
      .filter(({ session }) => session === name)
      .map((session) => pick(session, ['session', ...keys])),
  );

const MEASURES = [
  'calls',
  'costActual',
  'costKnown',
  'costQuota',
  'ends',
  'linesAdded',
  'model',
  'models',
  'partial',
  'segments',
  'tokCr',
  'tokCw',
  'tokIn',
  'tokOut',
  'turns',
] as const;
/** What the lines of an export say of a conversation goes before what Cursor's database says of it. */
const TOLD = {
  costActual: 0,
  costKnown: true,
  linesAdded: 4,
  model: 'gpt-5.5',
  models: ABSENT,
  partial: ABSENT,
  tokCr: 0,
  tokCw: 0,
  tokOut: 0,
  turns: 1,
};
const UNTOLD = {
  ...TOLD,
  calls: 1,
  costKnown: false,
  costQuota: 0.07,
  ends: null,
  model: 'gpt-5.3',
  partial: true,
  segments: [],
};

/** One line that somebody's subscription included. */
const PLAIN = { calls: 1, costQuota: 0.2, model: 'gpt-5.5', models: ABSENT, tokOut: 0 };

/** Of the lines after eight in the evening, which Sessions count them, and how many tokens they are in all. */
const eveningIn = (observation: Observation, action: string) => {
  const sessions = activeIn(observation, action).filter(
    ({ session }) => session === 'come later' || String(session).startsWith('from 20'),
  );
  return {
    in: sessions.map(({ session = null }) => session),
    tokens: sessions.reduce((sum, { tokIn }) => sum + Number(tokIn), 0),
  };
};
const APART = ['from 20:00:00.000', 'from 20:10:00.001'];

const reportedIn = (observation: Observation, step: string): Row[] =>
  listIn(stepsOf(observation, 'served')[step] ?? null, ['stdout'])
    .map((session) => ({ ...session, name: String(session.name).replace(LONE, 'from ') }))
    .filter(({ name }) => name === 'worked' || name === 'from 23:00:00.000Z')
    .map((session) => pick(session, ['name', 'tokIn', 'costQuota', 'project']));

const REPORTED = [
  { costQuota: 0.2, name: 'from 23:00:00.000Z', project: '(unknown) — fixture-machine', tokIn: 77 },
  { costQuota: 0.2, name: 'worked', project: '(unknown) — fixture-machine', tokIn: 540 },
];
const COPIES = {
  cut: copyOf('cut.csv', CUT),
  import: copyOf('July-14-1-.csv', JULY),
  later: copyOf('sp-ter-2-.CSV', LATER),
  locked: copyOf('reordered.csv', REORDERED),
  short: copyOf('short.csv', SHORT),
};
const CONTENTS = { cut: CUT, import: JULY, later: LATER, locked: REORDERED, short: SHORT };
const copied = (action: keyof typeof COPIES) => ({
  action,
  change: 'added',
  content: CONTENTS[action],
  kind: 'file',
  mode: '600',
  path: COPIES[action],
});

const DETECTED = { availability: 'detected', outcome: 'warning', reason: 'none' };
const DISABLED = { availability: 'not-detected', outcome: 'not-run', reason: 'policy-disabled', sessions: ABSENT };
/** With a user, only those lines are counted that have the user in them. */
const REFUSED_LINES = 'metricValidation: 13';
const REASON = 'The usage engine command could not be completed.';
const NOT_TAKEN = [1, `Error: ${REASON}`];

export const collectionCursorExports: Scenario = {
  cases: [
    ...sharedCases('collection.cursor-exports', {
      endings: ['asked', 'directory', 'empty', 'latin', 'long', 'missing', 'other'].map((step) => ({
        action: 'refused',
        ending: 'exited 1',
        process: `${step}: command`,
      })),
      files: [
        ...['<installation>/.ai-usage', EXPORTS].map((directory) => ({
          action: 'import',
          change: 'added',
          kind: 'directory',
          mode: '700',
          path: directory,
        })),
        ...(['import', 'later', 'locked'] as const).map(copied),
        {
          action: 'disabled',
          change: 'added',
          content: { sourcePolicies: { [SOURCE]: { enabled: false } } },
          kind: 'file',
          mode: '600',
          path: POLICY,
        },
        copied('cut'),
        { action: 'enabled', change: 'modified', content: {}, kind: 'file', mode: '600', path: POLICY },
        copied('short'),
      ],
    }),
    {
      expected: [
        {
          ...TOLD,
          calls: 3,
          costActual: 0.3,
          costKnown: false,
          costQuota: 0.2,
          ends: '08:12:00.000',
          model: 'gpt-5.3',
          models: ['gpt-5.5', 'gpt-5.3', UNPRICED_MODEL],
          segments: [
            ['gpt-5.5', 200],
            ['gpt-5.3', 300],
            [UNPRICED_MODEL, 40],
          ],
          session: 'worked',
          tokCr: 7,
          tokCw: 5,
          tokIn: 540,
          tokOut: 50,
        },
        {
          ...TOLD,
          calls: 2,
          costQuota: 0.4,
          ends: '11:00:00.000',
          segments: [['gpt-5.5', 24]],
          session: 'edges',
          tokIn: 24,
        },
        {
          ...TOLD,
          calls: 1,
          costQuota: 0.2,
          ends: '17:01:00.000',
          segments: [['gpt-5.5', 41]],
          session: 'without counts',
          tokIn: 41,
          tokOut: 4,
        },
        { ...UNTOLD, session: 'untouched', tokIn: 5 },
        { ...UNTOLD, costQuota: ABSENT, linesAdded: null, model: 'cursor', session: 'unplaced', tokIn: 6, turns: 0 },
      ],
      id: 'collection.cursor-exports/lines-of-a-conversation',
      project: (observation) =>
        namedIn(observation, 'import', ['worked', 'edges', 'without counts', 'untouched', 'unplaced'], MEASURES),
    },
    {
      expected: [
        { ambiguous: ABSENT, session: 'first of two', tokIn: 23, turns: 1 },
        { ambiguous: true, session: 'second of two', tokIn: 43, turns: 1 },
        { ambiguous: ABSENT, session: 'soon followed', tokIn: 7, turns: 1 },
        { ambiguous: true, session: 'soon after', tokIn: 103, turns: 2 },
      ],
      id: 'collection.cursor-exports/conversations-that-lie-close',
      project: (observation) =>
        namedIn(
          observation,
          'import',
          ['first of two', 'second of two', 'soon followed', 'soon after'],
          ['ambiguous', 'tokIn', 'turns'],
        ),
    },
    {
      expected: [
        { calls: 1, ends: '09:56:59.999', session: 'from 09:56:59.999', tokIn: 12, turns: 1 },
        { calls: 1, ends: '11:00:00.001', session: 'from 11:00:00.001', tokIn: 14, turns: 1 },
        { calls: 2, ends: '20:05:00.000', session: 'from 20:00:00.000', tokIn: 201, turns: 2 },
        { calls: 1, ends: '20:10:00.001', session: 'from 20:10:00.001', tokIn: 102, turns: 1 },
      ],
      id: 'collection.cursor-exports/lines-of-nobody',
      project: (observation) =>
        namedIn(
          observation,
          'import',
          ['from 09:56:59.999', 'from 11:00:00.001', ...APART],
          ['calls', 'ends', 'tokIn', 'turns'],
        ),
    },
    {
      expected: [
        {
          ...PLAIN,
          calls: 4,
          costQuota: 1.700_000_1,
          models: ['gpt-5.5', 'cursor', '=1+1'],
          session: 'from 21:00:00.000',
          tokIn: 1249,
          tokOut: 56,
        },
        { ...PLAIN, model: '=2+2', session: 'from 21:30:00.000', tokIn: 3 },
        {
          ...PLAIN,
          calls: 3,
          costQuota: 0.1 + 0.2 + 0.3,
          models: ['gpt-5.5', 'composer-2', 'gpt-5.3'],
          session: 'from 22:30:00.000',
          tokIn: 8,
        },
        { ...PLAIN, calls: 3, costQuota: 0.45, session: 'from 22:45:00.000', tokIn: 9 },
        { ...PLAIN, session: 'from 23:00:00.000', tokIn: 77 },
        { ...PLAIN, session: 'from 23:20:00.000', tokIn: 6 },
        { ...PLAIN, session: 'from 00:00:00.000', tokIn: 7 },
      ],
      id: 'collection.cursor-exports/cells-as-they-are-written',
      project: (observation) =>
        namedIn(
          observation,
          'let go',
          [
            'from 21:00:00.000',
            'from 21:30:00.000',
            'from 22:30:00.000',
            'from 22:45:00.000',
            'from 23:00:00.000',
            'from 23:20:00.000',
            'from 00:00:00.000',
          ],
          ['calls', 'costQuota', 'model', 'models', 'tokIn', 'tokOut'],
        ),
    },
    {
      expected: {
        again: `Already imported: ${COPIES.import}\n`,
        import: `Imported Cursor usage export: ${COPIES.import}\n`,
        later: { alreadyImported: false, artifactName: COPIES.later.slice(EXPORTS.length + 1), kind: 'cursor-import' },
        sessions: 'the same',
      },
      id: 'collection.cursor-exports/export-that-is-given-again',
      project: (observation) => ({
        ...byAction(['import', 'again'], (action) => textOf(recordOf(observation, action).result)),
        later: valueAt(recordOf(observation, 'later').result, ['stdout', 'completion', 'output']) ?? null,
        sessions: changedBetween(observation, ['import', 'again']).sessions ?? null,
      }),
    },
    {
      expected: {
        ...byAction(['import', 'again'], () => ({ in: APART, tokens: 303 })),
        ...byAction(['later', 'unchanged', 'locked'], () => ({ in: APART, tokens: 406 })),
      },
      id: 'collection.cursor-exports/exports-that-overlap',
      project: (observation) =>
        byAction(['import', 'again', 'later', 'unchanged', 'locked'], (action) => eveningIn(observation, action)),
    },
    {
      expected: {
        ...byAction(['let go', 'back'], () => ({ in: ['come later'], tokens: 406 })),
        gone: { in: APART, tokens: 406 },
      },
      id: 'collection.cursor-exports/conversation-that-comes-later',
      project: (observation) => byAction(['let go', 'gone', 'back'], (action) => eveningIn(observation, action)),
    },
    {
      expected: {
        back: [],
        gone: [
          ['come later', 'from 20:10:00.001'],
          ['edges', 'from 11:00:00.000'],
          ['first of two', 'from 13:00:30.000'],
          ['second of two', 'from 13:00:30.000'],
          ['soon after', 'from 14:03:00.000'],
          ['without counts', 'from 17:01:00.000'],
          ['worked', 'from 08:05:00.000'],
        ],
      },
      id: 'collection.cursor-exports/conversations-that-are-gone',
      project: (observation) =>
        byAction(['gone', 'back'], (action) =>
          sessionsIn(observation, action)
            .filter(({ session, status }) => status !== 'active' && !String(session).startsWith('from '))
            .map(({ heldBy = null, session = null }) => [session, heldBy])
            .sort(),
        ),
    },
    {
      expected: [{ calls: 5, costQuota: 0.8, session: 'come later', tokIn: 509, tokOut: 1246 }],
      id: 'collection.cursor-exports/export-that-is-cut',
      project: (observation) =>
        namedIn(observation, 'enabled', ['come later'], ['calls', 'costQuota', 'tokIn', 'tokOut']),
    },
    {
      expected: { cut: 406, enabled: 509, sessions: 'the same' },
      id: 'collection.cursor-exports/export-for-a-disabled-source',
      project: (observation) => ({
        ...byAction(['cut', 'enabled'], (action) => eveningIn(observation, action).tokens),
        sessions: changedBetween(observation, ['back', 'cut']).sessions ?? null,
      }),
    },
    {
      // One line stands in no export any more, and in a Session that another one had replaced. That one counts again.
      expected: { in: ['come later', 'from 20:10:00.001'], tokens: 508 },
      id: 'collection.cursor-exports/export-that-is-taken-away',
      project: (observation) => eveningIn(observation, 'served'),
    },
    {
      expected: { 'let go': 1, locked: 0, sessions: 'the same' },
      id: 'collection.cursor-exports/export-that-waits-for-the-database',
      project: (observation) => ({
        ...byAction(['locked', 'let go'], (action) => namedIn(observation, action, ['from 23:00:00.000'], []).length),
        sessions: changedBetween(observation, ['unchanged', 'locked']).sessions ?? null,
      }),
    },
    {
      expected: [
        { ends: '05:01:00.000', session: 'from 05:00:00.000', tokIn: 3 },
        { ends: '05:02:00.001', session: 'from 05:02:00.001', tokIn: 3 },
        { ends: '05:30:00.000', session: 'from 05:30:00.000', tokIn: 8 },
        // Only the owner's lines count then. A Session that also has one of somebody else stays beside the new one.
        { ends: '21:01:30.000', session: 'from 21:00:00.000', tokIn: 1247 },
        { ends: '21:02:00.000', session: 'from 21:00:00.000', tokIn: 1249 },
        { ends: null, session: 'edges', tokIn: 2 },
        { ends: '13:02:00.000', session: 'first of two', tokIn: 44 },
        { ends: '13:03:00.000', session: 'second of two', tokIn: 22 },
      ],
      id: 'collection.cursor-exports/settings-of-an-installation',
      project: (observation) =>
        namedIn(
          observation,
          'settings',
          [
            'from 05:00:00.000',
            'from 05:02:00.001',
            'from 05:30:00.000',
            'from 05:40:00.000',
            'from 05:50:00.000',
            'from 21:00:00.000',
            'edges',
            'first of two',
            'second of two',
          ],
          ['ends', 'tokIn'],
        ),
    },
    {
      expected: { back: 540, served: 540, short: 1 },
      id: 'collection.cursor-exports/export-without-its-columns',
      project: (observation) =>
        byAction(
          ['back', 'short', 'served'],
          (action) => namedIn(observation, action, ['worked'], ['tokIn'])[0]?.tokIn ?? null,
        ),
    },
    {
      expected: {
        asked: { code: 'command-failed', message: REASON },
        directory: NOT_TAKEN,
        empty: NOT_TAKEN,
        latin: NOT_TAKEN,
        long: NOT_TAKEN,
        missing: NOT_TAKEN,
        other: NOT_TAKEN,
      },
      id: 'collection.cursor-exports/files-that-are-no-export',
      project: (observation) =>
        Object.fromEntries(
          Object.entries(stepsOf(observation, 'refused')).map(([step, result]) => [
            step,
            valueAt(result, ['stdout', 'completion', 'error']) ?? [
              valueAt(result, ['exitCode']) ?? null,
              textOf(result, 'stderr').trim(),
            ],
          ]),
        ),
    },
    {
      expected: {
        ...byAction(['later', 'unchanged'], () => ({ ...DETECTED, outcome: 'success', sessions: 19 })),
        ...byAction(['let go', 'back', 'enabled'], () => ({ ...DETECTED, sessions: 19 })),
        cut: { ...DISABLED, availability: 'detected' },
        disabled: DISABLED,
        gone: { ...DETECTED, sessions: 15 },
        locked: { ...DETECTED, sessions: 0 },
        settings: { ...DETECTED, sessions: 22 },
        short: { ...DETECTED, sessions: 10 },
      },
      id: 'collection.cursor-exports/source-states',
      project: (observation) =>
        byAction(COLLECTIONS, (action) => sourceStateIn(observation, action, SOURCE, toldAt(action))),
    },
    {
      expected: {
        betrayed: (['import', 'later', 'locked', 'cut', 'short'] as const).map((action) => ({
          action,
          where: COPIES[action],
        })),
        said: {
          ...byAction(['later', 'unchanged', 'disabled', 'cut'], () => []),
          ...byAction(['let go', 'gone', 'back', 'enabled'], () => [REFUSED_LINES]),
          locked: ['openDatabase: no number', 'cursorCsv.deferred: no number', REFUSED_LINES],
          settings: ['cursorCsv.input: no number', 'cursorCsv.supersessionSkipped: no number', 'metricValidation: 10'],
          short: ['parseCursorCsv: no number'],
        },
      },
      id: 'collection.cursor-exports/what-was-left-out-is-said',
      project: (observation) => ({
        betrayed: observation.actions.flatMap(({ betrays = [], name }) =>
          betrays.map((where) => ({ action: name, where })),
        ),
        said: byAction(COLLECTIONS, (action) => warningsIn(observation, action, SOURCE, toldAt(action))),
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
      id: 'collection.cursor-exports/unchanged-exports-write-nothing',
      project: (observation) => changedBetween(observation, ['later', 'unchanged']),
    },
    {
      expected: { csv: ["'=2+2"], fresh: REPORTED, stored: REPORTED },
      id: 'collection.cursor-exports/engine-that-serves',
      project: (observation) => ({
        csv: textOf(stepsOf(observation, 'served').csv)
          .split('\n')
          .filter((line) => line.includes('=2+2'))
          .map((line) => line.split(',').find((text) => text.includes('=2+2')) ?? null),
        fresh: reportedIn(observation, 'fresh'),
        stored: reportedIn(observation, 'stored'),
      }),
    },
  ],
  collects: ['collection.source/cursor.sessions'],
  configuration: {},
  confidential: [OWNER, COLLEAGUE, 'otter-3391', PLACE, AGENT, NOTE],
  fixture: {
    files: {
      ...machineFiles,
      ...file('July 14 (1).csv', JULY),
      ...file('again', JULY),
      ...file('sp\u00e4ter (2).CSV', LATER),
      ...file('cut.csv', CUT),
      ...file('reordered.csv', REORDERED),
    },
    id: 'collection.cursor-exports',
    tools: {},
    version: 1,
  },
  id: 'collection.cursor-exports',
  perform: async ({ configure, play, remove, start, write }) => {
    let sequence = 0;
    const next = async (
      name: string,
      action: Parameters<typeof play>[1] | ((sequence: number) => Parameters<typeof play>[1]),
    ): Promise<void> => {
      sequence += 1;
      await play(name, typeof action === 'function' ? action(sequence) : action, pass(sequence));
    };
    const collect = (name: string) => next(name, (number) => collecting(number, 'cursor', { includeCursor: true }));
    const state = (content: Uint8Array) => write(databaseFile(STATE, content, written(sequence)));

    await state(stateOf(CONVERSATIONS));
    await next('import', importing('July 14 (1).csv'));
    await next('again', importing('again'));
    await next('later', askingFor('sp\u00e4ter (2).CSV'));
    await collect('unchanged');
    const alone = await start('database-writer.ts', {
      alone: true,
      file: `<home>/${STATE}`,
      modifiedAt: written(sequence),
      statements: '',
    });
    await next('locked', askingFor('reordered.csv'));
    await alone.close();
    await state(stateOf(CONVERSATIONS, COME_LATER));
    await collect('let go');
    await remove([STATE]);
    await collect('gone');
    await state(stateOf(CONVERSATIONS, COME_LATER));
    await collect('back');
    await next('disabled', (number) => allowing(number, SOURCE, false));
    await next('cut', askingFor('cut.csv'));
    await next('enabled', (number) => allowing(number, SOURCE, true));
    await write({
      ...file('exports.txt', 'nothing of it is an export'),
      ...file('empty.csv', ''),
      ...file('long.csv', `${'x'.repeat(5000)}${JULY}`),
      [`${DOWNLOADS}/latin.csv`]: {
        content: Buffer.from(JULY.replace('gpt-5.5', 'gpt-\u00e9'), 'latin1').toString('base64'),
        encoding: 'base64',
      },
      ...file('short.csv', SHORT),
      ...Object.fromEntries(
        Array.from({ length: 59 }, (_, index) => [
          `<installation>/exports/copy-${index}.csv`,
          { content: exported([turn({ at: at(5), input: '1' })]) },
        ]),
      ),
      '<installation>/exports/several.csv': {
        content: exported([
          turn({ at: at(5), input: '1' }),
          turn({ at: at(5, 1), input: '2' }),
          turn({ at: at(5, 2, 0, 1), input: '3' }),
          turn({ at: at(5, 2), input: '4', user: COLLEAGUE }),
          turn({ at: at(5, 2), input: '4', user: OWNER.toUpperCase() }),
        ]),
      },
      '<installation>/exports/LOUD.CSV': { content: exported([turn({ at: at(5, 30), input: '8' })]) },
      '<installation>/exports/within/deeper.csv': { content: exported([turn({ at: at(5, 40), input: '9' })]) },
      '<installation>/exports/text.txt': { content: exported([turn({ at: at(5, 50), input: '10' })]) },
    });
    const refused = {
      asked: askingFor('exports.txt')(sequence + 1),
      directory: importing('.'),
      empty: importing('empty.csv'),
      latin: importing('latin.csv'),
      long: importing('long.csv'),
      missing: importing('nowhere.csv'),
      other: importing('exports.txt'),
    };
    await next('refused', { kind: 'steps', steps: refused });
    await configure(SETTINGS);
    await collect('settings');
    await configure({});
    await next('short', askingFor('short.csv'));
    await remove([COPIES.short, COPIES.later, COPIES.cut]);
    await next('served', () => ({
      besideEngine: true,
      kind: 'steps',
      steps: {
        csv: cli('report', '--stored', '--csv'),
        fresh: cli('--json'),
        stored: cli('report', '--stored', '--json'),
      },
    }));
  },
};
