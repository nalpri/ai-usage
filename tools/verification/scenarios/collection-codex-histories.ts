import { zstdCompressSync } from 'node:zlib';
import type { JsonValue } from '../digest';
import type { Observation } from '../replay/action';
import type { Scenario } from '../replay/replay';
import type { Fixture } from '../sandbox/fixture';
import {
  allowing,
  changedBetween,
  collecting,
  reportedSessions,
  servedIn,
  sourceStateIn,
  storedSessions,
  warningsIn,
} from './collections';
import { pick, type Row } from './projections';
import { sharedCases } from './shared-cases';
import { machineFiles } from './synthetic';
import {
  type CodexUsage,
  compaction,
  linesOf,
  rolloutEnd,
  rolloutFile,
  rolloutLine,
  rolloutPath,
  rolloutStart,
  secondOf,
  tokenCount,
} from './synthetic-codex';

const SOURCE = 'codex.sessions';
const pass = (number: number): string => new Date(Date.UTC(2026, 6, 15, 10, number * 5)).toISOString();

/** The Sessions, by the numbers that their identities end with. */
const PLAIN = 1;
const DOUBLED = 2;
const RESUMED = 3;
const SPLIT = 4;
const LONGEST = 5;
const SUMMED_UP = 6;
const UNCOUNTED = 7;
const CUT_SHORT = 8;
const DAMAGED = 9;
const GROWING = 10;
const ARCHIVED = 11;
const EMPTY = 12;
const COMPRESSED = 13;
const RIVAL = 14;
const FULLER = 15;
const EQUAL = 16;
const NEWCOMER = 17;

const sessionId = (number: number): string => `50000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const startOf = (minute: number): string => `2026-07-14T09:${String(minute).padStart(2, '0')}:00.000Z`;

const PLAIN_USE: CodexUsage = { cached: 400, input: 1000, output: 100 };

/** One Session of one answer, each in a minute of its own. */
const plain = (number: number, prompt: string, usage = PLAIN_USE, at = startOf(number)): string[] => {
  const id = sessionId(number);
  return [...rolloutStart({ at, id, prompt }), tokenCount(secondOf(at, 10), usage), rolloutEnd(id, secondOf(at, 20))];
};

/** The rollout of a Session, last written in the minute after. */
const fileOf = (number: number, content: string): Fixture['files'] =>
  rolloutFile(rolloutPath(startOf(number), sessionId(number)), content, startOf(number + 1));

/** What Codex makes of a rollout that is finished, beside it at first. */
const archiveOf = (number: number, bytes: Uint8Array): Fixture['files'] => ({
  [`${rolloutPath(startOf(number), sessionId(number))}.zst`]: {
    content: Buffer.from(bytes).toString('base64'),
    encoding: 'base64',
    modifiedAt: startOf(number + 1),
  },
});
const compressed = (lines: readonly string[]): Uint8Array => zstdCompressSync(linesOf(lines));

/** The same Session in another rollout, begun ten hours later. */
const laterCopy = (number: number, prompt: string, usage: CodexUsage): Fixture['files'] => {
  const at = startOf(number).replace('T09', 'T19');
  return rolloutFile(rolloutPath(at, sessionId(number)), linesOf(plain(number, prompt, usage, at)), secondOf(at, 30));
};

/** Where every reader that takes 2, 4, 8 KiB and so on at a time, up to this, starts to read again. */
const READ_BOUNDARY_BYTES = 1024 * 1024;
const LONGEST_RECORD_BYTES = 32 * 1024 * 1024;

const sizeOf = (text: string): number => Buffer.byteLength(text, 'utf8');

/** A record that says nothing of use, which makes `before` end at `end`. */
const filledUpTo = (before: string, end: number, at: string): string => {
  const filler = (text: string) => linesOf([rolloutLine(at, 'response_item', { text, type: 'reasoning' })]);
  return `${before}${filler('x'.repeat(end - sizeOf(`${before}${filler('')}`)))}`;
};

/** A record that a reader meets in two parts, cut inside a letter of two bytes. */
const split = (): string => {
  const [id, at] = [sessionId(SPLIT), startOf(SPLIT)];
  const [meta = '', task = '', context = '', prompt = ''] = rolloutStart({ at, id, prompt: 'Café cut in two' });
  const cut = sizeOf(prompt.slice(0, prompt.indexOf('é'))) + 1;
  return [
    filledUpTo(linesOf([meta, task, context]), READ_BOUNDARY_BYTES - cut, secondOf(at, 2)),
    `${prompt}\r\n`,
    linesOf([tokenCount(secondOf(at, 10), { cached: 0, input: 4000, output: 40 }), rolloutEnd(id, secondOf(at, 20))]),
  ].join('');
};

const LONGEST_USE: CodexUsage = { cached: 0, input: 4000, output: 40 };

/**
 * A record as long as one can be, whose two line endings a reader meets apart. The first of them is none of the record.
 * Then one that is longer by a byte, which is left out with the use it tells of.
 */
const longest = (): string => {
  const [id, at] = [sessionId(LONGEST), startOf(LONGEST)];
  const start = linesOf(rolloutStart({ at, id, prompt: 'Two long records' }));
  return [
    filledUpTo(start, READ_BOUNDARY_BYTES - 1, secondOf(at, 4)),
    `${tokenCount(secondOf(at, 10), LONGEST_USE, LONGEST_RECORD_BYTES)}\r\n`,
    `${tokenCount(secondOf(at, 12), { cached: 0, input: 9000, output: 90 }, LONGEST_RECORD_BYTES + 1)}\r\n`,
    linesOf([rolloutEnd(id, secondOf(at, 20))]),
  ].join('');
};

/** Codex tells the use of a summary apart. It counts once, and when a line says that it was the summary. */
const compacted = (): string => {
  const [id, at] = [sessionId(SUMMED_UP), startOf(SUMMED_UP)];
  const told = (second: number) =>
    compaction(id, 'summary', secondOf(at, second), { cached: 100, input: 700, output: 7 });
  const [other = ''] = compaction(id, 'no summary', secondOf(at, 13), { cached: 0, input: 5000, output: 50 });
  const [, confirmation = ''] = compaction(id, 'another one', secondOf(at, 13), PLAIN_USE);
  return linesOf([
    ...rolloutStart({ at, id, prompt: 'Summed up on the way' }),
    tokenCount(secondOf(at, 10), { cached: 0, input: 6000, output: 60 }),
    ...told(11),
    ...told(12),
    other,
    confirmation,
    tokenCount(secondOf(at, 15), { cached: 0, input: 6500, output: 65 }),
    rolloutEnd(id, secondOf(at, 20)),
  ]);
};

const unknownCounts = (): string => {
  const [id, at] = [sessionId(UNCOUNTED), startOf(UNCOUNTED)];
  return linesOf([...rolloutStart({ at, id, prompt: 'Counted nowhere' }), rolloutEnd(id, secondOf(at, 20))]);
};

const partlyCounted = (): string => {
  const [id, at] = [sessionId(CUT_SHORT), startOf(CUT_SHORT)];
  return linesOf([
    ...rolloutStart({ at, id, prompt: 'Counted once' }),
    tokenCount(secondOf(at, 10), { cached: 0, input: 800, output: 8 }),
    rolloutLine(secondOf(at, 12), 'event_msg', {
      info: { total_token_usage: { total_tokens: 900 } },
      type: 'token_count',
    }),
    rolloutEnd(id, secondOf(at, 20)),
  ]);
};

const malformed = (): string => {
  const [start = '', ...rest] = plain(DAMAGED, 'Two lines are damaged');
  return linesOf([
    start,
    '{"timestamp":"2026-07-14T09:09:01.000Z","type":"event_msg","payload":{"type":"token_count","info":{',
    '{"timestamp":"no instant","type":"event_msg","payload":{"type":"token_count"}}',
    '',
    rolloutLine(startOf(DAMAGED), 'made_up_record', { text: 'Synthetic' }),
    ...rest,
  ]);
};

/** What Codex writes from one moment to the next. The file grows, and its time does not always tell. */
const [GROWING_START, GROWING_MIDDLE, GROWING_END] = ((): readonly [string, string, string] => {
  const [id, at] = [sessionId(GROWING), startOf(GROWING)];
  const counted = (second: number, input: number) => tokenCount(secondOf(at, second), { cached: 0, input, output: 1 });
  const last = counted(15, 400);
  const written = last.length - 2;
  return [
    // The last line is whole, and nothing ends it yet.
    `${linesOf([...rolloutStart({ at, id, prompt: 'Still going on' }), counted(10, 100)])}${counted(12, 200)}`,
    `\n${linesOf([counted(14, 300)])}${last.slice(0, written)}`,
    `${last.slice(written)}\n${linesOf([rolloutEnd(id, secondOf(at, 20))])}`,
  ];
})();

const grownBy = (content: string): Fixture['files'] =>
  Object.fromEntries(
    Object.entries(fileOf(GROWING, content)).map(([file, written]) => [file, { ...written, appended: true as const }]),
  );

const HALF_AN_ARCHIVE = compressed(plain(ARCHIVED, 'Whole at last')).slice(0, 100);

/** What Codex has put away is a directory. A file in its place cannot be listed. */
const ARCHIVE_DIRECTORY = '.codex/archived_sessions';

/** Histories of which everything can be read. */
const SOUND: Fixture['files'] = {
  ...fileOf(PLAIN, linesOf(plain(PLAIN, 'Plain'))),
  ...archiveOf(COMPRESSED, compressed(plain(COMPRESSED, 'Compressed', { cached: 0, input: 1300, output: 13 }))),
  // Codex goes on in the rollout when a Session is taken up again. What is left of the archive is older.
  ...fileOf(RIVAL, linesOf(plain(RIVAL, 'Beside its archive'))),
  ...archiveOf(RIVAL, compressed(plain(RIVAL, 'Beside its rollout', { cached: 0, input: 9000, output: 90 }))),
  // The copy that counted more tells of the whole Session, be it the later one or the earlier one.
  ...fileOf(RESUMED, linesOf(plain(RESUMED, 'Taken up again'))),
  ...laterCopy(RESUMED, 'Taken up again', { cached: 400, input: 3000, output: 300 }),
  ...fileOf(FULLER, linesOf(plain(FULLER, 'Full from the start', { cached: 0, input: 5000, output: 50 }))),
  ...laterCopy(FULLER, 'Full from the start', { cached: 0, input: 2000, output: 20 }),
  // Two that counted as much: the later one.
  ...fileOf(EQUAL, linesOf(plain(EQUAL, 'Counted alike', { cached: 0, input: 1000, output: 100 }))),
  ...laterCopy(EQUAL, 'Counted alike', { cached: 0, input: 900, output: 200 }),
  ...fileOf(SPLIT, split()),
  ...fileOf(SUMMED_UP, compacted()),
};

const DAMAGED_AND_MORE: Fixture['files'] = {
  // Codex writes the archive beside the rollout and removes the rollout last.
  ...fileOf(DOUBLED, linesOf(plain(DOUBLED, 'Being compressed'))),
  ...archiveOf(DOUBLED, HALF_AN_ARCHIVE),
  ...fileOf(LONGEST, longest()),
  ...fileOf(UNCOUNTED, unknownCounts()),
  ...fileOf(CUT_SHORT, partlyCounted()),
  ...fileOf(DAMAGED, malformed()),
  ...fileOf(GROWING, GROWING_START),
  ...archiveOf(ARCHIVED, HALF_AN_ARCHIVE),
  ...fileOf(EMPTY, ''),
  [ARCHIVE_DIRECTORY]: { content: 'not a directory' },
};

const GROWN: Fixture['files'] = {
  ...grownBy(GROWING_MIDDLE),
  ...archiveOf(ARCHIVED, compressed(plain(ARCHIVED, 'Whole at last'))),
  // Without what was left out of it. It tells the same.
  ...fileOf(LONGEST, linesOf(plain(LONGEST, 'Two long records', LONGEST_USE))),
};

/** Written while nobody was allowed to look. */
const WHILE_DISABLED: Fixture['files'] = {
  ...grownBy(GROWING_END),
  ...fileOf(NEWCOMER, linesOf(plain(NEWCOMER, 'New meanwhile'))),
};

const NAMES: ReadonlyMap<JsonValue, string> = new Map([
  [sessionId(PLAIN), 'plain'],
  [sessionId(DOUBLED), 'doubled'],
  [sessionId(RESUMED), 'resumed'],
  [sessionId(SPLIT), 'split'],
  [sessionId(LONGEST), 'longest'],
  [sessionId(SUMMED_UP), 'summed up'],
  [sessionId(UNCOUNTED), 'uncounted'],
  [sessionId(CUT_SHORT), 'cut short'],
  [sessionId(DAMAGED), 'damaged'],
  [sessionId(GROWING), 'growing'],
  [sessionId(ARCHIVED), 'archived'],
  [sessionId(EMPTY), 'empty'],
  [sessionId(COMPRESSED), 'compressed'],
  [sessionId(RIVAL), 'rival'],
  [sessionId(FULLER), 'fuller'],
  [sessionId(EQUAL), 'equal'],
  [sessionId(NEWCOMER), 'newcomer'],
]);
const nameOf = (session: JsonValue): JsonValue => NAMES.get(session) ?? session;

const MEASURES = ['tokIn', 'tokCr', 'tokOut', 'costKnown', 'usageUnavailable', 'partial'];
/** Input that was cached is told apart from input that was not. */
const measured = (session: string, [tokIn, tokCr, tokOut]: readonly [number, number, number], more: Row = {}): Row => ({
  costKnown: true,
  partial: false,
  session,
  tokCr,
  tokIn,
  tokOut,
  usageUnavailable: false,
  ...more,
});

const SESSIONS = [
  measured('plain', [600, 400, 100]),
  measured('doubled', [600, 400, 100]),
  measured('split', [4000, 0, 40]),
  measured('longest', [4000, 0, 40]),
  // All that was counted, and the summary once, which Codex counts apart.
  measured('summed up', [7100, 100, 72]),
  measured('uncounted', [0, 0, 0], { usageUnavailable: true }),
  measured('cut short', [800, 0, 8]),
  measured('damaged', [600, 400, 100]),
  measured('growing', [200, 0, 1], { partial: true }),
  measured('compressed', [1300, 0, 13]),
  measured('rival', [600, 400, 100]),
  measured('fuller', [5000, 0, 50]),
  // The second rollout goes on from the count of the first.
  measured('resumed', [2600, 400, 300]),
  measured('equal', [900, 0, 200]),
];

const read = (sessions: number, outcome = 'warning'): Row => ({
  availability: 'detected',
  outcome,
  reason: 'none',
  sessions,
});
const COLLECTIONS = ['sound', 'first', 'unchanged', 'grown', 'disabled', 'enabled-again'];
const POLICY = '<home>/.config/ai-usage/config.json';

/** What each collection stored of one Session, where it stored it. */
const measuredIn = (observation: Observation, name: string, measures: readonly string[]): Row =>
  Object.fromEntries(
    COLLECTIONS.flatMap((action) => {
      const session = storedSessions(observation, action, nameOf).find((stored) => stored.session === name);
      return session === undefined ? [] : [[action, pick(session, measures)]];
    }),
  );

export const collectionCodexHistories: Scenario = {
  cases: [
    ...sharedCases('collection.codex-histories', {
      files: [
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
      expected: SESSIONS,
      id: 'collection.codex-histories/each-answer-counts-once',
      project: (observation) =>
        storedSessions(observation, 'first', nameOf).map((session) => pick(session, ['session', ...MEASURES])),
    },
    {
      // The letter that the reader met in two parts is one letter.
      expected: 'Café cut in two',
      id: 'collection.codex-histories/record-across-two-reads',
      project: (observation) =>
        storedSessions(observation, 'sound', nameOf).find(({ session }) => session === 'split')?.name ?? null,
    },
    {
      expected: {
        absent: { availability: 'not-detected', outcome: 'not-run', reason: 'input-missing', sessions: '<absent>' },
        disabled: { availability: 'detected', outcome: 'not-run', reason: 'policy-disabled', sessions: '<absent>' },
        'enabled-again': read(16),
        first: read(14),
        grown: read(15),
        sound: read(8, 'success'),
        unchanged: read(14),
      },
      id: 'collection.codex-histories/source-states',
      project: (observation) =>
        Object.fromEntries(
          ['absent', ...COLLECTIONS].map((action) => [action, sourceStateIn(observation, action, SOURCE)]),
        ),
    },
    {
      // Each with how many it stands for. The two damaged lines, and for a while the one that is being written.
      expected: {
        'enabled-again': [
          'unlistedHistoryDirectory: no number',
          'malformedHistoryLine: 2',
          'metricValidation: 1',
          'unrecognizedRecordType: 1',
        ],
        first: [
          'unreadableHistoryFile: 1',
          'unlistedHistoryDirectory: no number',
          'malformedHistoryLine: 2',
          'oversizedHistoryLine: 1',
          'metricValidation: 1',
          'unrecognizedRecordType: 1',
        ],
        grown: [
          'unlistedHistoryDirectory: no number',
          'malformedHistoryLine: 3',
          'metricValidation: 1',
          'unrecognizedRecordType: 1',
        ],
        sound: [],
      },
      id: 'collection.codex-histories/what-was-left-out-is-said',
      project: (observation) =>
        Object.fromEntries(
          ['sound', 'first', 'grown', 'enabled-again'].map((action) => [
            action,
            warningsIn(observation, action, SOURCE),
          ]),
        ),
    },
    {
      // The same facts extend the term of the revision that tells them, and write no other and no public file.
      expected: {
        files: [],
        published: 1,
        report: 'the same',
        revision: 'the same',
        sessions: 'the same',
        term: 'later',
      },
      id: 'collection.codex-histories/unchanged-histories-write-nothing',
      project: (observation) => changedBetween(observation, ['first', 'unchanged']),
    },
    {
      // A whole line counts before anything ends it, and half a line does not. What was written while the source was
      // disabled is read once it is enabled again.
      expected: {
        disabled: { partial: true, tokIn: 300 },
        'enabled-again': { partial: false, tokIn: 400 },
        first: { partial: true, tokIn: 200 },
        grown: { partial: true, tokIn: 300 },
        unchanged: { partial: true, tokIn: 200 },
      },
      id: 'collection.codex-histories/growing-rollout',
      project: (observation) => measuredIn(observation, 'growing', ['partial', 'tokIn']),
    },
    {
      expected: { 'enabled-again': { tokIn: 600 } },
      id: 'collection.codex-histories/new-while-disabled',
      project: (observation) => measuredIn(observation, 'newcomer', ['tokIn']),
    },
    {
      // Nobody could read the archive at first. Whole, it is read as the rollout was.
      expected: { disabled: { tokIn: 600 }, 'enabled-again': { tokIn: 600 }, grown: { tokIn: 600 } },
      id: 'collection.codex-histories/archive-that-becomes-whole',
      project: (observation) => measuredIn(observation, 'archived', ['tokIn']),
    },
    {
      // A disabled source keeps what was read of it.
      expected: { disabled: 15, 'enabled-again': 16, first: 14, grown: 15, sound: 8, unchanged: 14 },
      id: 'collection.codex-histories/served-sessions',
      project: (observation) =>
        Object.fromEntries(COLLECTIONS.map((action) => [action, servedIn(observation, action)?.row_count ?? null])),
    },
    {
      expected: [
        { session: 'plain', tokIn: 600 },
        { session: 'doubled', tokIn: 600 },
        { session: 'split', tokIn: 4000 },
        { session: 'longest', tokIn: 4000 },
        { session: 'summed up', tokIn: 7100 },
        { session: 'uncounted', tokIn: 0 },
        { session: 'cut short', tokIn: 800 },
        { session: 'damaged', tokIn: 600 },
        { session: 'growing', tokIn: 400 },
        { session: 'archived', tokIn: 600 },
        { session: 'compressed', tokIn: 1300 },
        { session: 'rival', tokIn: 600 },
        { session: 'fuller', tokIn: 5000 },
        { session: 'newcomer', tokIn: 600 },
        { session: 'resumed', tokIn: 2600 },
        { session: 'equal', tokIn: 900 },
      ],
      id: 'collection.codex-histories/report',
      project: (observation) => reportedSessions(observation, 'report', ['tokIn'], nameOf),
    },
  ],
  collects: [`collection.source/${SOURCE}`],
  fixture: { files: machineFiles, id: 'collection.codex-histories', tools: {}, version: 1 },
  id: 'collection.codex-histories',
  perform: async ({ play, write }) => {
    await play('absent', collecting(1, 'codex'), pass(0));
    await write(SOUND);
    await play('sound', collecting(2, 'codex'), pass(1));
    await write(DAMAGED_AND_MORE);
    await play('first', collecting(3, 'codex'), pass(2));
    await play('unchanged', collecting(4, 'codex'), pass(3));
    await write(GROWN);
    await play('grown', collecting(5, 'codex'), pass(4));
    await play('disable', allowing(6, SOURCE, false), pass(5));
    await write(WHILE_DISABLED);
    await play('disabled', collecting(7, 'codex'), pass(6));
    await play('enable', allowing(8, SOURCE, true), pass(7));
    await play('enabled-again', collecting(9, 'codex'), pass(8));
    await play('report', { arguments: ['report', '--stored', '--json'], kind: 'cli' }, pass(8));
  },
};
