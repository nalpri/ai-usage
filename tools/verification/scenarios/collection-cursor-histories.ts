import type { JsonValue } from '../digest';
import { type Observation, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { allowing, changedBetween, collecting, sourceStateIn, storedSessions, warningsIn } from './collections';
import {
  CONFIDENTIAL,
  CUT,
  DATABASES,
  idOf,
  LARGEST,
  lastWorkspaceRepaired,
  NAMES,
  type Name,
  nameOf,
  startOf,
  tokensOfUnknown,
  UNKNOWN,
  WRITTEN,
  workspacesAtFirst,
  workspacesDamaged,
  workspacesOpenedLater,
  workspacesRepaired,
} from './cursor-conversations';
import { listIn, pick, type Row, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { cli, stepsOf } from './step-results';
import { claudeTranscript, MACHINE, machineFiles, UNPRICED_MODEL } from './synthetic';
import { STATE, STATE_ELSEWHERE } from './synthetic-cursor';
import { databaseFile, databaseOf } from './synthetic-database';
import { HISTORY, RTK_TABLES, rtkCommand } from './synthetic-rtk';

const SOURCE = 'cursor.sessions';
const ABSENT = '<absent>';
const pass = (number: number): string => new Date(Date.UTC(2026, 6, 15, 10, number * 5)).toISOString();
const written = (number: number): string => new Date(Date.UTC(2026, 6, 15, 9, number * 5)).toISOString();

const MINUTE = 60_000;
/** Cursor does not say when a conversation ended, so its beginning is all that RTK can meet. */
const SAVINGS = databaseOf(
  [
    RTK_TABLES,
    ...[1, 15].map((minutes) =>
      rtkCommand({
        at: new Date(startOf('metered') + minutes * MINUTE).toISOString(),
        directory: '/work/the garden',
        saved: minutes,
      }),
    ),
  ].join('\n'),
);

/** Every action that collects, in the order they happen. */
const COLLECTIONS = [
  'absent',
  'first',
  'unchanged',
  'opened elsewhere',
  'open',
  'half repaired',
  'repaired',
  'still open',
  'locked',
  'let go',
  'damaged',
  'foreign',
  'gone',
  'elsewhere',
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

const sessionsIn = (observation: Observation, action: string, names: readonly Name[]): Row[] => {
  const sessions = storedSessions(observation, action, nameOf);
  return names.flatMap((name) => sessions.filter(({ session }) => session === name));
};
const shown = (observation: Observation, names: readonly Name[], keys: readonly string[]): Row[] =>
  sessionsIn(observation, 'first', names).map((session) => pick(session, ['session', ...keys]));
const over = (observation: Observation, name: Name, key: string) =>
  byCollection((action) => sessionsIn(observation, action, [name])[0]?.[key] ?? null);

const REPORTED = [
  {
    harness: 'Cursor',
    name: 'Rename the parser',
    project: 'the garden — fixture-machine',
    session: 'metered',
    tokIn: 1500,
  },
  {
    harness: 'Cursor',
    name: 'beside the engine',
    project: '(unknown) — fixture-machine',
    session: 'beside the engine',
    tokIn: 150,
  },
];
const reportedIn = (observation: Observation, step: string): Row[] => {
  const sessions = listIn(stepsOf(observation, 'served')[step] ?? null, ['stdout']);
  const names: readonly Name[] = ['metered', 'beside the engine'];
  return names.flatMap((name) =>
    sessions
      .filter(({ source = null }) => valueAt(source, ['sourceSessionId']) === idOf(name))
      .map((session) => ({ ...pick(session, ['harness', 'name', 'project', 'tokIn']), session: name })),
  );
};

const MEASURES = [
  'calls',
  'costActual',
  'costQuota',
  'linesAdded',
  'linesDeleted',
  'partial',
  'tokCr',
  'tokCw',
  'tokIn',
  'tokOut',
  'turns',
  'usageUnavailable',
] as const;

/** A conversation with one answer that took nothing, of which nothing else is known. */
const ANSWERED = {
  calls: 1,
  costActual: 0,
  costQuota: ABSENT,
  linesAdded: 0,
  linesDeleted: 0,
  partial: true,
  tokCr: 0,
  tokCw: 0,
  tokIn: 0,
  tokOut: 0,
  turns: 0,
  usageUnavailable: ABSENT,
};
const WITHOUT_COUNTS = { ...ANSWERED, calls: 0, costActual: null, partial: ABSENT, usageUnavailable: true };
const NAMED = { models: ABSENT, projectPath: ABSENT, provider: 'Cursor sub', titleSource: 'ai' };
const dated = (name: Name): string => new Date(startOf(name)).toISOString();

const DETECTED = { availability: 'detected', outcome: 'warning', reason: 'none' };
const NOT_FOUND = { availability: 'not-detected', outcome: 'not-run', reason: 'input-missing', sessions: ABSENT };
const REFUSED = ['metricValidation: 12'];
const DATABASE_OF_CURSOR = `<home>/${STATE}`;
/** Cursor's own databases have every word by right, and so have their logs. */
const KEPT_BY_CURSOR: readonly string[] = [DATABASE_OF_CURSOR, `<home>/${STATE_ELSEWHERE}`].flatMap((file) => [
  file,
  `${file}-wal`,
]);

/** One Session of Claude Code, which nobody asked to leave out. */
const OF_ANOTHER_TOOL = {
  at: '2026-07-14T09:00:00.000Z',
  id: '30000000-0000-4000-8000-000000000001',
  inputTokens: 1000,
  outputTokens: 200,
};

export const collectionCursorHistories: Scenario = {
  cases: [
    ...sharedCases('collection.cursor-histories', {
      files: [
        // A reader notes in the index how far it reads.
        ...['open', 'still open'].map((action) => ({
          action,
          change: 'modified',
          content: { length: 32_768 },
          kind: 'file',
          mode: '600',
          path: `${DATABASE_OF_CURSOR}-shm`,
        })),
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
      expected: [
        {
          ...ANSWERED,
          calls: 2,
          costQuota: (30.1 + 12.2 + 0.3) / 100,
          linesAdded: 40,
          linesDeleted: 12,
          session: 'metered',
          tokCr: 400,
          tokCw: 50,
          tokIn: 1500,
          tokOut: 150,
          turns: 2,
        },
        { ...ANSWERED, costQuota: 0.03, session: 'alike', tokCr: 400, tokCw: 50, tokIn: 10 },
        { ...ANSWERED, session: 'chosen', tokIn: 20, turns: 3 },
        { ...ANSWERED, session: 'unpriced', tokIn: 40 },
        { ...ANSWERED, session: 'unbilled', tokIn: 80 },
        { ...ANSWERED, calls: 3, session: 'as written', tokIn: 203, tokOut: 1020, turns: 2 },
      ],
      id: 'collection.cursor-histories/counts-of-a-conversation',
      project: (observation) =>
        shown(observation, ['metered', 'alike', 'chosen', 'unpriced', 'unbilled', 'as written'], MEASURES),
    },
    {
      expected: [
        { ...WITHOUT_COUNTS, costQuota: 0.57, linesAdded: 3, session: 'without counts', turns: 2 },
        { ...WITHOUT_COUNTS, costQuota: 0, session: 'nothing', turns: 1 },
        { ...WITHOUT_COUNTS, session: 'asked at length', turns: 5 },
      ],
      id: 'collection.cursor-histories/conversation-without-counts',
      project: (observation) =>
        shown(observation, ['without counts', 'silent', 'nothing', 'asked at length'], MEASURES),
    },
    {
      expected: [
        { ...ANSWERED, session: 'miscounted', tokIn: 5, tokOut: 7 },
        { ...ANSWERED, calls: 2, session: 'largest', tokIn: LARGEST + 2 },
      ],
      id: 'collection.cursor-histories/counts-that-are-none',
      project: (observation) => shown(observation, ['miscounted', 'largest'], MEASURES),
    },
    {
      expected: UNKNOWN.map((name) => ({
        ...ANSWERED,
        date: null,
        linesAdded: null,
        linesDeleted: null,
        model: 'cursor',
        name: `cursor ${idOf(name).slice(0, 8)}`,
        session: name,
        titleSource: 'id',
        tokIn: tokensOfUnknown(name),
      })),
      id: 'collection.cursor-histories/answers-without-a-record',
      project: (observation) => shown(observation, UNKNOWN, ['date', 'model', 'name', 'titleSource', ...MEASURES]),
    },
    {
      expected: [
        {
          ...NAMED,
          models: ['gpt-5.3', 'claude-4.5-sonnet', 'gpt-5.5'],
          date: dated('metered'),
          model: 'gpt-5.3',
          name: 'Rename the parser',
          project: 'the garden',
          session: 'metered',
        },
        {
          ...NAMED,
          models: ['gpt-5.5', 'gpt-5.3'],
          date: dated('alike'),
          model: 'gpt-5.5',
          name: 'Asked as often',
          project: '',
          session: 'alike',
        },
        {
          ...NAMED,
          titleSource: 'first-prompt',
          date: dated('chosen'),
          model: 'gpt-5.3',
          name: 'Why is the sky blue',
          project: 'the garden',
          session: 'chosen',
        },
        {
          ...NAMED,
          titleSource: 'id',
          date: null,
          model: 'cursor',
          name: 'cursor 03-untit',
          project: '',
          session: 'untitled',
        },
        {
          ...NAMED,
          date: dated('unpriced'),
          model: UNPRICED_MODEL,
          name: 'Of a model without a price',
          project: '',
          session: 'unpriced',
        },
        {
          ...NAMED,
          date: dated('without counts'),
          model: 'gpt-5.5',
          models: ['gpt-5.5', 'gpt-5.3'],
          name: 'Without counts',
          project: 'other',
          session: 'without counts',
        },
        {
          ...NAMED,
          date: dated('miscounted'),
          model: 'cursor',
          name: 'Counts that are none',
          project: '',
          session: 'miscounted',
        },
        {
          ...NAMED,
          date: dated('unbilled'),
          model: 'gpt-5.3',
          name: 'Bill with a line of another shape',
          project: '',
          session: 'unbilled',
        },
        {
          ...NAMED,
          date: dated('largest'),
          model: 'cursor',
          name: 'As much as can be',
          project: 'wide',
          session: 'largest',
        },
        {
          ...NAMED,
          date: null,
          model: 'gpt-5.5',
          name: 'Answers that took nothing',
          project: '',
          session: 'nothing',
        },
        { ...NAMED, date: dated('growing'), model: 'cursor', name: 'It goes on', project: '', session: 'growing' },
        { ...NAMED, date: dated('forgotten'), model: 'gpt-5.3', name: 'forgotten', project: '', session: 'forgotten' },
        { ...NAMED, date: dated('given up'), model: 'gpt-5.3', name: 'given up', project: '', session: 'given up' },
        {
          ...NAMED,
          date: dated('as written'),
          model: 'claude-4.5-sonnet-thinking',
          name: '  Près \n de  l’eau ',
          project: 'café',
          session: 'as written',
        },
        {
          ...NAMED,
          titleSource: 'first-prompt',
          date: null,
          model: 'gpt-5.3',
          name: `Why is ${'the sky blue and '.repeat(20)}not green`,
          project: '',
          session: 'asked at length',
        },
        {
          ...NAMED,
          titleSource: 'first-prompt',
          date: '2027-01-01T00:00:00.000Z',
          model: 'composer-2.5-fast',
          name: '👍a',
          project: '50% off%20',
          session: 'two letters',
        },
        {
          ...NAMED,
          date: '1970-01-21T15:33:25.200Z',
          model: 'gpt-5.5',
          name: 'In seconds',
          project: '',
          session: 'in seconds',
        },
        {
          ...NAMED,
          titleSource: 'id',
          date: dated('asked in bytes'),
          model: 'cursor',
          name: 'cursor 30-asked',
          project: '',
          session: 'asked in bytes',
        },
        {
          ...NAMED,
          date: dated('other letters'),
          model: 'cursor',
          name: 'Caf�',
          project: '',
          session: 'other letters',
        },
        ...(['before the cut', 'at the cut'] as const).map((name, index) => ({
          ...NAMED,
          date: new Date(CUT - 1 + index).toISOString(),
          model: 'gpt-5.6-sol',
          name,
          project: '',
          session: name,
        })),
      ],
      id: 'collection.cursor-histories/names-models-and-places',
      project: (observation) =>
        shown(
          observation,
          NAMES.filter((name) => !UNKNOWN.some((other) => other === name)),
          ['name', 'titleSource', 'model', 'models', 'provider', 'project', 'projectPath', 'date'],
        ),
    },
    {
      // Cursor writes some names in its own way, and has models that nobody else has. No price that the reference knows
      // changes before the clock of this play, so the conversations around such a change begin after it.
      expected: [
        { costApprox: (10 * 5 + 400 * 0.5 + 50 * 5) / 1_000_000, costKnown: true, session: 'alike' },
        { costApprox: (203 * 3 + 1020 * 15) / 1_000_000, costKnown: true, session: 'as written' },
        { costApprox: 0.003, costKnown: true, session: 'two letters' },
        { costApprox: 0, costKnown: false, session: 'unpriced' },
        { costApprox: 0.005, costKnown: true, session: 'before the cut' },
        { costApprox: 0.004, costKnown: true, session: 'at the cut' },
      ],
      id: 'collection.cursor-histories/prices-of-a-conversation',
      project: (observation) =>
        shown(
          observation,
          ['alike', 'as written', 'two letters', 'unpriced', 'before the cut', 'at the cut'],
          ['costApprox', 'costKnown'],
        ),
    },
    {
      expected: {
        calls: changing({ first: 1, open: 2 }),
        name: changing({ first: 'It goes on', open: 'It went on' }),
      },
      id: 'collection.cursor-histories/conversation-that-goes-on',
      project: (observation) => ({
        calls: over(observation, 'growing', 'calls'),
        name: over(observation, 'growing', 'name'),
      }),
    },
    {
      expected: changing({ open: 120, 'still open': 121 }),
      id: 'collection.cursor-histories/log-of-a-running-cursor',
      project: (observation) => over(observation, 'in the log', 'tokIn'),
    },
    {
      expected: {
        alike: changing({ first: '', 'half repaired': 'wordy' }),
        growing: changing({ first: '', repaired: 'later' }),
        logged: changing({ open: '', repaired: 'later' }),
        unbilled: changing({ first: '', 'half repaired': '50%' }),
        unpriced: changing({ first: '', 'half repaired': 'broken' }),
      },
      id: 'collection.cursor-histories/folder-opened-later',
      project: (observation) => ({
        alike: over(observation, 'alike', 'project'),
        growing: over(observation, 'growing', 'project'),
        logged: over(observation, 'in the log', 'project'),
        unbilled: over(observation, 'unbilled', 'project'),
        unpriced: over(observation, 'unpriced', 'project'),
      }),
    },
    {
      expected: {
        forgotten: changing({ first: 'active' }),
        'given up': changing({ first: 115 }),
        locked: changing({ 'let go': 'active' }),
        metered: changing({ first: 1500 }),
        unavailable: changing({ first: ABSENT }),
        'without counts': changing({ first: [0, true], 'let go': [5, ABSENT] }),
      },
      id: 'collection.cursor-histories/conversations-that-stay',
      project: (observation) => ({
        forgotten: over(observation, 'forgotten', 'status'),
        'given up': over(observation, 'given up', 'tokIn'),
        locked: over(observation, 'behind the lock', 'status'),
        metered: over(observation, 'metered', 'tokIn'),
        unavailable: byCollection(
          (action) =>
            sessionsIn(observation, action, ['given up']).map((session) => session.usageUnavailable ?? ABSENT)[0] ??
            null,
        ),
        'without counts': byCollection(
          (action) =>
            sessionsIn(observation, action, ['without counts']).map(({ tokIn = null, usageUnavailable = ABSENT }) => [
              tokIn,
              usageUnavailable,
            ])[0] ?? null,
        ),
      }),
    },
    {
      expected: changing({ elsewhere: 'active' }),
      id: 'collection.cursor-histories/database-at-another-place',
      project: (observation) => over(observation, 'at another place', 'status'),
    },
    {
      expected: { model: changing({ resumed: '' }), status: changing({ resumed: 'active' }) },
      id: 'collection.cursor-histories/new-while-disabled',
      project: (observation) => ({
        model: over(observation, 'chosen without a name', 'model'),
        status: over(observation, 'while disabled', 'status'),
      }),
    },
    {
      expected: {
        ...changing({ first: { ...DETECTED, sessions: 32 }, open: { ...DETECTED, sessions: 33 } }),
        absent: NOT_FOUND,
        damaged: { ...DETECTED, sessions: 0 },
        disabled: { availability: 'detected', outcome: 'not-run', reason: 'policy-disabled', sessions: ABSENT },
        elsewhere: { ...DETECTED, outcome: 'success', sessions: 1 },
        foreign: { ...DETECTED, sessions: 0 },
        gone: NOT_FOUND,
        locked: { ...DETECTED, sessions: 0 },
        resumed: { ...DETECTED, sessions: 2 },
      },
      id: 'collection.cursor-histories/source-states',
      project: (observation) => byCollection((action) => sourceStateIn(observation, action, SOURCE)),
    },
    {
      expected: {
        ...changing({ first: REFUSED }),
        absent: [],
        damaged: ['sqlite.all: no number'],
        disabled: [],
        elsewhere: [],
        foreign: ['sqlite.all: no number'],
        gone: [],
        'half repaired': ['openDatabase: no number', ...REFUSED],
        locked: ['openDatabase: no number'],
        open: [
          'openDatabase: no number',
          'readText: no number',
          'openDatabase: no number',
          'sqlite.all: no number',
          ...REFUSED,
        ],
        resumed: ['metricValidation: 1'],
      },
      id: 'collection.cursor-histories/what-was-left-out-is-said',
      project: (observation) => byCollection((action) => warningsIn(observation, action, SOURCE)),
    },
    {
      expected: [],
      id: 'collection.cursor-histories/nobody-is-told-what-was-said',
      project: (observation) =>
        observation.actions.flatMap(({ betrays = [], name }) =>
          betrays.filter((where) => !KEPT_BY_CURSOR.includes(where)).map((where) => ({ action: name, where })),
        ),
    },
    {
      expected: [
        {
          payload: { json: { rtkCommandCount: 1, rtkInputTokens: 0, rtkOutputTokens: 0, rtkSavedTokens: 1 } },
          row: `v1:${MACHINE.id}:cursor:${idOf('metered')}`,
        },
      ],
      id: 'collection.cursor-histories/savings-in-a-conversation-without-an-end',
      project: (observation) =>
        rowsOf(observation, 'first', 'usage_row_enrichments').map(({ payload_json = null, row_key = null }) => ({
          payload: payload_json,
          row: row_key,
        })),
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
      id: 'collection.cursor-histories/unchanged-histories-write-nothing',
      project: (observation) => changedBetween(observation, ['first', 'unchanged']),
    },
    {
      expected: {
        collected: { availability: ABSENT, outcome: ABSENT, reason: ABSENT, sessions: ABSENT },
        reported: ['Claude Code'],
        stored: 0,
      },
      id: 'collection.cursor-histories/asked-for-without-cursor',
      project: (observation) => ({
        collected: sourceStateIn(observation, 'left out', SOURCE),
        reported: listIn(stepsOf(observation, 'served').without ?? null, ['stdout']).map(
          ({ harness = null }) => harness,
        ),
        stored: sessionsIn(observation, 'left out', ['beside the engine']).length,
      }),
    },
    {
      expected: { fresh: REPORTED, stored: REPORTED },
      id: 'collection.cursor-histories/engine-that-serves',
      project: (observation) => ({
        fresh: reportedIn(observation, 'fresh'),
        stored: reportedIn(observation, 'stored'),
      }),
    },
  ],
  collects: ['collection.source/cursor.sessions'],
  confidential: CONFIDENTIAL,
  // It names no place for exports of Cursor, of which a collection would say that there are none.
  configuration: { cursor: { clusterGapMs: MINUTE } },
  fixture: { files: machineFiles, id: 'collection.cursor-histories', tools: {}, version: 1 },
  id: 'collection.cursor-histories',
  perform: async ({ play, remove, start, write }) => {
    let sequence = 0;
    const next = async (name: string, action: (sequence: number) => Parameters<typeof play>[1]): Promise<void> => {
      sequence += 1;
      await play(name, action(sequence), pass(sequence));
    };
    const collect = (name: string) => next(name, (number) => collecting(number, 'cursor', { includeCursor: true }));
    const allow = (name: string, enabled: boolean) => next(name, (number) => allowing(number, SOURCE, enabled));
    const state = (content: Uint8Array, file = STATE) => write(databaseFile(file, content, written(sequence)));
    const cursor = (statements: string, more = {}) =>
      start('database-writer.ts', { file: DATABASE_OF_CURSOR, modifiedAt: written(sequence), statements, ...more });

    await collect('absent');
    await write({ ...workspacesAtFirst(written(sequence)), ...databaseFile(HISTORY, SAVINGS, written(sequence)) });
    await state(DATABASES.atFirst);
    await collect('first');
    await collect('unchanged');
    // Nothing but the folders is new, and Cursor's own database says nothing of them.
    await write(workspacesOpenedLater(written(sequence)));
    await collect('opened elsewhere');

    await write(workspacesDamaged(written(sequence)));
    const open = await cursor(WRITTEN.whileOpen);
    await collect('open');
    await write(workspacesRepaired(written(sequence)));
    await collect('half repaired');
    await write(lastWorkspaceRepaired(written(sequence)));
    await collect('repaired');
    // Only the log is new, and by now nothing is left to be read again.
    const again = await cursor(WRITTEN.whileStillOpen);
    await collect('still open');
    await again.close();
    await open.close();

    const alone = await cursor(WRITTEN.behindTheLock, { alone: true });
    await collect('locked');
    await alone.close();
    await state(DATABASES.letGo);
    await collect('let go');

    await state(DATABASES.damaged);
    await collect('damaged');
    await state(DATABASES.foreign);
    await collect('foreign');
    await remove([STATE]);
    await collect('gone');
    await state(DATABASES.elsewhere, STATE_ELSEWHERE);
    await collect('elsewhere');

    await allow('disable', false);
    await state(DATABASES.resumed);
    await collect('disabled');
    await allow('enable', true);
    await collect('resumed');
    await state(DATABASES.besideTheEngine);
    await write(claudeTranscript(OF_ANOTHER_TOOL));
    await next('left out', (number) => collecting(number, null));
    const stored = ['report', '--stored', '--json'];
    const steps = { fresh: cli('--json'), stored: cli(...stored), without: cli(...stored, '--no-cursor') };
    await next('served', () => ({ besideEngine: true, kind: 'steps', steps }));
  },
};
