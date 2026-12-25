import type { JsonValue } from '../digest';
import type { Fixture } from '../sandbox/fixture';

/** The registry in which Claude Desktop keeps what it knows of its Sessions, as each look of one scenario finds it. */
export const REGISTRY = '.config/Claude/claude-code-sessions';

/** A minute of the day before, as Desktop writes it. No date of the registry is a whole second. */
export const at = (minute: number): number => Date.UTC(2026, 6, 14, 9, minute, 7, 123);
export const day = (minute: number): string => new Date(at(minute)).toISOString();

/** The Sessions of Claude Code behind some of Desktop. Only the second one has a title of its own. */
export const CLAUDE = '60000000-0000-4000-8000-000000000001';
export const TITLED = '60000000-0000-4000-8000-000000000002';
export const COUNTED = '70000000-0000-4000-8000-000000000003';
/** What a suggestion would be started with. */
export const PROMPT = 'Never stored';

type Members = Readonly<Record<string, JsonValue>>;

/** What every record of a Session says. */
export const session = (name: string, members: Members = {}): Members => ({
  cliSessionId: `cli-${name}`,
  createdAt: at(0),
  cwd: '/work/repository',
  isArchived: false,
  lastActivityAt: at(10),
  sessionId: `local_${name}`,
  title: `About ${name}`,
  ...members,
});

interface Turn {
  readonly detail: string;
  readonly id?: string;
  readonly needs?: string;
  readonly status: 'blocked' | 'completed' | 'review_ready' | 'thinking';
}

const turn = ({ detail, id, needs = '', status }: Turn): Members => ({
  postTurnSummary: {
    needs_action: needs,
    status_category: status,
    status_detail: detail,
    ...(id === undefined ? {} : { summarizes_uuid: id }),
  },
});

const written = (members: Members | string, modifiedAt: string, place: string): Fixture['files'] => ({
  [`${REGISTRY}/${place}`]: {
    content: typeof members === 'string' ? members : JSON.stringify(members),
    modifiedAt,
  },
});
export const file = (members: Members, minute: number, directory = 'account/organization'): Fixture['files'] =>
  written(members, day(minute), `${directory}/${members.sessionId}.json`);

/** When the notes on the work of another Session were written, in the order of the file. One more than are kept. */
const NOTE_MINUTES = [5, 13, 0, 0, ...Array.from({ length: 17 }, (_, index) => index + 20)];
/** Of the two oldest ones, which are of the same instant, the first one is left out. */
export const OLDEST_NOTE = 2;
export const NOTES = NOTE_MINUTES.map(
  (minute, index): Members => ({
    at: day(minute),
    report: `Note ${index}`,
    sessionId: 'local_child',
    title: 'About child',
  }),
);

const ASKING: Members = {
  backgroundTaskSuggestions: [
    { createdAt: at(4), expiresAt: at(400), id: 'task-1', prompt: PROMPT, title: 'Rake', tldr: 'The leaves' },
    { id: 'task-2', title: 'Sow' },
  ],
  branch: 'feat/total',
  completedTurns: 3,
  effort: 'high',
  interruptedAwaitingPerson: null,
  lastAssistantUuid: 'turn-1',
  lastTurnReport: 'Changed the total.',
  latestUserFrameAt: at(8),
  model: 'claude-opus-4-6',
  originCwd: '/work',
  priorCliSessionIds: ['cli-before'],
  prs: [
    {
      baseRef: 'main',
      branch: 'feat/total',
      host: 'github.com',
      own: true,
      prNumber: 42,
      repo: 'synthetic/repository',
      state: 'OPEN',
      url: 'https://github.com/synthetic/repository/pull/42',
    },
    { host: 'github.com', prNumber: 43, repo: 'synthetic/other', state: 'MERGED' },
  ],
  resolvedBackgroundTaskSuggestions: { done: 'started_notified', 9: 'dismissed', 10: 'dismissed' },
  sideSessionNotes: NOTES.map((note, index) => ({ ...note, at: at(NOTE_MINUTES[index] ?? 0), batch: 1 })),
  sourceBranch: 'main',
  titleSource: 'auto',
  turnWrapUp: { description: 'Two totals are possible.' },
  worktreePath: '/work/.trees/total',
  writtenBranches: ['feat/total', 'feat/sum'],
};

/** A character that JavaScript does not take for a blank, and one that it does. Other languages say the opposite. */
export const NO_BLANK = '\u{85}';
const BLANK = '\u{feff}';

/** As many bytes as a file may have. */
const LARGEST_FILE = 256 * 1024;

/** Shapes that a Session of Desktop may have as well. */
const UNUSUAL = JSON.stringify(
  session('hand', {
    backgroundTaskSuggestions: [{ createdAt: '2026-07-14T11:00:00+02:00', id: 'task-3', title: 'Reap' }],
    // Milliseconds, as every number is.
    createdAt: 1_700_000_000,
    lastActivityAt: '2026-02-30T09:00:00.000Z',
    latestUserFrameAt: at(5) + 0.9,
    prs: [43, 42].map((prNumber) => ({ host: 'github.com', prNumber, repo: 'synthetic/other', state: 'MERGED' })),
    title: 'Before\0after',
    titleSource: 'user',
    // Half of a letter, in a member that nobody reads.
    windowTitle: '\ud83d',
  }),
);
/** As no program of JavaScript writes it: with a member twice, a count that ends in `.0` and a number after a word. */
const BY_HAND = [
  '{"cwd":"/work/elsewhere"',
  '"completedTurns":3.0',
  '"resolvedBackgroundTaskSuggestions":{"done":"dismissed","9":"dismissed"}',
  UNUSUAL.slice(1),
].join(',');

/**
 * Half a turn, a number that is not exact any more, a date before all dates, and words that nobody knows. The last of its
 * branches is none, and would not be kept.
 */
const COUNTS: Members = {
  cliSessionId: COUNTED,
  completedTurns: 1.75,
  interruptedAwaitingPerson: {},
  latestUserFrameAt: -1,
  prs: [{ host: 'github.com', prNumber: 9_007_199_254_740_994, repo: 'synthetic/repository', state: 'OPEN' }],
  resolvedBackgroundTaskSuggestions: { 'task-4': 'later' },
  writtenBranches: [...Array.from({ length: 64 }, (_, index) => `branch-${index}`), 7],
  ...turn({ detail: 'x', status: 'thinking' }),
};

export const FIRST: Fixture['files'] = {
  ...written(
    // With the mark that some editors put at the beginning, which is three bytes long.
    `\u{feff}${BY_HAND.padEnd(LARGEST_FILE - 3)}`,
    day(9),
    'account/organization/local_hand.json',
  ),
  ...file(
    session('asking', {
      ...ASKING,
      ...turn({ detail: 'Waits.', id: 'turn-1', needs: 'Which total is right?', status: 'blocked' }),
    }),
    10,
  ),
  ...file(
    session('child', {
      spawnedFrom: { sessionId: 'local_asking', sideSession: true, taskId: 'task-0', title: 'About asking' },
      titleSource: 'tool',
      ...turn({ detail: 'Prêt 👋', needs: NO_BLANK, status: 'review_ready' }),
    }),
    11,
  ),
  // The person wrote at the very moment of the turn.
  ...file(
    session('named', {
      cliSessionId: CLAUDE,
      latestUserFrameAt: at(10),
      title: `${BLANK} The parser\n`,
      ...turn({ detail: 'Reads it.', id: 'turn-a', status: 'blocked' }),
    }),
    12,
    'account/second',
  ),
  // Its texts and lists are longer than what is kept of them, but the name of its branch is just as long as one may be.
  ...file(
    session('long', {
      branch: 'é'.repeat(256),
      isArchived: true,
      lastTurnReport: 'r'.repeat(1001),
      title: `${'é'.repeat(255)}😀`,
      resolvedBackgroundTaskSuggestions: Object.fromEntries(
        Array.from({ length: 65 }, (_, index) => [`task-${165 - index}`, 'dismissed']),
      ),
      backgroundTaskSuggestions: Array.from({ length: 65 }, (_, index) => ({ id: `open-${index}`, title: 'Weed' })),
      writtenBranches: Array.from({ length: 65 }, (_, index) => `branch-${index}`),
      ...turn({ detail: 'd'.repeat(513), needs: BLANK, status: 'completed' }),
    }),
    13,
  ),
  // Five of its members have another shape. A name that is too long is one, since half of it would name another branch.
  ...file(
    session('odd', {
      branch: 'b'.repeat(257),
      effort: 7,
      model: {},
      completedTurns: -1,
      backgroundTaskSuggestions: [{ id: 'task-6', prompt: PROMPT, title: 'Dig' }],
      prs: 'none',
      ...turn({ detail: 'x', status: 'blocked' }),
    }),
    14,
  ),
  ...file(session('counts', COUNTS), 14),
  ...file(
    session('titled', {
      cliSessionId: TITLED,
      title: 'Not used',
      ...turn({ detail: 'Sows.', id: 'turn-x', status: 'blocked' }),
    }),
    14,
    'second-account/organization',
  ),
  ...file(session('nameless', { cwd: ' ' }), 15),
  // The whole record is refused for the title of its suggestion.
  ...file(session('untitled', { backgroundTaskSuggestions: [{ id: 'task-5', prompt: PROMPT, title: ' ' }] }), 15),
  ...written(`{"prompt":"${PROMPT}","sessionId":`, day(16), 'account/organization/local_cut.json'),
  // It has no more letters than a file may have bytes, but one of them takes two.
  ...written(
    JSON.stringify(session('large', { title: 'é' })).padEnd(LARGEST_FILE),
    day(17),
    'account/organization/local_large.json',
  ),
  // A byte that is no letter.
  [`${REGISTRY}/account/organization/local_bytes.json`]: {
    content: Buffer.from('{"title":"\u{ff}"}', 'latin1').toString('base64'),
    encoding: 'base64',
    modifiedAt: day(17),
  },
  // Desktop keeps other files there, and none of them is a Session.
  ...written(session('elsewhere'), day(18), 'account/organization/notes.json'),
  ...written(session('elsewhere'), day(18), 'account/organization/deleted_local_elsewhere.json'),
  ...written(session('elsewhere'), day(18), 'account/organization/local_elsewhere.json.tmp'),
  ...written(session('elsewhere'), day(18), 'account/local_elsewhere.json'),
  ...written(session('elsewhere'), day(18), 'account/organization/deeper/local_elsewhere.json'),
};

export const SECOND: Fixture['files'] = {
  ...file(
    session('asking', {
      ...ASKING,
      completedTurns: 4,
      lastActivityAt: at(30),
      latestUserFrameAt: at(25),
      ...turn({ detail: 'Took the first one.', id: 'turn-2', status: 'completed' }),
    }),
    30,
  ),
  // The person wrote once this turn was over. That answers it, and not the one before.
  ...file(
    session('named', {
      cliSessionId: CLAUDE,
      lastActivityAt: at(31),
      latestUserFrameAt: at(33),
      title: 'The other parser',
      ...turn({ detail: 'Wrote it.', id: 'turn-b', status: 'completed' }),
    }),
    33,
    'account/second',
  ),
  // The person wrote at the very moment of this turn. That answers the one before.
  ...file(
    session('titled', {
      cliSessionId: TITLED,
      lastActivityAt: at(34),
      latestUserFrameAt: at(34),
      title: 'Not used',
      ...turn({ detail: 'Sowed.', id: 'turn-y', status: 'completed' }),
    }),
    34,
    'second-account/organization',
  ),
  // One of its members has another shape now. What is no longer read of it is not kept, but its turn is.
  ...file(session('long', { effort: 7 }), 32),
  // Only a letter of its title is another one. The file has the place, the size and the date from before.
  ...file(session('counts', { ...COUNTS, title: 'About Counts' }), 14),
  // It says nothing of its last turn any more.
  ...file(session('child', { lastActivityAt: at(33) }), 33),
};

/** The person wrote again, and the Session did not answer yet. */
export const WHILE_DISABLED: Fixture['files'] = {
  ...file(
    session('asking', {
      ...ASKING,
      completedTurns: 4,
      lastActivityAt: at(30),
      latestUserFrameAt: at(45),
      ...turn({ detail: 'Took the first one.', id: 'turn-2', status: 'completed' }),
    }),
    45,
  ),
  ...file(session('new', turn({ detail: 'Done.', status: 'completed' })), 40),
  ...file(session('nameless'), 42),
  // One Session in two places. The one that is read last counts, whatever its date.
  ...file(session('twice', { title: 'Here' }), 41),
  ...file(session('twice', { title: 'There' }), 40, 'account/second'),
};

/** Its notes are no more than are kept. */
const UNCUT: Members = { ...ASKING, sideSessionNotes: [] };

/** Nothing in these files is left out, and none of their Sessions is new. */
export const WHOLE: Fixture['files'] = {
  // The same turn in other words and with another end, after another message of the person.
  ...file(
    session('asking', {
      ...UNCUT,
      lastActivityAt: at(50),
      latestUserFrameAt: at(55),
      ...turn({ detail: 'Took the second one.', id: 'turn-2', status: 'review_ready' }),
    }),
    56,
  ),
  // It asks again for its first turn. The person had written only after the second one, which that answers.
  ...file(
    session('titled', {
      cliSessionId: TITLED,
      lastActivityAt: at(52),
      latestUserFrameAt: at(51),
      title: 'Not used',
      ...turn({ detail: 'Sows.', id: 'turn-x', status: 'blocked' }),
    }),
    52,
  ),
  // It was only written again.
  ...file(session('child', { lastActivityAt: at(33) }), 52),
  // Claude Code goes on under another identity, and the file is in another place. It has the date from before.
  ...file(
    session('named', { cliSessionId: 'cli-moved', priorCliSessionIds: ['cli-old', CLAUDE], title: 'The last parser' }),
    33,
    'account/third',
  ),
};

/** The Session asks again for its first turn. */
export const TURN_BACK: Fixture['files'] = file(
  session('asking', {
    ...UNCUT,
    lastActivityAt: at(60),
    latestUserFrameAt: at(55),
    ...turn({ detail: 'Waits again.', id: 'turn-1', needs: 'Which total, then?', status: 'blocked' }),
  }),
  60,
);

/** As many as are looked at, in two directories. The last one is a Session, and one is a directory. */
export const MOST_FILES = 2000;
export const MOST: Fixture['files'] = Object.assign(
  written('no Session', day(50), 'account/organization/local_directory.json/notes.txt'),
  // A title that is blank names nobody, though this Session of Claude Code was active last here.
  file(session('a', { cliSessionId: CLAUDE, lastActivityAt: at(70), title: ' ' }), 50, 'account/second'),
  ...Array.from({ length: MOST_FILES - 2 }, (_, index) =>
    written(
      '[]',
      day(50),
      `account/${index < MOST_FILES / 2 ? 'organization' : 'second'}/local_${String(index).padStart(4, '0')}.json`,
    ),
  ),
);

/** One more, which nobody looks at. It is the last one for a reader, but not in the order of the bytes. */
export const ONE_MORE = file(session('Z'), 50, 'account/second');
