import type { JsonValue } from '../digest';
import { recordOf } from '../replay/action';
import type { Scenario } from '../replay/replay';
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
const OVERSIZED = 5;
const SUMMED_UP = 6;
const UNCOUNTED = 7;
const CUT_SHORT = 8;
const DAMAGED = 9;
const GROWING = 10;
const ARCHIVED = 11;
const EMPTY = 12;

const sessionId = (number: number): string => `50000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const startOf = (minute: number): string => `2026-07-14T09:${String(minute).padStart(2, '0')}:00.000Z`;

/** One Session of one answer, each in a minute of its own. */
const plain = (number: number, prompt: string, usage = { cached: 400, input: 1000, output: 100 }): string[] => {
  const [id, at] = [sessionId(number), startOf(number)];
  return [...rolloutStart({ at, id, prompt }), tokenCount(secondOf(at, 10), usage), rolloutEnd(id, secondOf(at, 20))];
};

/** The rollout of a Session, last written in `minute`. `suffix` tells that it is an archive. */
const fileOf = (number: number, content: string, suffix = '', minute = number + 1) =>
  rolloutFile(`${rolloutPath(startOf(number), sessionId(number))}${suffix}`, content, startOf(minute));

const READ_CHUNK_BYTES = 64 * 1024;
const LONGEST_RECORD_BYTES = 32 * 1024 * 1024;

/** A record that a reader of 64 KiB at a time meets in two parts, cut inside a letter of two bytes. */
const split = (): string => {
  const [id, at] = [sessionId(SPLIT), startOf(SPLIT)];
  const [meta = '', task = '', context = '', prompt = ''] = rolloutStart({ at, id, prompt: 'Café cut in two' });
  const before = linesOf([meta, task, context]);
  const cut = Buffer.byteLength(prompt.slice(0, prompt.indexOf('é')), 'utf8') + 1;
  const filler = (text: string) => rolloutLine(secondOf(at, 2), 'response_item', { text, type: 'reasoning' });
  const missing = READ_CHUNK_BYTES - Buffer.byteLength(`${before}${filler('')}\n`, 'utf8') - cut;
  return `${before}${filler('x'.repeat(missing))}\n${prompt}\r\n${linesOf([
    tokenCount(secondOf(at, 10), { cached: 0, input: 4000, output: 40 }),
    rolloutEnd(id, secondOf(at, 20)),
  ])}`;
};

const oversized = (): string => {
  const [start = '', ...rest] = plain(OVERSIZED, 'Pasted a large picture');
  return linesOf([
    start,
    rolloutLine(startOf(OVERSIZED), 'response_item', { image: 'A'.repeat(LONGEST_RECORD_BYTES) }),
    ...rest,
  ]);
};

const compacted = (): string => {
  const [id, at] = [sessionId(SUMMED_UP), startOf(SUMMED_UP)];
  return linesOf([
    ...rolloutStart({ at, id, prompt: 'Summed up on the way' }),
    tokenCount(secondOf(at, 10), { cached: 0, input: 6000, output: 60 }),
    ...compaction(id, [secondOf(at, 11), secondOf(at, 12)], { cached: 100, input: 700, output: 7 }),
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

/** The same Session taken up again in another file, which goes on counting. */
const resumed = () => {
  const [id, at] = [sessionId(RESUMED), '2026-07-14T19:00:00.000Z'];
  const content = linesOf([
    ...rolloutStart({ at, id, prompt: 'Taken up again' }),
    tokenCount(secondOf(at, 10), { cached: 400, input: 3000, output: 300 }),
    rolloutEnd(id, secondOf(at, 20)),
  ]);
  return rolloutFile(rolloutPath(at, id), content, secondOf(at, 30));
};

/** Written until the middle of its last line, as when Codex is still at work. */
const [GROWING_START, GROWING_TAIL, GROWING_LINE] = ((): readonly [string, string, string] => {
  const [id, at] = [sessionId(GROWING), startOf(GROWING)];
  const start = linesOf([
    ...rolloutStart({ at, id, prompt: 'Still going on' }),
    tokenCount(secondOf(at, 10), { cached: 0, input: 100, output: 1 }),
  ]);
  const line = tokenCount(secondOf(at, 15), { cached: 0, input: 300, output: 3 });
  return [
    start,
    `${line.slice(line.length / 2)}\n${rolloutEnd(id, secondOf(at, 20))}\n`,
    line.slice(0, line.length / 2),
  ];
})();

const NOT_AN_ARCHIVE = 'half an archive';

/** What Codex has put away is a directory. A file in its place cannot be listed. */
const ARCHIVE_DIRECTORY = '.codex/archived_sessions';

const HISTORIES = {
  ...fileOf(PLAIN, linesOf(plain(PLAIN, 'Plain'))),
  // Codex writes the archive beside the rollout and removes the rollout last.
  ...fileOf(DOUBLED, linesOf(plain(DOUBLED, 'Being compressed'))),
  ...fileOf(DOUBLED, NOT_AN_ARCHIVE, '.zst'),
  ...fileOf(RESUMED, linesOf(plain(RESUMED, 'Taken up again'))),
  ...resumed(),
  ...fileOf(SPLIT, split()),
  ...fileOf(OVERSIZED, oversized()),
  ...fileOf(SUMMED_UP, compacted()),
  ...fileOf(UNCOUNTED, unknownCounts()),
  ...fileOf(CUT_SHORT, partlyCounted()),
  ...fileOf(DAMAGED, malformed()),
  ...fileOf(GROWING, `${GROWING_START}${GROWING_LINE}`),
  ...fileOf(ARCHIVED, NOT_AN_ARCHIVE, '.zst'),
  ...fileOf(EMPTY, ''),
  [ARCHIVE_DIRECTORY]: { content: 'not a directory' },
};

const NAMES: ReadonlyMap<JsonValue, string> = new Map([
  [sessionId(PLAIN), 'plain'],
  [sessionId(DOUBLED), 'doubled'],
  [sessionId(RESUMED), 'resumed'],
  [sessionId(SPLIT), 'split'],
  [sessionId(OVERSIZED), 'oversized'],
  [sessionId(SUMMED_UP), 'summed up'],
  [sessionId(UNCOUNTED), 'uncounted'],
  [sessionId(CUT_SHORT), 'cut short'],
  [sessionId(DAMAGED), 'damaged'],
  [sessionId(GROWING), 'growing'],
  [sessionId(ARCHIVED), 'archived'],
  [sessionId(EMPTY), 'empty'],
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
  measured('oversized', [600, 400, 100]),
  // All that was counted, and the summary, which Codex counts apart.
  measured('summed up', [7100, 100, 72]),
  measured('uncounted', [0, 0, 0], { usageUnavailable: true }),
  measured('cut short', [800, 0, 8]),
  measured('damaged', [600, 400, 100]),
  measured('growing', [100, 0, 1], { partial: true }),
  // The second rollout goes on from the count of the first.
  measured('resumed', [2600, 400, 300]),
];

const read = (sessions: number): Row => ({ availability: 'detected', outcome: 'warning', reason: 'none', sessions });
const COLLECTIONS = ['first', 'unchanged', 'grown', 'disabled', 'enabled-again'];
const POLICY = '<home>/.config/ai-usage/config.json';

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
        storedSessions(observation, 'first', nameOf).find(({ session }) => session === 'split')?.name ?? null,
    },
    {
      expected: {
        absent: { availability: 'not-detected', outcome: 'not-run', reason: 'input-missing', sessions: null },
        disabled: { availability: 'detected', outcome: 'not-run', reason: 'policy-disabled', sessions: null },
        'enabled-again': read(11),
        first: read(10),
        grown: read(11),
        unchanged: read(10),
      },
      id: 'collection.codex-histories/source-states',
      project: (observation) =>
        Object.fromEntries(
          ['absent', ...COLLECTIONS].map((action) => [action, sourceStateIn(observation, action, SOURCE)]),
        ),
    },
    {
      // An archive nobody can read is said once, and no longer when it can be read.
      expected: {
        first: [
          'malformedHistoryLine',
          'metricValidation',
          'oversizedHistoryLine',
          'unlistedHistoryDirectory',
          'unreadableHistoryFile',
          'unrecognizedRecordType',
        ],
        grown: [
          'malformedHistoryLine',
          'metricValidation',
          'oversizedHistoryLine',
          'unlistedHistoryDirectory',
          'unrecognizedRecordType',
        ],
      },
      id: 'collection.codex-histories/what-was-left-out-is-said',
      project: (observation) => ({
        first: warningsIn(observation, 'first', SOURCE),
        grown: warningsIn(observation, 'grown', SOURCE),
      }),
    },
    {
      // The same facts extend the term of the revision that tells them, and write no other and no file.
      expected: { files: [], published: 1, revision: 'the same', sessions: 'the same', term: 'later' },
      id: 'collection.codex-histories/unchanged-histories-write-nothing',
      project: (observation) => ({
        ...changedBetween(observation, ['first', 'unchanged']),
        files: recordOf(observation, 'unchanged')
          .files.map(({ path }) => path)
          .filter((path) => !path.startsWith('<logs>')),
      }),
    },
    {
      // Half a line is no count. Once whole it is read, and the Session is no longer going on.
      expected: [
        { partial: true, tokIn: 100 },
        { partial: true, tokIn: 100 },
        { partial: false, tokIn: 300 },
        { partial: false, tokIn: 300 },
        { partial: false, tokIn: 300 },
      ],
      id: 'collection.codex-histories/growing-rollout',
      project: (observation) =>
        COLLECTIONS.flatMap((action) =>
          storedSessions(observation, action, nameOf)
            .filter(({ session }) => session === 'growing')
            .map((session) => pick(session, ['partial', 'tokIn'])),
        ),
    },
    {
      // A disabled source keeps what was read of it.
      expected: { disabled: 11, 'enabled-again': 11, first: 10, grown: 11, unchanged: 10 },
      id: 'collection.codex-histories/served-sessions',
      project: (observation) =>
        Object.fromEntries(COLLECTIONS.map((action) => [action, servedIn(observation, action)?.row_count ?? null])),
    },
    {
      expected: [
        { session: 'plain', tokIn: 600 },
        { session: 'doubled', tokIn: 600 },
        { session: 'split', tokIn: 4000 },
        { session: 'oversized', tokIn: 600 },
        { session: 'summed up', tokIn: 7100 },
        { session: 'uncounted', tokIn: 0 },
        { session: 'cut short', tokIn: 800 },
        { session: 'damaged', tokIn: 600 },
        { session: 'growing', tokIn: 300 },
        { session: 'archived', tokIn: 600 },
        { session: 'resumed', tokIn: 2600 },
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
    await write(HISTORIES);
    await play('first', collecting(2, 'codex'), pass(1));
    await play('unchanged', collecting(3, 'codex'), pass(2));
    await write({
      ...fileOf(GROWING, `${GROWING_START}${GROWING_LINE}${GROWING_TAIL}`, '', 40),
      ...fileOf(ARCHIVED, linesOf(plain(ARCHIVED, 'Whole at last'))),
    });
    await play('grown', collecting(4, 'codex'), pass(3));
    await play('disable', allowing(5, SOURCE, false), pass(4));
    await play('disabled', collecting(6, 'codex'), pass(5));
    await play('enable', allowing(7, SOURCE, true), pass(6));
    await play('enabled-again', collecting(8, 'codex'), pass(7));
    await play('report', { arguments: ['report', '--stored', '--json'], kind: 'cli' }, pass(7));
  },
};
