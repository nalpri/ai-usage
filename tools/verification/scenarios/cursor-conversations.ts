/**
 * The conversations of `collection.cursor-histories`, and the folders that they were held in. Most of them differ from an
 * ordinary one in what one rule of a reader is about.
 */
import type { JsonValue } from '../digest';
import type { Fixture } from '../sandbox/fixture';
import { UNPRICED_MODEL } from './synthetic';
import {
  answer,
  asBytes,
  type CursorUse,
  composersOf,
  conversation,
  conversationsOf,
  message,
  question,
  STATE_TABLES,
  setting,
  workspaceDatabase,
  workspaceOf,
  workspaceWithoutDatabase,
} from './synthetic-cursor';
import { databaseOf, insert } from './synthetic-database';

export const NAMES = [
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
  'given up',
  'as written',
  'asked at length',
  'two letters',
  'dated in words',
  'below zero',
  'lines in words',
  'in seconds',
  'asked in bytes',
  'of no value',
  'null',
  'a list',
  'empty',
  'other letters',
  'chosen without a name',
  'before the cut',
  'at the cut',
] as const;
export type Name = (typeof NAMES)[number];
/** A conversation without a name is told by the first eight characters. */
export const idOf = (name: Name): string =>
  `${String(NAMES.indexOf(name)).padStart(2, '0')}-${name.replaceAll(' ', '-')}`;
const NAME_OF: ReadonlyMap<JsonValue, Name> = new Map(NAMES.map((name) => [idOf(name), name]));
export const nameOf = (id: JsonValue): JsonValue => NAME_OF.get(id) ?? id;

/** From this instant on the model of two conversations costs less. */
export const CUT = Date.UTC(2026, 7, 21);
export const startOf = (name: Name): number => Date.UTC(2026, 6, 14, 0, NAMES.indexOf(name) * 30, 0, 123);
/** A report adds up all Sessions, and there is none when that is more than JavaScript counts exactly. */
const LEFT_FOR_OTHERS = 1_000_000;
export const LARGEST = Number.MAX_SAFE_INTEGER - LEFT_FOR_OTHERS;

/** A word of each question that names no conversation, and one of each answer. */
const ASKED = 'alder-6613';
const ANSWERED_WITH = 'cedar-1187';
/** Cursor keeps who is signed in beside its conversations. Both are made up. */
const SIGNED_IN = 'nobody@example.invalid';
const MADE_UP_TOKEN = 'not-a-token-4471';
/** Questions that are too short to name a conversation, of letters that nothing else is written with. */
const TOO_SHORT = '\u0167\u014b';
const SHORT_OF_ONE_BYTE_MORE = 'n\u0149';
export const CONFIDENTIAL = [ASKED, ANSWERED_WITH, SIGNED_IN, MADE_UP_TOKEN, TOO_SHORT, SHORT_OF_ONE_BYTE_MORE];

/** Deeper than some programs read. */
const NESTED = `${'['.repeat(200)}${']'.repeat(200)}`;
const REPLY = `As ${ANSWERED_WITH} has it`;
/** A question that names nothing, as one that can was asked before it or as the conversation has a name. */
const untold = (text: string): string => `${text} of ${ASKED}`;

type Json = Readonly<Record<string, JsonValue>>;
interface Told {
  readonly about?: Json | string;
  readonly answers?: readonly CursorUse[];
  readonly questions?: readonly string[];
}
/** A conversation with a record of its own, unless there is none, what was asked in it and what the answers took. */
const told = (name: Name, { about: record, answers = [], questions = [] }: Told): string => {
  const id = idOf(name);
  return [
    ...(record === undefined
      ? []
      : [conversation(id, typeof record === 'string' ? record : { createdAt: startOf(name), ...record })]),
    ...questions.map((text, index) => question(id, `q${index}`, text)),
    ...answers.map((use, index) => answer(id, `a${index}`, { text: REPLY, ...use })),
  ].join('\n');
};
const ordinary = (name: Name): Json => ({ modelConfig: { modelName: 'gpt-5.3' }, name });
/** Of each of them all but what a case needs is alike. */
const plain = (name: Name, input: number): string =>
  told(name, { about: ordinary(name), answers: [{ input }], questions: [untold('Something')] });

/** What Cursor says of itself, before anybody names a conversation in it. */
const stateOf = (...conversations: readonly (readonly string[])[]): Uint8Array =>
  databaseOf(
    [
      STATE_TABLES,
      setting('cursorAuth/cachedEmail', SIGNED_IN),
      setting('cursorAuth/accessToken', MADE_UP_TOKEN),
      ...conversations.flat(),
    ].join('\n'),
  );

const BILLED = [
  // What was billed says which models answered, whatever was chosen last. The one asked most often stands for them, though
  // it is neither the first nor the dearest.
  told('metered', {
    about: {
      modelConfig: { modelName: 'default' },
      name: 'Rename the parser',
      totalLinesAdded: 40,
      totalLinesRemoved: 12,
      usageData: {
        'gpt-5.5': { amount: 2, costInCents: 30.1 },
        'gpt-5.3': { amount: 5, costInCents: 12.2 },
        'claude-4.5-sonnet': { amount: 3, costInCents: 0.3 },
      },
    },
    answers: [
      { cached: 400, input: 1000, kept: 50, output: 100 },
      { input: 500, output: 50 },
      // One that took nothing is no call.
      { input: 0 },
    ],
    questions: [untold('Rename the parser'), untold('And its tests')],
  }),
  told('alike', {
    about: {
      name: 'Asked as often',
      // The first of two that were asked as often stands for them.
      usageData: { 'gpt-5.5': { amount: 1, costInCents: 1 }, 'gpt-5.3': { amount: 1, costInCents: 2 } },
    },
    answers: [{ cached: 400, input: 10, kept: 50 }],
  }),
  told('unpriced', {
    about: { modelConfig: { modelName: UNPRICED_MODEL }, name: 'Of a model without a price' },
    answers: [{ input: 40 }],
  }),
  ...(['before the cut', 'at the cut'] as const).map((name, index) =>
    told(name, {
      about: { createdAt: CUT - 1 + index, modelConfig: { modelName: 'gpt-5.6-sol' }, name },
      answers: [{ input: 1000 }],
    }),
  ),
  // Of a bill that is not whole nothing counts.
  told('unbilled', {
    about: {
      modelConfig: { modelName: 'gpt-5.3' },
      name: 'Bill with a line of another shape',
      usageData: { 'gpt-5.5': { amount: 1, costInCents: 2 }, 'gpt-5.2': 'free' },
    },
    answers: [{ input: 80 }],
  }),
  // Cursor no longer says what an answer took. That it was asked is known all the same, and what was billed.
  told('without counts', {
    about: {
      name: 'Without counts',
      totalLinesAdded: 3,
      usageData: { 'gpt-5.5': { amount: 4, costInCents: 57 }, 'gpt-5.3': { amount: 4 } },
    },
    questions: [untold('Write a poem'), untold('A shorter one')],
  }),
  // Opened and never used.
  told('silent', { about: { name: 'Silent' } }),
  told('nothing', {
    about: {
      createdAt: null,
      name: 'Answers that took nothing',
      usageData: { 'gpt-5.5': { amount: 0, costInCents: 0 } },
    },
    answers: [{ input: 0 }],
    questions: [untold('Hello there')],
  }),
];

const COUNTED = [
  // As Cursor writes them itself: a count that is nothing may be missing, and so may the lines of a bill.
  told('as written', {
    about: {
      modelConfig: { modelName: 'claude-4.5-sonnet-thinking' },
      name: '  Pr\u00e8s \n de  l\u2019eau ',
      usageData: {},
    },
  }),
  message(idOf('as written'), 'a0', { text: REPLY, tokenCount: { inputTokens: 200, outputTokens: 20 }, type: 2 }),
  message(
    idOf('as written'),
    'a1',
    `{"type":2,"text":"${REPLY}","tokenCount":{"inputTokens":-0,"outputTokens":1e3,"cacheReadTokens":null},"more":${NESTED}}`,
  ),
  // An answer has to say what went in, and whoever wrote it, what a message took counts.
  message(idOf('as written'), 'a2', { text: REPLY, tokenCount: { outputTokens: 9 }, type: 2 }),
  message(idOf('as written'), 'q0', {
    text: untold('With counts'),
    tokenCount: { inputTokens: 3, outputTokens: 0 },
    type: 1,
  }),
  // The text was cut within a letter, and is a text all the same.
  message(idOf('as written'), 'q1', `{"type":1,"text":"${untold('Cut')} \\ud83d"}`),
  // Cursor writes no blanks, and only what is written as Cursor does it is looked at.
  message(idOf('as written'), 'q2', `{"type": 1, "text": "${untold('With a blank')}"}`),
  told('miscounted', {
    about: { name: 'Counts that are none' },
    answers: [
      { input: -1 },
      { input: 100, output: 1.5 },
      { cached: '12', input: 100 },
      { input: '12', output: 4 },
      { cached: 1, input: Number.MAX_SAFE_INTEGER },
      { input: Number.MAX_SAFE_INTEGER + 1 },
      { input: 5, output: 7 },
    ],
  }),
  // The one that is too much is left out whole, and the one after it is not.
  told('largest', {
    about: { name: 'As much as can be' },
    answers: [{ input: LARGEST }, { input: LEFT_FOR_OTHERS + 1, output: 7 }, { input: 2 }],
  }),
];

const NAMED = [
  // Too short for a title, then one that is long enough.
  told('chosen', {
    about: { modelConfig: { model: 'gpt-5.3' }, name: '' },
    answers: [{ input: 20 }],
    questions: [TOO_SHORT, '\ufeff  Why is\n the sky   blue  ', untold('And at night')],
  }),
  // Neither is a question: the type only begins alike, and the other one names it alone.
  message(idOf('chosen'), 'q-other', { text: untold('Nobody asked'), type: 10 }),
  message(idOf('chosen'), 'q-inner', { inner: { type: 1 }, text: untold('Nobody asked'), type: 2 }),
  told('untitled', { about: { createdAt: 0 }, answers: [{ input: 30 }], questions: [TOO_SHORT] }),
  // Neither a date nor a name nor counts. What was asked first is not what comes first in the alphabet.
  conversation(idOf('asked at length'), { modelConfig: { modelName: 'gpt-5.3' }, name: null }),
  message(idOf('asked at length'), 'q9', { type: 1 }),
  question(idOf('asked at length'), 'q8', SHORT_OF_ONE_BYTE_MORE),
  question(idOf('asked at length'), 'q7', `<system-reminder>${untold('Not typed')}</system-reminder>`),
  question(idOf('asked at length'), 'q6', `Why\u00a0 is ${'the sky blue and '.repeat(20)}not green`),
  question(idOf('asked at length'), 'q5', untold('Another one')),
  // Two letters to a reader, three to JavaScript and five to a file. The date is yet to come.
  told('two letters', {
    about: {
      createdAt: Date.UTC(2027, 0, 1),
      usageData: { 'composer-2.5-fast': { amount: Number.MAX_SAFE_INTEGER, costInCents: 3 } },
    },
    answers: [{ input: 1000 }],
    questions: ['\u{1f44d}a'],
  }),
  // Seconds are taken for the milliseconds that they are not.
  told('in seconds', {
    about: {
      createdAt: 1_784_005_200,
      modelConfig: { modelName: 'gpt-5.3' },
      name: 'In seconds',
      usageData: { 'gpt-5.5': { costInCents: 3 } },
    },
    answers: [{ input: 25 }],
  }),
];

/** Of these only what the answers took is known. */
export const UNKNOWN = [
  'unrecorded',
  'misdated',
  'dated in words',
  'below zero',
  'lines in words',
  'cut',
  'of no value',
  'null',
  'a list',
  'empty',
  'in bytes',
] as const satisfies readonly Name[];
export const tokensOfUnknown = (name: Name): number => 60 + NAMES.indexOf(name);
const unknown = (name: Name, record?: Json | string): string =>
  told(name, {
    answers: [{ input: tokensOfUnknown(name) }],
    questions: [untold('Is it so')],
    ...(record === undefined ? {} : { about: record }),
  });
const UNREADABLE = [
  unknown('unrecorded'),
  // One count that is none, and nothing else of the record counts.
  unknown('misdated', { createdAt: 1.5, name: 'Never named' }),
  unknown('dated in words', { createdAt: '2026-07-14T05:00:00.000Z', name: 'Never named' }),
  unknown('below zero', { name: 'Never named', totalLinesAdded: -1 }),
  unknown('lines in words', { name: 'Never named', totalLinesRemoved: '12' }),
  // No record at all, and one odd row takes no other with it.
  unknown('cut', '{"createdAt":17'),
  message(idOf('cut'), 'a-cut', '{"type":2,"tokenCount":{"inputTokens":9'),
  insert('cursorDiskKV', { key: `composerData:${idOf('of no value')}`, value: null }),
  insert('cursorDiskKV', { key: `bubbleId:${idOf('of no value')}:none`, value: null }),
  unknown('of no value'),
  unknown('null', 'null'),
  unknown('a list', '[]'),
  unknown('empty', ''),
  insert('cursorDiskKV', { key: 'composerData:of-nobody', value: '17' }),
  // Cursor writes texts. Of what is kept as bytes the reader knows only which conversations belong to a folder.
  conversation(idOf('in bytes'), asBytes({ createdAt: startOf('in bytes'), name: 'Never named' })),
  message(idOf('in bytes'), 'a-bytes', asBytes({ text: REPLY, tokenCount: { inputTokens: 170 }, type: 2 })),
  unknown('in bytes'),
  // A name that is a number is none.
  told('asked in bytes', { about: { name: 7 }, answers: [{ input: 35 }] }),
  message(idOf('asked in bytes'), 'q0', asBytes({ text: untold('In bytes'), type: 1 })),
  // A text whose last letter was written in another way than all others.
  insert('cursorDiskKV', {
    key: `composerData:${idOf('other letters')}`,
    value: Buffer.from(`{"createdAt":${startOf('other letters')}.0,"name":"Caf\u00e9","more":${NESTED}}`, 'latin1'),
  }),
  told('other letters', { answers: [{ input: 45 }] }),
];

const AT_FIRST = [...BILLED, ...COUNTED, ...NAMED, ...UNREADABLE];
const GROWING = told('growing', {
  about: { name: 'It goes on', usageData: null },
  answers: [{ input: 100 }],
  questions: [untold('Go')],
});
const GROWN = told('growing', {
  about: { name: 'It went on', totalLinesAdded: 7 },
  answers: [{ input: 100 }, { input: 200, output: 20 }],
  questions: [untold('Go'), untold('Go on')],
});
const LOCKED = plain('behind the lock', 130);
const WHILE_DISABLED = plain('while disabled', 140);

/** What stands in the database of Cursor, or in its log, from one moment on. */
export const DATABASES = {
  atFirst: stateOf(AT_FIRST, [GROWING, plain('forgotten', 110), plain('given up', 115)]),
  /**
   * Cursor forgets a conversation that somebody deleted, and what the answers of another one took. Of a third one it says
   * now what an answer took.
   */
  letGo: stateOf(AT_FIRST, [
    answer(idOf('without counts'), 'a0', { input: 5 }),
    GROWN,
    plain('in the log', 121),
    LOCKED,
    told('given up', { about: ordinary('given up'), questions: [untold('Something')] }),
  ]),
  /** Its first page says what tables there are, and nothing after it can be read. */
  damaged: stateOf(AT_FIRST).fill(7, 4096),
  /** Nothing in it is a table of Cursor. */
  foreign: databaseOf('CREATE TABLE savings (id INTEGER PRIMARY KEY, data TEXT);'),
  /** Only the table that the conversations are in is needed. */
  elsewhere: databaseOf(
    ['CREATE TABLE cursorDiskKV (key TEXT, value TEXT);', plain('at another place', 160)].join('\n'),
  ),
  resumed: stateOf([
    WHILE_DISABLED,
    told('chosen without a name', {
      // A name without a letter is taken for a name.
      about: { modelConfig: { modelName: '' }, name: 'chosen without a name' },
      answers: [{ input: -1 }, { input: 5 }],
    }),
  ]),
  besideTheEngine: stateOf([WHILE_DISABLED, plain('beside the engine', 150)]),
};
export const WRITTEN = {
  whileOpen: [plain('in the log', 120), GROWN].join('\n'),
  whileStillOpen: plain('in the log', 121),
  behindTheLock: LOCKED,
};

const at = (folder: string): Json => ({ folder: `file:///work/${folder}` });
/** A description may be this long. The one below is as long, or longer by so much. */
const LONGEST = 64 * 1024;
const atLength = (folder: string, more = 0): Json => {
  const length = JSON.stringify({ ...at(folder), note: '' }).length;
  return { ...at(folder), note: 'x'.repeat(LONGEST + more - length) };
};

export const workspacesAtFirst = (writtenAt: string): Fixture['files'] => ({
  // The first one that names a conversation has it, in the order of the alphabet and not in the one of the bytes.
  ...workspaceOf('a0', at('the%20garden'), [idOf('metered'), idOf('chosen')], writtenAt),
  ...workspaceWithoutDatabase('B1', at('other/'), writtenAt),
  ...conversationsOf('B1', [idOf('metered'), idOf('without counts')], writtenAt, { areBytes: true }),
  ...workspaceOf('\u00e92', at('50%25%20off%2520'), [idOf('two letters')], writtenAt),
  ...workspaceOf('z3', at('last'), [idOf('two letters'), idOf('without counts'), idOf('unrecorded')], writtenAt),
  // Neither of these is a directory of this machine.
  ...workspaceOf('2c', { folder: 'vscode-remote://ssh-remote%2Bhost/work/far' }, [idOf('alike')], writtenAt),
  ...workspaceOf('2e', { folder: 'file://server/work/far' }, [idOf('alike')], writtenAt),
  ...workspaceOf('3d', { workspace: 'file:///work/two.code-workspace' }, [idOf('untitled')], writtenAt),
  ...workspaceOf('5f', '{"folder":', [idOf('unpriced')], writtenAt),
  // This one has a name of which no letter can be made.
  ...workspaceOf('5e', at('%FF'), [idOf('unpriced')], writtenAt),
  // A window without a folder has no description, and one that nothing was asked in has no conversations.
  ...conversationsOf('empty-window', [idOf('unpriced')], writtenAt),
  ...workspaceWithoutDatabase('4e', at('unused'), writtenAt),
  ...workspaceWithoutDatabase('6b', at('never-asked'), writtenAt),
  ...workspaceDatabase(
    '6b',
    `${STATE_TABLES} ${setting('composer.composerHeaders', JSON.stringify({ allComposers: [{ composerId: idOf('unpriced') }] }))}`,
    writtenAt,
  ),
  ...workspaceWithoutDatabase('6c', at('newer'), writtenAt),
  ...workspaceDatabase('6c', `${STATE_TABLES} ${composersOf({ selectedComposerIds: [] })}`, writtenAt),
  ...workspaceWithoutDatabase('6f', at('null'), writtenAt),
  ...workspaceDatabase(
    '6f',
    `${STATE_TABLES} ${insert('ItemTable', { key: 'composer.composerData', value: null })}`,
    writtenAt,
  ),
  // What names no conversation takes nothing from the one after it.
  ...workspaceWithoutDatabase('6d', at('caf%C3%A9'), writtenAt),
  ...workspaceDatabase(
    '6d',
    `${STATE_TABLES} ${composersOf({ allComposers: [null, { composerId: 7 }, { composerId: idOf('as written') }] })}`,
    writtenAt,
  ),
  ...workspaceOf('6e', atLength('wide'), [idOf('largest')], writtenAt),
});

/** Folders that are opened while Cursor runs: too much is said of one, and the databases of the others come to harm. */
const LATER = ['7a', at('later'), [idOf('in the log'), idOf('growing')]] as const;
const WORDY = ['7b', [idOf('alike')]] as const;
const BROKEN = ['7c', at('broken'), [idOf('unpriced')]] as const;
// A sign that begins no letter stands for itself.
const NARROW = ['7d', at('50%'), [idOf('unbilled')]] as const;
const inPieces = (workspace: string, writtenAt: string): Fixture['files'] =>
  workspaceDatabase(workspace, Buffer.from('in pieces'), writtenAt);
export const workspacesOpenedLater = (writtenAt: string): Fixture['files'] => ({
  ...workspaceOf(...LATER, writtenAt),
  ...workspaceOf(WORDY[0], atLength('wordy', 1), WORDY[1], writtenAt),
  ...workspaceOf(...BROKEN, writtenAt),
  ...workspaceOf(...NARROW, writtenAt),
});
export const workspacesDamaged = (writtenAt: string): Fixture['files'] => ({
  ...inPieces(LATER[0], writtenAt),
  ...inPieces(BROKEN[0], writtenAt),
  ...workspaceDatabase(NARROW[0], 'CREATE TABLE ItemTable (key TEXT);', writtenAt),
});
/** All but one, and then that one. */
export const workspacesRepaired = (writtenAt: string): Fixture['files'] => ({
  ...workspaceOf(WORDY[0], at('wordy'), WORDY[1], writtenAt),
  ...workspaceOf(...BROKEN, writtenAt),
  ...workspaceOf(...NARROW, writtenAt),
});
export const lastWorkspaceRepaired = (writtenAt: string): Fixture['files'] => workspaceOf(...LATER, writtenAt);
