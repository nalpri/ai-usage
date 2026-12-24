import type { JsonValue } from '../digest';
import { type Observation, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import type { Fixture } from '../sandbox/fixture';
import { allowing, changedBetween, collecting, sourceStateIn, storedSessions, warningsIn } from './collections';
import { listIn, pick, type Row } from './projections';
import { sharedCases } from './shared-cases';
import { cli, stepsOf } from './step-results';
import { machineFiles, UNPRICED_MODEL } from './synthetic';
import {
  answer,
  type CursorUse,
  conversation,
  conversationsOf,
  message,
  question,
  STATE,
  STATE_ELSEWHERE,
  STATE_TABLES,
  WORKSPACES,
  workspaceOf,
  workspaceWithoutConversations,
} from './synthetic-cursor';
import { databaseFile, databaseOf } from './synthetic-database';

const SOURCE = 'cursor.sessions';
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
] as const;
type Name = (typeof NAMES)[number];
/** A conversation without a name is told by the first eight digits. */
const idOf = (name: Name): string =>
  `7${String(NAMES.indexOf(name)).padStart(7, '0')}-0000-4000-8000-000000000000`;
const NAME_OF: ReadonlyMap<JsonValue, Name> = new Map(NAMES.map((name) => [idOf(name), name]));
const nameOf = (id: JsonValue): JsonValue => NAME_OF.get(id) ?? id;

const startOf = (name: Name): number => Date.UTC(2026, 6, 14, NAMES.indexOf(name));
const LARGEST = Number.MAX_SAFE_INTEGER;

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
  told(name, { about: { modelConfig: { modelName: 'gpt-5.3' }, name }, answers: [{ input }], questions: [`On ${name}`] });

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
      { cached: 400, input: 1000, kept: 50, output: 100 },
      { input: 500, output: 50 },
    ],
    questions: ['Rename the parser everywhere', 'And its tests'],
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
    questions: ['ok', '  Why is\n the sky   blue  ', 'And at night'],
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
  told('misdated', { about: { createdAt: 1.5, name: 'Never named' }, answers: [{ input: 70 }], questions: ['Is it so'] }),
  told('miscounted', {
    about: { name: 'Counts that are none' },
    answers: [{ input: -1 }, { input: 100, output: 1.5 }, { cached: 'many', input: 100 }, { input: 5, output: 7 }],
  }),
  told('unbilled', {
    about: { modelConfig: { modelName: 'gpt-5.3' }, name: 'Bill of another shape', usageData: { 'gpt-5.5': 'free' } },
    answers: [{ input: 80 }],
  }),
  told('largest', { about: { name: 'As much as can be' }, answers: [{ input: LARGEST }, { input: 1 }] }),
  told('nothing', { about: { name: 'Answers that took nothing' }, answers: [{ input: 0 }], questions: ['Hello there'] }),
  told('cut', { about: '{"createdAt":17', answers: [{ input: 90 }] }),
  message(idOf('cut'), 'a-cut', '{"type":2,"tokenCount":{"inputTokens":9'),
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
  [STATE_TABLES, ...conversations.flat()].join('\n');

const LOGGED = [plain('in the log', 120)];
const LOCKED = [plain('behind the lock', 130)];
const WHILE_DISABLED = [plain('while disabled', 140)];
const BESIDE = [plain('beside the engine', 150)];

/** Its first page says what tables there are, and nothing after it can be read. */
const DAMAGED = databaseOf(stateOf(AT_FIRST)).fill(7, 4096);
/** Nothing in it is a table of Cursor. */
const FOREIGN = databaseOf('CREATE TABLE savings (id INTEGER PRIMARY KEY, data TEXT);');

const HOME_OF_WORKSPACES: Fixture['files'] = {
  // The first one that names a conversation has it. A directory may have any letter.
  ...workspaceOf('0a', { folder: 'file:///work/the%20garden' }, [idOf('metered'), idOf('chosen')], written(0)),
  ...workspaceOf('1b', { folder: 'file:///work/other/' }, [idOf('metered'), idOf('without counts')], written(0)),
  // Neither of these is a directory of this machine.
  ...workspaceOf('2c', { folder: 'vscode-remote://ssh-remote%2Bhost/work/far' }, [idOf('alike')], written(0)),
  ...workspaceOf('3d', { workspace: 'file:///work/two.code-workspace' }, [idOf('untitled')], written(0)),
  ...workspaceWithoutConversations('4e', { folder: 'file:///work/unused' }, written(0)),
  ...workspaceOf('5f', '{"folder":', [idOf('unpriced')], written(0)),
};
/** A folder that is opened while Cursor runs, in pieces at first. */
const LATER = '6a';
const LATER_FOLDER = { folder: 'file:///work/later' };
const LATER_CONVERSATIONS = [idOf('in the log'), idOf('growing')];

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

export const collectionCursorHistories: Scenario = {
  cases: [
    ...sharedCases('collection.cursor-histories', { files: [] }),
    {
      expected: null,
      id: 'collection.cursor-histories/counts-of-a-conversation',
      project: (observation) => shown(observation, ['metered', 'alike', 'chosen', 'unpriced', 'unbilled'], MEASURES),
    },
    {
      expected: null,
      id: 'collection.cursor-histories/conversation-without-counts',
      project: (observation) => shown(observation, ['without counts', 'silent', 'nothing'], MEASURES),
    },
    {
      expected: null,
      id: 'collection.cursor-histories/counts-that-are-none',
      project: (observation) => shown(observation, ['miscounted', 'largest', 'cut'], MEASURES),
    },
    {
      expected: null,
      id: 'collection.cursor-histories/names-models-and-places',
      project: (observation) =>
        shown(observation, NAMES, ['name', 'titleSource', 'model', 'models', 'provider', 'project', 'projectPath', 'date']),
    },
    {
      expected: null,
      id: 'collection.cursor-histories/conversation-that-goes-on',
      project: (observation) => ({
        calls: over(observation, 'growing', 'calls'),
        name: over(observation, 'growing', 'name'),
      }),
    },
    {
      expected: null,
      id: 'collection.cursor-histories/log-of-a-running-cursor',
      project: (observation) => over(observation, 'in the log', 'status'),
    },
    {
      expected: null,
      id: 'collection.cursor-histories/folder-opened-later',
      project: (observation) => ({
        growing: over(observation, 'growing', 'project'),
        logged: over(observation, 'in the log', 'project'),
      }),
    },
    {
      expected: null,
      id: 'collection.cursor-histories/conversations-that-stay',
      project: (observation) => ({
        forgotten: over(observation, 'forgotten', 'status'),
        locked: over(observation, 'behind the lock', 'status'),
        metered: over(observation, 'metered', 'tokIn'),
      }),
    },
    {
      expected: null,
      id: 'collection.cursor-histories/database-at-another-place',
      project: (observation) => over(observation, 'at another place', 'status'),
    },
    {
      expected: null,
      id: 'collection.cursor-histories/new-while-disabled',
      project: (observation) => over(observation, 'while disabled', 'status'),
    },
    {
      expected: null,
      id: 'collection.cursor-histories/source-states',
      project: (observation) => byCollection((action) => sourceStateIn(observation, action, SOURCE)),
    },
    {
      expected: null,
      id: 'collection.cursor-histories/what-was-left-out-is-said',
      project: (observation) => byCollection((action) => warningsIn(observation, action, SOURCE)),
    },
    {
      expected: null,
      id: 'collection.cursor-histories/unchanged-histories-write-nothing',
      project: (observation) => changedBetween(observation, ['first', 'unchanged']),
    },
    {
      expected: null,
      id: 'collection.cursor-histories/asked-for-without-cursor',
      project: (observation) => ({
        ...sourceStateIn(observation, 'left out', SOURCE),
        stored: sessionsIn(observation, 'left out', ['beside the engine']).length,
      }),
    },
    {
      expected: null,
      id: 'collection.cursor-histories/engine-that-serves',
      project: (observation) => ({
        fresh: reportedIn(observation, 'fresh'),
        stored: reportedIn(observation, 'stored'),
      }),
    },
  ],
  collects: ['collection.source/cursor.sessions'],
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
      start('database-writer.ts', { file: `<home>/${STATE}`, modifiedAt: written(sequence), statements: statements.join('\n'), ...more });

    await collect('absent');
    await write(HOME_OF_WORKSPACES);
    await state(stateOf(AT_FIRST, GROWING, FORGOTTEN));
    await collect('first');
    await collect('unchanged');
    // Nothing but the folder is new, and Cursor's own database says nothing of it.
    await write(workspaceOf(LATER, LATER_FOLDER, LATER_CONVERSATIONS, written(sequence)));
    await collect('opened elsewhere');

    await write({ [`${WORKSPACES}/${LATER}/state.vscdb`]: { content: 'in pieces', modifiedAt: written(sequence) } });
    const open = await cursor([...LOGGED, ...GROWN]);
    await collect('open');
    await write(conversationsOf(LATER, LATER_CONVERSATIONS, written(sequence)));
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
