import { type JsonValue, sha256 } from '../digest';
import { type Observation, recordOf, valueAt } from '../replay/action';
import { contentOf } from '../replay/files';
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
import {
  CONFIDENTIAL,
  CONFIGURED_LATER,
  configuredAgain,
  configuredAt,
  DATABASES,
  GIVEN,
  idOf,
  nameOf,
  OWNER,
  REFUSED,
  UNREADABLE,
} from './cursor-usage-exports';
import { listIn, pick, type Row, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { cli, stepsOf, textOf } from './step-results';
import { machineFiles, UNPRICED_MODEL } from './synthetic';
import { STATE, workspaceOf } from './synthetic-cursor';
import { databaseFile } from './synthetic-database';

const SOURCE = 'cursor.sessions';
const ABSENT = '<absent>';
const MINUTE = 60_000;
/** The fifth collection is the first one of the next hour. */
const minutesOf = (number: number): number => number * 5 + (number < 5 ? 0 : 60);
const pass = (number: number): string => new Date(Date.UTC(2026, 6, 15, 10, minutesOf(number))).toISOString();
const written = (number: number): string => new Date(Date.UTC(2026, 6, 15, 9, number)).toISOString();

const EXPORTS = '<installation>/.ai-usage/cursor-exports';
const POLICY = '<home>/.config/ai-usage/config.json';
const DOWNLOADS = 'downloads';
const given = (name: keyof typeof GIVEN): Fixture['files'] => ({ [`${DOWNLOADS}/${name}`]: { content: GIVEN[name] } });
/** The same as a program asks the engine for it, which then tells of the source too. */
const askingFor = (name: string) => (number: number) =>
  asking(number, {
    command: 'import-cursor',
    input: { filePath: `<home>/${DOWNLOADS}/${name}`, kind: 'operator-file' },
  });
const importing = (name: string) => cli('cursor', 'import', `<home>/${DOWNLOADS}/${name}`);
/** The copy that the installation keeps of an export, by its content and its name. */
const copyOf = (name: string, content: string): string => `${EXPORTS}/${sha256(content).slice(0, 12)}-${name}`;
const COPIES = {
  altered: copyOf('again.csv', GIVEN.again),
  cut: copyOf('cut.csv', GIVEN.cut),
  import: copyOf('July-14-1-.csv', GIVEN['July 14 (1).csv']),
  later: copyOf('sp-ter-2-.CSV', GIVEN['sp\u00e4ter (2).CSV']),
  locked: copyOf('reordered.csv', GIVEN['reordered.csv']),
  refused: copyOf('together.csv', GIVEN['together.csv']),
  short: copyOf('short.csv', GIVEN['short.csv']),
};
/** What an import left that was killed. No program has this number. */
const LEFT_BEHIND = `${EXPORTS}/.cursor-4194301-01234567-89ab-4cde-8f01-23456789abcd.tmp`;
/** What another import is writing. This program runs as long as the machine. */
const BEING_WRITTEN = LEFT_BEHIND.replace('4194301', '1');

/** Lines of another day, which the settings of an installation divide in another way. */
const SETTINGS = {
  cursor: {
    clusterGapMs: MINUTE,
    maxSessionSpanMs: 30 * MINUTE,
    reconcileWindowMs: MINUTE,
    usageExportDir: './exports',
    // One of them is in the directory too, and is read twice.
    usageExportPaths: ['./gone.csv', './kept.csv', './exports/LOUD.CSV'],
    user: OWNER,
  },
};

/** Every action after which the store holds what the exports tell, in the order they happen. */
const ACTIONS = [
  'import',
  'again',
  'later',
  'unchanged',
  'next hour',
  'locked',
  'let go',
  'gone',
  'back',
  'disabled',
  'cut',
  'enabled',
  'refused',
  'asked',
  'settings',
  'replaced',
  'one more',
  'short',
  'served',
  'restored',
  'unreadable',
  'altered',
] as const;
type Named = (typeof ACTIONS)[number];
/** Those that answer with the state of the source: a collection, or an import that a program asks for. */
const COLLECTIONS = [
  'later',
  'unchanged',
  'next hour',
  'locked',
  'let go',
  'gone',
  'back',
  'disabled',
  'cut',
  'enabled',
  'settings',
  'replaced',
  'one more',
  'short',
  'restored',
  'unreadable',
] as const;
const IMPORTS: ReadonlySet<string> = new Set(['later', 'locked', 'disabled', 'cut', 'enabled', 'short']);
const toldAt = (action: string) => (IMPORTS.has(action) ? ALL_SOURCES : undefined);
const byAction = <Value>(actions: readonly Named[], tell: (action: Named) => Value) =>
  Object.fromEntries(actions.map((action) => [action, tell(action)]));

const LONE = 'Cursor export ';
const DAY = '2026-07-14T';
const timeOf = (instant: JsonValue | undefined): JsonValue =>
  typeof instant === 'string' && instant.startsWith(DAY) ? instant.slice(DAY.length, -1) : (instant ?? null);
/** Sessions as the store holds them. One that no conversation claims is told by its first line. */
const sessionsIn = (observation: Observation, action: string): Row[] => {
  const rows = rowsOf(observation, action, 'usage_rows');
  const labels = new Map(
    rows.map((row) => {
      const name = String(valueAt(row.row_json ?? null, ['json', 'name']));
      const id = row.source_session_id ?? null;
      return [row.row_key ?? null, id === null ? `from ${timeOf(name.slice(LONE.length))}` : nameOf(id)] as const;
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
  'project',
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
  project: '',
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
    ({ session }) => session === 'come later' || String(session).startsWith('from 20:'),
  );
  return {
    in: sessions.map(({ session = null }) => session),
    tokens: sessions.reduce((sum, { tokIn }) => sum + Number(tokIn), 0),
  };
};
const APART = ['from 20:00:00.000', 'from 20:10:00.001'];
const APART_LATER = [...APART, 'from 20:20:00.000'];

/** What was imported goes before the folder of the settings, which has 105 of these tokens in another place. */
const IMPORTED_FIRST = { session: 'come later', tokIn: 718, tokOut: 1246 };

const reportedIn = (observation: Observation, step: string, names = ['worked', 'from 23:00:00.000Z']): Row[] =>
  listIn(stepsOf(observation, 'served')[step] ?? null, ['stdout'])
    .map((session) => ({ ...session, name: String(session.name).replace(`${LONE}${DAY}`, 'from ') }))
    .filter(({ name }) => names.includes(name))
    .map((session) => pick(session, ['name', 'tokIn', 'costQuota', 'project']));

const REPORTED = [
  { costQuota: 0.2, name: 'from 23:00:00.000Z', project: '(unknown) — fixture-machine', tokIn: 77 },
  { costQuota: 0.2, name: 'worked', project: 'the garden — fixture-machine', tokIn: 540 },
];
const copied = (action: keyof typeof COPIES, content: string) => ({
  action,
  change: 'added',
  content: contentOf(content),
  kind: 'file',
  mode: '600',
  path: COPIES[action],
});

const DETECTED = { availability: 'detected', outcome: 'warning', reason: 'none' };
const DISABLED = { availability: 'not-detected', outcome: 'not-run', reason: 'policy-disabled', sessions: ABSENT };
const NO_INPUT = 'cursorCsv.input: no number';
const REFUSED_LINES = 'metricValidation: 22';
/** With a user, only those lines are counted that have the user in them, and one stands in a file that is read twice. */
const REFUSED_OF_OWNER = 'metricValidation: 21';
const REASON = 'The usage engine command could not be completed.';
/** What somebody reads when a running engine refuses it. */
const NOT_TAKEN = [1, '', 'Error: Usage engine command failed.'];

export const collectionCursorExports: Scenario = {
  cases: [
    ...sharedCases('collection.cursor-exports', {
      endings: [
        ...['blank', 'directory', 'empty', 'half', 'latin', 'long', 'missing', 'other', 'without cost'].map((step) => ({
          action: 'refused',
          ending: 'exited 1',
          process: `${step}: command`,
        })),
        { action: 'asked', ending: 'exited 1', process: 'command' },
      ],
      files: [
        ...['<installation>/.ai-usage', EXPORTS].map((directory) => ({
          action: 'import',
          change: 'added',
          kind: 'directory',
          mode: '700',
          path: directory,
        })),
        copied('import', GIVEN['July 14 (1).csv']),
        { action: 'later', change: 'removed', path: LEFT_BEHIND },
        copied('later', GIVEN['sp\u00e4ter (2).CSV']),
        copied('locked', GIVEN['reordered.csv']),
        {
          action: 'disabled',
          change: 'added',
          content: { sourcePolicies: { [SOURCE]: { enabled: false } } },
          kind: 'file',
          mode: '600',
          path: POLICY,
        },
        copied('cut', GIVEN.cut),
        { action: 'enabled', change: 'modified', content: {}, kind: 'file', mode: '600', path: POLICY },
        copied('refused', GIVEN['together.csv']),
        copied('short', GIVEN['short.csv']),
        copied('altered', GIVEN.again),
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
          project: 'the garden',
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
        // All of it was paid for, and nothing of what Cursor's database says was included.
        {
          ...TOLD,
          calls: 1,
          costActual: 0.2,
          costQuota: 0,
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
        { ambiguous: true, session: 'first of two', tokIn: 52, turns: 1 },
        { ambiguous: true, session: 'second of two', tokIn: 43, turns: 1 },
        { ambiguous: ABSENT, session: 'soon followed', tokIn: 7, turns: 1 },
        { ambiguous: true, session: 'soon after', tokIn: 103, turns: 2 },
        { ambiguous: true, session: 'one of a pair', tokIn: 42, turns: 1 },
        { ambiguous: ABSENT, session: 'other of a pair', tokIn: 43, turns: 1 },
      ],
      id: 'collection.cursor-exports/conversations-that-lie-close',
      project: (observation) =>
        namedIn(
          observation,
          'import',
          ['first of two', 'second of two', 'soon followed', 'soon after', 'one of a pair', 'other of a pair'],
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
      // Each model has as many tokens in what stands in the first columns, and one of them has more with the cache.
      expected: [
        {
          calls: 5,
          costActual: 0.1 + 0.1 + 0.1 + 0.3,
          costQuota: 0.1,
          model: 'gpt-5.5',
          models: ['gpt-5.3', 'gpt-5.5'],
          session: 'from 19:00:00.000',
          tokCr: 6,
          tokIn: 12,
        },
      ],
      id: 'collection.cursor-exports/requests-of-one-instant',
      project: (observation) =>
        namedIn(
          observation,
          'import',
          ['from 19:00:00.000'],
          ['calls', 'costActual', 'costQuota', 'model', 'models', 'tokCr', 'tokIn'],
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
          tokIn: 1_234_582,
          tokOut: 56,
        },
        { ...PLAIN, model: '=2+2', session: 'from 21:30:00.000', tokIn: 3 },
        {
          ...PLAIN,
          calls: 3,
          costQuota: 0.1 + 0.2 + 0.3,
          models: ['gpt-5.5', 'gpt-5.3', 'composer-2'],
          session: 'from 22:30:00.000',
          tokIn: 8,
        },
        {
          ...PLAIN,
          calls: 6,
          costQuota: 0.45,
          models: ['gpt-5.5', 'Composer "2", fast'],
          session: 'from 22:45:00.000',
          tokIn: 12,
        },
      ],
      id: 'collection.cursor-exports/cells-as-they-are-written',
      project: (observation) =>
        namedIn(
          observation,
          'import',
          ['from 21:00:00.000', 'from 21:30:00.000', 'from 22:30:00.000', 'from 22:45:00.000'],
          ['calls', 'costQuota', 'model', 'models', 'tokIn', 'tokOut'],
        ),
    },
    {
      expected: [
        // Its first letter lies across the border of two pieces that are read.
        { costQuota: 0.2, model: '\u00e9clair', session: 'from 03:00:00.000', tokIn: 6 },
        { costQuota: 0.2, model: 'xa,bc', session: 'from 05:15:00.000', tokIn: 5 },
        { costQuota: 0.2, model: 'gpt-5.3', session: 'from 05:17:00.000', tokIn: 6 },
        { costQuota: 0, model: 'gpt-5.5', session: 'from 05:19:00.000', tokIn: 7 },
      ],
      id: 'collection.cursor-exports/cells-as-no-page-writes-them',
      project: (observation) =>
        namedIn(
          observation,
          'settings',
          ['from 03:00:00.000', 'from 05:15:00.000', 'from 05:17:00.000', 'from 05:19:00.000'],
          ['costQuota', 'model', 'tokIn'],
        ),
    },
    {
      expected: [
        { costApprox: 0.000_035, ends: '00:00:00.000', session: 'from 00:00:00.000', tokIn: 7 },
        { costApprox: 0.000_03, ends: '23:20:00.000', session: 'from 23:20:00.000', tokIn: 6 },
        // One evening goes on after midnight.
        { costApprox: 0.000_085, ends: '2026-07-15T00:00:00.000Z', session: 'from 23:59:59.999', tokIn: 17 },
        {
          costApprox: 0.0025,
          ends: '2026-07-29T00:00:00.000Z',
          session: 'from 2026-07-29T00:00:00.000Z',
          tokIn: 1000,
        },
        {
          costApprox: 0.002,
          ends: '2026-07-30T00:00:00.000Z',
          session: 'from 2026-07-30T00:00:00.000Z',
          tokIn: 1000,
        },
      ],
      id: 'collection.cursor-exports/days-and-their-prices',
      project: (observation) =>
        namedIn(
          observation,
          'import',
          [
            'from 00:00:00.000',
            'from 23:20:00.000',
            'from 23:59:59.999',
            'from 2026-07-29T00:00:00.000Z',
            'from 2026-07-30T00:00:00.000Z',
          ],
          ['costApprox', 'ends', 'tokIn'],
        ),
    },
    {
      expected: {
        again: `Already imported: ${COPIES.import}\n`,
        // What a copy is called does not say that it still is what was imported.
        altered: `Imported Cursor usage export: ${COPIES.altered}\n`,
        import: `Imported Cursor usage export: ${COPIES.import}\n`,
        later: { alreadyImported: false, artifactName: COPIES.later.slice(EXPORTS.length + 1), kind: 'cursor-import' },
        sessions: 'the same',
      },
      id: 'collection.cursor-exports/export-that-is-given-again',
      project: (observation) => ({
        ...byAction(['import', 'again', 'altered'], (action) => textOf(recordOf(observation, action).result)),
        later: valueAt(recordOf(observation, 'later').result, ['stdout', 'completion', 'output']) ?? null,
        sessions: changedBetween(observation, ['import', 'again']).sessions ?? null,
      }),
    },
    {
      expected: {
        ...byAction(['import', 'again'], () => ({ in: APART, tokens: 303 })),
        ...byAction(['later', 'unchanged', 'next hour'], () => ({ in: APART_LATER, tokens: 510 })),
      },
      id: 'collection.cursor-exports/exports-that-overlap',
      project: (observation) =>
        byAction(['import', 'again', 'later', 'unchanged', 'next hour'], (action) => eveningIn(observation, action)),
    },
    {
      expected: {
        ...byAction(['let go', 'back'], () => ({ in: ['come later'], tokens: 615 })),
        gone: { in: APART_LATER, tokens: 615 },
      },
      id: 'collection.cursor-exports/conversation-that-comes-later',
      project: (observation) => byAction(['let go', 'gone', 'back'], (action) => eveningIn(observation, action)),
    },
    {
      expected: {
        // Its only line went to a nearer one. Without it, Cursor does not say what the conversation took.
        back: [['without counts', 'come nearer']],
        gone: [
          ['come later', 'from 20:00:00.000'],
          ['come nearer', 'from 17:01:00.000'],
          ['edges', 'from 09:56:59.999'],
          ['first of two', 'from 13:00:30.000'],
          ['one of a pair', 'from 15:02:00.000'],
          ['other of a pair', 'from 15:02:00.000'],
          ['second of two', 'from 13:00:30.000'],
          ['soon after', 'from 14:03:00.000'],
          ['without counts', 'come nearer'],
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
      expected: [{ calls: 7, costQuota: 1.2, session: 'come later', tokIn: 718, tokOut: 1246 }],
      id: 'collection.cursor-exports/export-that-is-cut',
      project: (observation) =>
        namedIn(observation, 'enabled', ['come later'], ['calls', 'costQuota', 'tokIn', 'tokOut']),
    },
    {
      expected: { cut: 615, enabled: 718, sessions: 'the same' },
      id: 'collection.cursor-exports/export-for-a-disabled-source',
      project: (observation) => ({
        ...byAction(['cut', 'enabled'], (action) => eveningIn(observation, action).tokens),
        sessions: changedBetween(observation, ['back', 'cut']).sessions ?? null,
      }),
    },
    {
      expected: {
        restored: { in: ['come later'], tokens: 615 },
        // One line stands in no export any more, and in a Session that another one had replaced. That one counts again, and
        // so another line counts twice.
        served: { in: ['from 20:10:00.001', 'from 20:20:00.000', 'come later'], tokens: 717 },
      },
      id: 'collection.cursor-exports/export-that-is-taken-away',
      project: (observation) => byAction(['served', 'restored'], (action) => eveningIn(observation, action)),
    },
    {
      expected: { 'let go': [{ session: 'from 23:00:00.000', tokIn: 77 }], locked: [], sessions: 'the same' },
      id: 'collection.cursor-exports/export-that-waits-for-the-database',
      project: (observation) => ({
        ...byAction(['locked', 'let go'], (action) => namedIn(observation, action, ['from 23:00:00.000'], ['tokIn'])),
        sessions: changedBetween(observation, ['next hour', 'locked']).sessions ?? null,
      }),
    },
    {
      expected: [
        { ends: '05:01:00.000', session: 'from 05:00:00.000', tokIn: 3 },
        { ends: '05:02:00.001', session: 'from 05:02:00.001', tokIn: 3 },
        { ends: '05:10:00.000', session: 'from 05:10:00.000', tokIn: 4 },
        { ends: '05:30:00.000', session: 'from 05:30:00.000', tokIn: 8 },
        // Only the owner's lines count then. A Session that also has one of somebody else stays beside the new one.
        { ends: '21:01:30.000', session: 'from 21:00:00.000', tokIn: 1_234_580 },
        { ends: '21:02:00.000', session: 'from 21:00:00.000', tokIn: 1_234_582 },
        { ends: null, session: 'edges', tokIn: 2 },
        { ends: '13:02:00.000', session: 'first of two', tokIn: 73 },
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
            'from 05:10:00.000',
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
      // The file goes before the folder and before what was imported, and has one request otherwise than each of them. Then
      // another one stands in its place, as long and as old, without one line and with another one.
      expected: {
        replaced: [
          { session: 'from 06:00:00.000', tokIn: 8, tokOut: 0 },
          { session: 'from 06:10:00.000', tokIn: 0, tokOut: 4 },
          { session: 'from 06:20:00.000', tokIn: 4, tokOut: 0 },
          { session: 'from 23:00:00.000', tokIn: 0, tokOut: 77 },
          IMPORTED_FIRST,
        ],
        restored: [{ session: 'from 23:00:00.000', tokIn: 77, tokOut: 0 }],
        settings: [
          { session: 'from 06:00:00.000', tokIn: 7, tokOut: 0 },
          { session: 'from 06:10:00.000', tokIn: 4, tokOut: 0 },
          { session: 'from 23:00:00.000', tokIn: 0, tokOut: 77 },
          IMPORTED_FIRST,
        ],
      },
      id: 'collection.cursor-exports/export-that-is-replaced',
      project: (observation) => ({
        ...byAction(['settings', 'replaced'], (action) =>
          namedIn(
            observation,
            action,
            ['from 06:00:00.000', 'from 06:10:00.000', 'from 06:20:00.000', 'from 23:00:00.000', 'come later'],
            ['tokIn', 'tokOut'],
          ),
        ),
        restored: namedIn(observation, 'restored', ['from 23:00:00.000'], ['tokIn', 'tokOut']),
      }),
    },
    {
      // What cannot be counted is stored and not reported, and an amount that is no number is none.
      expected: {
        reported: [{ costQuota: null, name: 'from 04:30:00.000Z', tokIn: 2 }],
        stored: [
          ['2026-07-14T04:00:01.000Z', { integer: String(2 ** 53) }],
          ['2026-07-14T04:30:01.000Z', 2],
        ],
      },
      id: 'collection.cursor-exports/sums-that-are-too-large',
      project: (observation) => ({
        reported: reportedIn(observation, 'stored', ['from 04:00:00.000Z', 'from 04:30:00.000Z']).map((session) =>
          pick(session, ['name', 'tokIn', 'costQuota']),
        ),
        stored: rowsOf(observation, 'one more', 'usage_rows')
          .map(({ active_date: last = null, token_total: tokens = null }) => [last, tokens])
          .filter(([last]) => String(last).startsWith(`${DAY}04`))
          .sort(),
      }),
    },
    {
      // The one without a column is read after all others. The last one has a letter that is none, and only the settings name it.
      expected: { back: 540, restored: 540, served: 540, short: 1, unreadable: 1 },
      id: 'collection.cursor-exports/export-without-its-columns',
      project: (observation) =>
        byAction(
          ['back', 'short', 'served', 'restored', 'unreadable'],
          (action) => namedIn(observation, action, ['worked'], ['tokIn'])[0]?.tokIn ?? null,
        ),
    },
    {
      expected: {
        asked: { code: 'command-failed', message: REASON },
        blank: NOT_TAKEN,
        directory: NOT_TAKEN,
        empty: NOT_TAKEN,
        half: NOT_TAKEN,
        latin: NOT_TAKEN,
        long: NOT_TAKEN,
        missing: NOT_TAKEN,
        other: NOT_TAKEN,
        // The names of the columns are in its first line, though none stands alone.
        together: [0, `Imported Cursor usage export: ${COPIES.refused}\n`, ''],
        'without cost': NOT_TAKEN,
      },
      id: 'collection.cursor-exports/files-that-are-no-export',
      project: (observation) => ({
        ...Object.fromEntries(
          Object.entries(stepsOf(observation, 'refused')).map(([step, result]) => [
            step,
            [valueAt(result, ['exitCode']) ?? null, textOf(result), textOf(result, 'stderr').trim()],
          ]),
        ),
        asked: valueAt(recordOf(observation, 'asked').result, ['stdout', 'completion', 'error']) ?? null,
      }),
    },
    {
      expected: {
        ...byAction(['later', 'unchanged', 'next hour'], () => ({ ...DETECTED, outcome: 'success', sessions: 26 })),
        ...byAction(['let go', 'back', 'enabled', 'restored'], () => ({ ...DETECTED, sessions: 27 })),
        ...byAction(['short', 'unreadable'], () => ({ ...DETECTED, sessions: 13 })),
        cut: { ...DISABLED, availability: 'detected' },
        disabled: DISABLED,
        gone: { ...DETECTED, sessions: 22 },
        locked: { ...DETECTED, sessions: 0 },
        'one more': { ...DETECTED, sessions: 41 },
        replaced: { ...DETECTED, sessions: 38 },
        settings: { ...DETECTED, sessions: 37 },
      },
      id: 'collection.cursor-exports/source-states',
      project: (observation) =>
        byAction(COLLECTIONS, (action) => sourceStateIn(observation, action, SOURCE, toldAt(action))),
    },
    {
      expected: {
        betrayed: (['import', 'later', 'locked', 'cut', 'short', 'altered'] as const).map((action) => ({
          action,
          where: COPIES[action],
        })),
        said: {
          ...byAction(['later', 'unchanged', 'next hour', 'disabled', 'cut'], () => []),
          ...byAction(['let go', 'gone', 'back', 'enabled'], () => [NO_INPUT, REFUSED_LINES]),
          locked: ['openDatabase: no number', NO_INPUT, 'cursorCsv.deferred: no number', REFUSED_LINES],
          ...byAction(['short', 'unreadable'], () => ['parseCursorCsv: no number']),
          'one more': [NO_INPUT, 'cursorCsv.supersessionSkipped: no number', REFUSED_OF_OWNER],
          restored: [REFUSED_LINES],
          ...byAction(['settings', 'replaced'], () => [NO_INPUT, REFUSED_OF_OWNER]),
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
  confidential: CONFIDENTIAL,
  fixture: {
    files: {
      ...machineFiles,
      ...workspaceOf('a0', { folder: 'file:///work/the%20garden' }, [idOf('worked')], written(0)),
      ...given('July 14 (1).csv'),
      '<work>/again': { content: GIVEN.again },
      ...given('sp\u00e4ter (2).CSV'),
      ...given('cut'),
      ...given('reordered.csv'),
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

    await state(DATABASES.atFirst);
    await next('import', importing('July 14 (1).csv'));
    // A name alone is one in the directory that the command was given in.
    await next('again', cli('cursor', 'import', 'again'));
    const half = { content: 'half of it', modifiedAt: written(0) };
    await write({ [BEING_WRITTEN]: half, [LEFT_BEHIND]: half });
    await next('later', askingFor('sp\u00e4ter (2).CSV'));
    await collect('unchanged');
    await collect('next hour');
    // The directory is not there yet.
    await configure({ cursor: { usageExportDir: './exports' } });
    const alone = await start('database-writer.ts', {
      alone: true,
      file: `<home>/${STATE}`,
      modifiedAt: written(sequence),
      statements: '',
    });
    await next('locked', askingFor('reordered.csv'));
    await alone.close();
    await state(DATABASES.later);
    await collect('let go');
    await remove([STATE]);
    await collect('gone');
    await state(DATABASES.later);
    await collect('back');
    await next('disabled', (number) => allowing(number, SOURCE, false));
    await next('cut', askingFor('cut'));
    await next('enabled', (number) => allowing(number, SOURCE, true));

    await write({ ...REFUSED, ...given('short.csv'), ...given('together.csv') });
    await next('refused', {
      besideEngine: true,
      kind: 'steps',
      steps: {
        blank: importing('blank.csv'),
        directory: importing('.'),
        empty: importing('empty.csv'),
        half: importing('half.csv'),
        latin: importing('latin.csv'),
        long: importing('long.csv'),
        missing: importing('nowhere.csv'),
        other: importing('exports.txt'),
        together: importing('together.csv'),
        'without cost': importing('without-cost.csv'),
      },
    });
    await remove([COPIES.refused]);
    await next('asked', askingFor('diary.txt'));

    await configure(SETTINGS);
    await write(configuredAt(written(0)));
    await collect('settings');
    await write(configuredAgain(written(0)));
    await collect('replaced');
    await write(CONFIGURED_LATER);
    await collect('one more');
    // A name of nobody asks for everybody.
    await configure({ cursor: { user: '' } });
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
    await write({ [COPIES.later]: { content: GIVEN['sp\u00e4ter (2).CSV'], modifiedAt: written(0) } });
    await collect('restored');
    await write(UNREADABLE);
    await configure({ cursor: { usageExportPaths: ['./latin.csv'] } });
    await collect('unreadable');
    await configure({});
    // Its name still says what was in it.
    await write({ [COPIES.import]: { content: GIVEN.again.split('\n', 1).join(''), modifiedAt: written(0) } });
    await next('altered', cli('cursor', 'import', 'again'));
  },
};
