import type { JsonValue } from '../digest';
import { type Observation, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import type { Fixture } from '../sandbox/fixture';
import { allowing, changedBetween, collecting, sourceStateIn, storedSessions, warningsIn } from './collections';
import { listIn, pick, type Row, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { cli, stepsOf } from './step-results';
import { MACHINE, machineFiles, UNPRICED_MODEL } from './synthetic';
import {
  answer,
  asBytes,
  type CursorUse,
  conversation,
  conversationsOf,
  message,
  question,
  STATE,
  STATE_ELSEWHERE,
  STATE_TABLES,
  setting,
  WORKSPACES,
  workspaceOf,
  workspaceWithoutConversations,
} from './synthetic-cursor';
import { databaseFile, databaseOf } from './synthetic-database';
import { HISTORY, RTK_TABLES, rtkCommand } from './synthetic-rtk';

const SOURCE = 'cursor.sessions';
const ABSENT = '<absent>';
const pass = (number: number): string => new Date(Date.UTC(2026, 6, 15, 10, number * 5)).toISOString();
const written = (number: number): string => new Date(Date.UTC(2026, 6, 15, 9, number * 5)).toISOString();

const NAMES = [
  'metered',
  'alike',
  'chosen',
  'untitled',
  'unpriced',
  'without counts',
  'silent',
  'unrecorded',
  'misdated',
  'miscounted',
  'unbilled',
  'largest',
  'nothing',
  'cut',
  'growing',
  'forgotten',
  'in the log',
  'behind the lock',
  'at another place',
  'while disabled',
  'beside the engine',
  'in bytes',
] as const;
type Name = (typeof NAMES)[number];
/** A conversation without a name is told by the first eight characters. */
const idOf = (name: Name): string => `${String(NAMES.indexOf(name)).padStart(2, '0')}-${name.replaceAll(' ', '-')}`;
const NAME_OF: ReadonlyMap<JsonValue, Name> = new Map(NAMES.map((name) => [idOf(name), name]));
const nameOf = (id: JsonValue): JsonValue => NAME_OF.get(id) ?? id;

const startOf = (name: Name): number => Date.UTC(2026, 6, 14, NAMES.indexOf(name));
/** A report adds up all Sessions, and there is none when that is more than JavaScript counts exactly. */
const LEFT_FOR_OTHERS = 1_000_000;
const LARGEST = Number.MAX_SAFE_INTEGER - LEFT_FOR_OTHERS;

/** Words of a question that names no conversation, of one after it that does, and of an answer. */
const ASKED = 'alder-6613';
const ASKED_LATER = 'birch-2209';
const ANSWERED_WITH = 'cedar-1187';
/** Cursor keeps who is signed in beside its conversations. Both are made up. */
const SIGNED_IN = 'nobody@example.invalid';
const MADE_UP_TOKEN = 'not-a-token-4471';

type Json = Readonly<Record<string, JsonValue>>;
interface Told {
  readonly about?: Json | string;
  readonly answers?: readonly CursorUse[];
  readonly questions?: readonly string[];
}
/** A conversation with a record of its own, unless there is none, what was asked in it and what the answers took. */
const told = (name: Name, { about, answers = [], questions = [] }: Told): string => {
  const id = idOf(name);
  return [
    ...(about === undefined
      ? []
      : [conversation(id, typeof about === 'string' ? about : { createdAt: startOf(name), ...about })]),
    ...questions.map((text, index) => question(id, `q${index}`, text)),
    ...answers.map((use, index) => answer(id, `a${index}`, use)),
  ].join('\n');
};
/** Of each of them all but what a case needs is alike. */
const plain = (name: Name, input: number): string =>
  told(name, {
    about: { modelConfig: { modelName: 'gpt-5.3' }, name },
    answers: [{ input }],
    questions: [`On ${name}`],
  });

const AT_FIRST = [
  // What was billed says which models answered, whatever was chosen last. The one asked most often stands for them.
  told('metered', {
    about: {
      modelConfig: { modelName: 'default' },
      name: 'Rename the parser',
      totalLinesAdded: 40,
      totalLinesRemoved: 12,
      usageData: { 'gpt-5.3': { amount: 2, costInCents: 12.5 }, 'gpt-5.5': { amount: 5, costInCents: 30 } },
    },
    answers: [
      { cached: 400, input: 1000, kept: 50, output: 100, text: `As ${ANSWERED_WITH} has it` },
      { input: 500, output: 50 },
    ],
    questions: [`Rename the parser of ${ASKED} everywhere`, 'And its tests'],
  }),
  told('alike', {
    about: {
      name: 'Asked as often',
      usageData: { 'gpt-5.5': { amount: 1, costInCents: 1 }, 'gpt-5.3': { amount: 1, costInCents: 2 } },
    },
    answers: [{ input: 10 }],
  }),
  // Too short for a title, then one that is long enough.
  told('chosen', {
    about: { modelConfig: { model: 'gpt-5.3' }, name: '' },
    answers: [{ input: 20 }],
    questions: ['ok', '  Why is\n the sky   blue  ', `And at night in ${ASKED_LATER}`],
  }),
  told('untitled', { about: {}, answers: [{ input: 30 }], questions: ['ok'] }),
  told('unpriced', {
    about: { modelConfig: { modelName: UNPRICED_MODEL }, name: 'Of a model without a price' },
    answers: [{ input: 40 }],
  }),
  // Cursor no longer says what an answer took. That it was asked is known all the same, and what was billed.
  told('without counts', {
    about: {
      name: 'Without counts',
      totalLinesAdded: 3,
      usageData: { 'gpt-5.5': { amount: 4, costInCents: 80 } },
    },
    questions: ['Write a poem', 'A shorter one'],
  }),
  // Opened and never used.
  told('silent', { about: { name: 'Silent' } }),
  // Answers without a record of their conversation have neither a date nor a name.
  told('unrecorded', { answers: [{ input: 60, output: 6 }], questions: ['Nobody can place this'] }),
  told('misdated', {
    about: { createdAt: 1.5, name: 'Never named' },
    answers: [{ input: 70 }],
    questions: ['Is it so'],
  }),
  told('miscounted', {
    about: { name: 'Counts that are none' },
    answers: [{ input: -1 }, { input: 100, output: 1.5 }, { cached: 'many', input: 100 }, { input: 5, output: 7 }],
  }),
  told('unbilled', {
    about: { modelConfig: { modelName: 'gpt-5.3' }, name: 'Bill of another shape', usageData: { 'gpt-5.5': 'free' } },
    answers: [{ input: 80 }],
  }),
  told('largest', {
    about: { name: 'As much as can be' },
    answers: [{ input: LARGEST }, { input: LEFT_FOR_OTHERS + 1 }],
  }),
  told('nothing', {
    about: { name: 'Answers that took nothing' },
    answers: [{ input: 0 }],
    questions: ['Hello there'],
  }),
  told('cut', { about: '{"createdAt":17', answers: [{ input: 90 }] }),
  message(idOf('cut'), 'a-cut', '{"type":2,"tokenCount":{"inputTokens":9'),
  // Cursor writes texts. Of what is kept as bytes the reader knows only which conversations belong to a folder.
  conversation(idOf('in bytes'), asBytes({ createdAt: startOf('in bytes'), name: 'Kept as bytes' })),
  message(idOf('in bytes'), 'q0', asBytes({ type: 1, text: 'A question in bytes' })),
  message(idOf('in bytes'), 'a0', asBytes({ type: 2, tokenCount: { inputTokens: 170, outputTokens: 17 } })),
  // Neither is a question: the type only begins alike, and the other one names it alone.
  message(idOf('chosen'), 'q-other', { text: 'Not asked by anybody', type: 10 }),
  message(idOf('chosen'), 'q-inner', { inner: { type: 1 }, text: 'Not asked by anybody', type: 2 }),
];
const GROWING = [told('growing', { about: { name: 'It goes on' }, answers: [{ input: 100 }], questions: ['Go on'] })];
const GROWN = [
  told('growing', {
    about: { name: 'It went on', totalLinesAdded: 7 },
    answers: [{ input: 100 }, { input: 200, output: 20 }],
    questions: ['Go on', 'And on'],
  }),
];
const FORGOTTEN = [plain('forgotten', 110)];
const stateOf = (...conversations: readonly (readonly string[])[]): string =>
  [
    STATE_TABLES,
    setting('cursorAuth/cachedEmail', SIGNED_IN),
    setting('cursorAuth/accessToken', MADE_UP_TOKEN),
    ...conversations.flat(),
  ].join('\n');

const LOGGED = [plain('in the log', 120)];
const LOCKED = [plain('behind the lock', 130)];
const WHILE_DISABLED = [plain('while disabled', 140)];
const BESIDE = [plain('beside the engine', 150)];

/** Its first page says what tables there are, and nothing after it can be read. */
const DAMAGED = databaseOf(stateOf(AT_FIRST)).fill(7, 4096);
/** Nothing in it is a table of Cursor. */
const FOREIGN = databaseOf('CREATE TABLE savings (id INTEGER PRIMARY KEY, data TEXT);');

const HOME_OF_WORKSPACES: Fixture['files'] = {
  // The first one that names a conversation has it, in the order of the alphabet and not in the one of the bytes.
  ...workspaceOf('a0', { folder: 'file:///work/the%20garden' }, [idOf('metered'), idOf('chosen')], written(0)),
  ...workspaceOf('B1', { folder: 'file:///work/other/' }, [], written(0)),
  ...conversationsOf('B1', [idOf('metered'), idOf('without counts')], written(0), { areBytes: true }),
  // Neither of these is a directory of this machine.
  ...workspaceOf('2c', { folder: 'vscode-remote://ssh-remote%2Bhost/work/far' }, [idOf('alike')], written(0)),
  ...workspaceOf('3d', { workspace: 'file:///work/two.code-workspace' }, [idOf('untitled')], written(0)),
  ...workspaceWithoutConversations('4e', { folder: 'file:///work/unused' }, written(0)),
  ...workspaceOf('5f', '{"folder":', [idOf('unpriced')], written(0)),
};
const MINUTE = 60_000;
/** Cursor does not say when a conversation ended, so its beginning is all that RTK can meet. */
const SAVINGS = databaseOf(
  [
    RTK_TABLES,
    ...[1, 60].map((minutes) =>
      rtkCommand({
        at: new Date(startOf('metered') + minutes * MINUTE).toISOString(),
        directory: '/work/the garden',
        saved: minutes,
      }),
    ),
  ].join('\n'),
);
/** Two folders that are opened while Cursor runs: one in pieces at first, and one of which too much is said. */
const LATER = '6a';
const LATER_FOLDER = { folder: 'file:///work/later' };
const LATER_CONVERSATIONS = [idOf('in the log'), idOf('growing')];
const WORDY = '7b';
const WORDY_FOLDER = { folder: 'file:///work/wordy' };
const WORDY_CONVERSATIONS = [idOf('alike')];
const TOO_LONG = 'x'.repeat(64 * 1024);

/** Every action that collects, in the order they happen. */
const COLLECTIONS = [
  'absent',
  'first',
  'unchanged',
  'opened elsewhere',
  'open',
  'repaired',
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
/** Nobody named a directory with exports of Cursor, and each collection says so. */
const NO_EXPORTS = 'cursorCsv.input: no number';
const REFUSED = [NO_EXPORTS, 'metricValidation: 6'];
const UNREAD = [NO_EXPORTS, 'cursorCsv.deferred: no number'];

export const collectionCursorHistories: Scenario = {
  cases: [
    ...sharedCases('collection.cursor-histories', {
      files: [
        // A reader notes in the index how far it reads.
        {
          action: 'open',
          change: 'modified',
          content: { length: 32_768 },
          kind: 'file',
          mode: '600',
          path: `<home>/${STATE}-shm`,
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
      expected: [
        {
          ...ANSWERED,
          calls: 2,
          costQuota: 0.425,
          linesAdded: 40,
          linesDeleted: 12,
          session: 'metered',
          tokCr: 400,
          tokCw: 50,
          tokIn: 1500,
          tokOut: 150,
          turns: 2,
        },
        { ...ANSWERED, costQuota: 0.03, session: 'alike', tokIn: 10 },
        { ...ANSWERED, session: 'chosen', tokIn: 20, turns: 3 },
        { ...ANSWERED, session: 'unpriced', tokIn: 40 },
        { ...ANSWERED, session: 'unbilled', tokIn: 80 },
      ],
      id: 'collection.cursor-histories/counts-of-a-conversation',
      project: (observation) => shown(observation, ['metered', 'alike', 'chosen', 'unpriced', 'unbilled'], MEASURES),
    },
    {
      expected: [
        { ...WITHOUT_COUNTS, costQuota: 0.8, linesAdded: 3, session: 'without counts', turns: 2 },
        { ...WITHOUT_COUNTS, session: 'nothing', turns: 1 },
      ],
      id: 'collection.cursor-histories/conversation-without-counts',
      project: (observation) => shown(observation, ['without counts', 'silent', 'nothing'], MEASURES),
    },
    {
      expected: [
        { ...ANSWERED, session: 'miscounted', tokIn: 5, tokOut: 7 },
        { ...ANSWERED, session: 'largest', tokIn: LARGEST },
        { ...ANSWERED, linesAdded: null, linesDeleted: null, session: 'cut', tokIn: 90 },
      ],
      id: 'collection.cursor-histories/counts-that-are-none',
      project: (observation) => shown(observation, ['miscounted', 'largest', 'cut', 'in bytes'], MEASURES),
    },
    {
      expected: [
        {
          ...NAMED,
          models: ['gpt-5.5', 'gpt-5.3'],
          date: dated('metered'),
          model: 'gpt-5.5',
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
          date: dated('untitled'),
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
          name: 'Without counts',
          project: 'other',
          session: 'without counts',
        },
        {
          ...NAMED,
          titleSource: 'id',
          date: null,
          model: 'cursor',
          name: 'cursor 07-unrec',
          project: '',
          session: 'unrecorded',
        },
        {
          ...NAMED,
          titleSource: 'id',
          date: null,
          model: 'cursor',
          name: 'cursor 08-misda',
          project: '',
          session: 'misdated',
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
          name: 'Bill of another shape',
          project: '',
          session: 'unbilled',
        },
        {
          ...NAMED,
          date: dated('largest'),
          model: 'cursor',
          name: 'As much as can be',
          project: '',
          session: 'largest',
        },
        {
          ...NAMED,
          date: dated('nothing'),
          model: 'cursor',
          name: 'Answers that took nothing',
          project: '',
          session: 'nothing',
        },
        {
          ...NAMED,
          titleSource: 'id',
          date: null,
          model: 'cursor',
          name: 'cursor 13-cut',
          project: '',
          session: 'cut',
        },
        { ...NAMED, date: dated('growing'), model: 'cursor', name: 'It goes on', project: '', session: 'growing' },
        { ...NAMED, date: dated('forgotten'), model: 'gpt-5.3', name: 'forgotten', project: '', session: 'forgotten' },
      ],
      id: 'collection.cursor-histories/names-models-and-places',
      project: (observation) =>
        shown(observation, NAMES, [
          'name',
          'titleSource',
          'model',
          'models',
          'provider',
          'project',
          'projectPath',
          'date',
        ]),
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
      expected: changing({ open: 'active' }),
      id: 'collection.cursor-histories/log-of-a-running-cursor',
      project: (observation) => over(observation, 'in the log', 'status'),
    },
    {
      expected: {
        alike: changing({ first: '', repaired: 'wordy' }),
        growing: changing({ first: '', repaired: 'later' }),
        logged: changing({ open: '', repaired: 'later' }),
      },
      id: 'collection.cursor-histories/folder-opened-later',
      project: (observation) => ({
        alike: over(observation, 'alike', 'project'),
        growing: over(observation, 'growing', 'project'),
        logged: over(observation, 'in the log', 'project'),
      }),
    },
    {
      expected: {
        forgotten: changing({ first: 'active' }),
        locked: changing({ 'let go': 'active' }),
        metered: changing({ first: 1500 }),
      },
      id: 'collection.cursor-histories/conversations-that-stay',
      project: (observation) => ({
        forgotten: over(observation, 'forgotten', 'status'),
        locked: over(observation, 'behind the lock', 'status'),
        metered: over(observation, 'metered', 'tokIn'),
      }),
    },
    {
      expected: changing({ elsewhere: 'active' }),
      id: 'collection.cursor-histories/database-at-another-place',
      project: (observation) => over(observation, 'at another place', 'status'),
    },
    {
      expected: changing({ resumed: 'active' }),
      id: 'collection.cursor-histories/new-while-disabled',
      project: (observation) => over(observation, 'while disabled', 'status'),
    },
    {
      expected: {
        ...changing({ first: { ...DETECTED, sessions: 15 }, open: { ...DETECTED, sessions: 16 } }),
        absent: NOT_FOUND,
        damaged: { ...DETECTED, sessions: 0 },
        disabled: { availability: 'detected', outcome: 'not-run', reason: 'policy-disabled', sessions: ABSENT },
        elsewhere: { ...DETECTED, sessions: 1 },
        foreign: { ...DETECTED, sessions: 0 },
        gone: NOT_FOUND,
        locked: { ...DETECTED, sessions: 0 },
        resumed: { ...DETECTED, sessions: 17 },
      },
      id: 'collection.cursor-histories/source-states',
      project: (observation) => byCollection((action) => sourceStateIn(observation, action, SOURCE)),
    },
    {
      expected: {
        // Nor is anybody told what was asked and answered, or who is signed in, wherever it could be left.
        betrayed: [],
        said: {
          ...changing({ first: REFUSED }),
          absent: [],
          damaged: ['sqlite.all: no number', ...UNREAD],
          disabled: [],
          elsewhere: [NO_EXPORTS],
          foreign: ['sqlite.all: no number', ...UNREAD],
          gone: [],
          locked: ['openDatabase: no number', ...UNREAD],
          open: ['openDatabase: no number', 'readText: no number', ...REFUSED],
        },
      },
      id: 'collection.cursor-histories/what-was-left-out-is-said',
      project: (observation) => ({
        betrayed: observation.actions.flatMap(({ betrays = [], name }) =>
          betrays.map((where) => ({ action: name, where })),
        ),
        said: byCollection((action) => warningsIn(observation, action, SOURCE)),
      }),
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
      expected: { availability: ABSENT, outcome: ABSENT, reason: ABSENT, sessions: ABSENT, stored: 0 },
      id: 'collection.cursor-histories/asked-for-without-cursor',
      project: (observation) => ({
        ...sourceStateIn(observation, 'left out', SOURCE),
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
  confidential: [ASKED, ASKED_LATER, ANSWERED_WITH, SIGNED_IN, MADE_UP_TOKEN],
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
    const state = (content: Uint8Array | string, file = STATE) =>
      write(databaseFile(file, typeof content === 'string' ? databaseOf(content) : content, written(sequence)));
    const cursor = (statements: readonly string[], more = {}) =>
      start('database-writer.ts', {
        file: `<home>/${STATE}`,
        modifiedAt: written(sequence),
        statements: statements.join('\n'),
        ...more,
      });

    await collect('absent');
    await write({ ...HOME_OF_WORKSPACES, ...databaseFile(HISTORY, SAVINGS, written(sequence)) });
    await state(stateOf(AT_FIRST, GROWING, FORGOTTEN));
    await collect('first');
    await collect('unchanged');
    // Nothing but the folder is new, and Cursor's own database says nothing of it.
    await write({
      ...workspaceOf(LATER, LATER_FOLDER, LATER_CONVERSATIONS, written(sequence)),
      ...workspaceOf(WORDY, { ...WORDY_FOLDER, note: TOO_LONG }, WORDY_CONVERSATIONS, written(sequence)),
    });
    await collect('opened elsewhere');

    await write({ [`${WORKSPACES}/${LATER}/state.vscdb`]: { content: 'in pieces', modifiedAt: written(sequence) } });
    const open = await cursor([...LOGGED, ...GROWN]);
    await collect('open');
    await write({
      ...conversationsOf(LATER, LATER_CONVERSATIONS, written(sequence)),
      ...workspaceOf(WORDY, WORDY_FOLDER, WORDY_CONVERSATIONS, written(sequence)),
    });
    await collect('repaired');
    await open.close();

    const alone = await cursor(LOCKED, { alone: true });
    await collect('locked');
    await alone.close();
    // Cursor forgets a conversation that somebody deleted.
    await state(stateOf(AT_FIRST, GROWN, LOGGED, LOCKED));
    await collect('let go');

    await state(DAMAGED);
    await collect('damaged');
    await state(FOREIGN);
    await collect('foreign');
    await remove([STATE]);
    await collect('gone');
    await state(stateOf([plain('at another place', 160)]), STATE_ELSEWHERE);
    await collect('elsewhere');

    await allow('disable', false);
    await state(stateOf(AT_FIRST, GROWN, LOGGED, LOCKED, WHILE_DISABLED));
    await collect('disabled');
    await allow('enable', true);
    await collect('resumed');
    await state(stateOf(AT_FIRST, GROWN, LOGGED, LOCKED, WHILE_DISABLED, BESIDE));
    await next('left out', (number) => collecting(number, null));
    const steps = { fresh: cli('--json'), stored: cli('report', '--stored', '--json') };
    await next('served', () => ({ besideEngine: true, kind: 'steps', steps }));
  },
};
