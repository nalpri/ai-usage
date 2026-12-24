import type { JsonValue } from '../digest';
import { valueAt } from '../replay/action';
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
import { pick, type Row, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { machineFiles, UNPRICED_MODEL } from './synthetic';
import {
  type ClaudeUsage,
  claudeAnswer,
  claudeFile,
  claudeLaunch,
  claudeLines,
  claudeRequest,
  claudeSidecar,
  claudeSkill,
  openedAndClosed,
  paddedTo,
} from './synthetic-claude';

const SOURCE = 'claude.sessions';

const ORIGIN = 1;
const FORK = 2;
const RESUMED = 3;
const PARENT = 4;
const DAMAGED = 5;
const GROWING = 6;
const EMPTIED = 7;
const FORGOTTEN = 8;
const EMPTY = 9;
const LONGEST = 10;
const CUT_SHORT = 11;

const CHILD = 'agent-child';
/** Named by the result of its launch, and by no transcript. */
const LOST_CHILD = 'agent-lost';
/** Named by the file beside its transcript alone: the result of its launch does not say who did the work. */
const LISTED_CHILD = 'agent-listed';

const LONGEST_RECORD_BYTES = 32 * 1024 * 1024;

const sessionId = (number: number): string => `60000000-0000-4000-8000-${String(number).padStart(12, '0')}`;

/** Each Session has an hour of its own, and each of its records a minute. */
const at = (session: number, minute: number): string =>
  `2026-07-14T${String(session).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`;

const pass = (number: number): string => `2026-07-15T10:${String(number * 5).padStart(2, '0')}:00.000Z`;

const call = (session: number, minute: number, usage: ClaudeUsage, model?: string) => ({
  at: at(session, minute),
  id: `${session}-${minute}`,
  usage,
  ...(model === undefined ? {} : { model }),
});

const request = (session: number, text: string, minute = 0) =>
  claudeRequest(sessionId(session), at(session, minute), text);

const answer = (session: number, minute: number, input: number) =>
  claudeAnswer(sessionId(session), call(session, minute, { input, output: input / 10 }));

/** An answer told by two lines while it grew, one of a model without a price, and the use of a skill. */
const originRecords = (session: string) => [
  claudeRequest(session, at(ORIGIN, 0), 'Two calls'),
  claudeAnswer(session, call(ORIGIN, 1, { cacheRead: 50, cacheWrite: 20, input: 1000, output: 1 })),
  claudeAnswer(session, call(ORIGIN, 1, { cacheRead: 50, cacheWrite: 20, input: 1000, output: 100 })),
  claudeAnswer(session, call(ORIGIN, 2, { input: 200, output: 20 }, UNPRICED_MODEL)),
  ...claudeSkill(session, call(ORIGIN, 3, { input: 5, output: 1 }), 'synthetic-skill'),
];

const ownWork = (session: number, input: number) => [request(session, 'Work of its own', 5), answer(session, 6, input)];

/** Everything a transcript can hold beside what is understood: each line but the first two is left out. */
const damaged = (): string => {
  const whole = answer(DAMAGED, 2, 10);
  const message = whole.message as Readonly<Record<string, never>>;
  return [
    claudeLines([
      request(DAMAGED, 'Partly readable'),
      answer(DAMAGED, 1, 500),
      { ...whole, message: { ...message, id: 'msg_uncounted', usage: null }, requestId: 'req_uncounted' },
      { ...whole, message: { ...message, id: 'msg_negative', usage: { input_tokens: -1 } }, requestId: 'req_negative' },
      { sessionId: sessionId(DAMAGED), type: 'made-up-record' },
    ]),
    '{"type":"assistant","timestamp":"2026-07-14T05:03:00.000Z","message":{"id":\n',
  ].join('');
};

const LAST_LINE = claudeLines([answer(GROWING, 2, 70)]);
const HALF = LAST_LINE.length / 2;
const GROWING_START = `${claudeLines([request(GROWING, 'Still going on'), answer(GROWING, 1, 30)])}${LAST_LINE.slice(0, HALF)}`;

const COUNTED = claudeLines([request(EMPTIED, 'Counted'), answer(EMPTIED, 1, 900)]);

/** What is left of a transcript whose only answer can no longer be read. Nobody can say that it held none. */
const unreadable = (session: number): string =>
  `${claudeLines(openedAndClosed(sessionId(session), at(session, 35)))}${claudeLines([answer(session, 1, 700)]).slice(0, HALF)}\n`;

/** A record as long as one can be, and one that is longer by a byte. The second one is left out. */
const LONGEST_RECORDS = claudeLines([
  request(LONGEST, 'Two long records'),
  paddedTo(answer(LONGEST, 1, 40), LONGEST_RECORD_BYTES),
  paddedTo(answer(LONGEST, 2, 50), LONGEST_RECORD_BYTES + 1),
  answer(LONGEST, 3, 80),
]);
const SHORTER_RECORDS = claudeLines([
  request(LONGEST, 'Two long records'),
  ...[40, 50].map((input, index) => answer(LONGEST, index + 1, input)),
  answer(LONGEST, 3, 80),
]);

const transcript = (session: number, content: string, minute = 30): Fixture['files'] =>
  claudeFile(`${sessionId(session)}.jsonl`, content, at(session, minute));

/** A transcript that grows where it is, as Claude Code writes it. */
const appendedTo = (session: number, content: string, minute: number): Fixture['files'] =>
  Object.fromEntries(
    Object.entries(transcript(session, content, minute)).map(([file, written]) => [
      file,
      { ...written, appended: true as const },
    ]),
  );

/** The transcript of a sub-agent, below its parent's. */
const subAgent = (agent: string, minute: number, input: number): Fixture['files'] => {
  const own = { agentId: agent, isSidechain: true };
  return claudeFile(
    `${sessionId(PARENT)}/subagents/${agent}.jsonl`,
    claudeLines([
      { ...request(PARENT, 'Synthetic errand', minute - 1), ...own },
      { ...answer(PARENT, minute, input), ...own },
    ]),
    at(PARENT, 30),
  );
};

const remembered = (session: number, text: string) => ({
  display: text,
  project: '/work/repository',
  sessionId: sessionId(session),
  timestamp: Date.parse(at(session, 0)),
});

/** Histories of which everything can be read. */
const SOUND: Fixture['files'] = {
  '.claude/settings.json': { content: JSON.stringify({ cleanupPeriodDays: 365 }) },
  ...transcript(ORIGIN, claudeLines(originRecords(sessionId(ORIGIN)))),
  // Continues the first one, whose records it repeats and marks as such.
  ...transcript(
    FORK,
    claudeLines([
      ...originRecords(sessionId(FORK)).map((record) => ({
        ...record,
        forkedFrom: { messageUuid: 'copied', sessionId: sessionId(ORIGIN) },
      })),
      ...ownWork(FORK, 300),
    ]),
  ),
  // Continues it as well, and repeats its records under their own name.
  ...transcript(RESUMED, claudeLines([...originRecords(sessionId(ORIGIN)), ...ownWork(RESUMED, 400)])),
  ...transcript(EMPTIED, COUNTED),
  ...transcript(CUT_SHORT, claudeLines([request(CUT_SHORT, 'Read once'), answer(CUT_SHORT, 1, 700)])),
};

const DAMAGED_AND_MORE: Fixture['files'] = {
  // What was typed. It tells of Sessions whose transcript is gone, and nothing new of the others.
  '.claude/history.jsonl': {
    content: claudeLines([remembered(FORGOTTEN, 'Asked long ago'), remembered(ORIGIN, 'Two calls')]),
  },
  ...transcript(
    PARENT,
    claudeLines([
      request(PARENT, 'Hands work over'),
      ...claudeLaunch(sessionId(PARENT), call(PARENT, 1, { input: 10, output: 1 }), CHILD),
      ...claudeLaunch(sessionId(PARENT), call(PARENT, 2, { input: 20, output: 2 }), LOST_CHILD),
      ...claudeLaunch(sessionId(PARENT), call(PARENT, 4, { input: 30, output: 3 }), LISTED_CHILD, false),
    ]),
  ),
  ...subAgent(CHILD, 3, 600),
  ...subAgent(LISTED_CHILD, 5, 650),
  ...claudeFile(
    `${sessionId(PARENT)}/subagents/${LISTED_CHILD}.meta.json`,
    claudeSidecar(LISTED_CHILD),
    at(PARENT, 30),
  ),
  ...transcript(DAMAGED, damaged()),
  ...transcript(GROWING, GROWING_START),
  ...transcript(EMPTY, ''),
  ...transcript(LONGEST, LONGEST_RECORDS),
};

const NAMES: ReadonlyMap<JsonValue, string> = new Map([
  [sessionId(ORIGIN), 'origin'],
  [sessionId(FORK), 'fork'],
  [sessionId(RESUMED), 'resumed'],
  [sessionId(PARENT), 'parent'],
  [CHILD, 'child'],
  [LOST_CHILD, 'lost child'],
  [LISTED_CHILD, 'listed child'],
  [sessionId(DAMAGED), 'damaged'],
  [sessionId(GROWING), 'growing'],
  [sessionId(EMPTIED), 'emptied'],
  [sessionId(FORGOTTEN), 'forgotten'],
  [sessionId(EMPTY), 'empty'],
  [sessionId(LONGEST), 'longest'],
  [sessionId(CUT_SHORT), 'cut short'],
]);

/** A Session no transcript told of keeps the identity it was given. */
const nameOf = (session: JsonValue | undefined): JsonValue => NAMES.get(session ?? null) ?? session ?? null;

const MEASURES = ['calls', 'tokIn', 'tokOut', 'tokCr', 'tokCw', 'tools', 'costKnown', 'usageUnavailable'];

const measured = (session: string, [calls, tokIn, tokOut]: readonly [number, number, number], more: Row = {}): Row => ({
  calls,
  costKnown: true,
  session,
  tokCr: 0,
  tokCw: 0,
  tokIn,
  tokOut,
  tools: 0,
  usageUnavailable: '<absent>',
  ...more,
});

const SESSIONS = [
  // One call of two lines, one without a price, one that used a skill.
  measured('origin', [3, 1205, 121], { costKnown: false, tokCr: 50, tokCw: 20, tools: 1 }),
  measured('fork', [1, 300, 30]),
  measured('resumed', [1, 400, 40]),
  measured('child', [1, 600, 60]),
  measured('parent', [3, 60, 6], { tools: 3 }),
  measured('listed child', [1, 650, 65]),
  measured('damaged', [1, 500, 50]),
  measured('growing', [1, 30, 3]),
  measured('emptied', [1, 900, 90]),
  // What it used is unknown, and so is its price: neither is nothing.
  measured('forgotten', [0, 0, 0], { costKnown: false, usageUnavailable: true }),
  // The one that is a byte too long is left out.
  measured('longest', [2, 120, 12]),
  measured('cut short', [1, 700, 70]),
];

const read = (sessions: number, outcome = 'warning'): Row => ({
  availability: 'detected',
  outcome,
  reason: 'none',
  sessions,
});

/** The input of the Sessions that were counted again later, once all of their calls could be read. */
const LATER: ReadonlyMap<JsonValue, number> = new Map([
  ['growing', 100],
  ['longest', 170],
  ['cut short', 750],
]);

const COLLECTIONS = ['sound', 'first', 'unchanged', 'changed', 'disabled', 'resumed'];

export const collectionClaudeHistories: Scenario = {
  cases: [
    ...sharedCases('collection.claude-histories', {
      files: [
        {
          action: 'disable',
          change: 'added',
          content: { sourcePolicies: { [SOURCE]: { enabled: false } } },
          kind: 'file',
          mode: '600',
          path: '<home>/.config/ai-usage/config.json',
        },
        {
          action: 'enable',
          change: 'modified',
          content: {},
          kind: 'file',
          mode: '600',
          path: '<home>/.config/ai-usage/config.json',
        },
      ],
    }),
    {
      expected: SESSIONS,
      id: 'collection.claude-histories/each-call-counts-once',
      project: (observation) =>
        storedSessions(observation, 'first', nameOf).map((session) => pick(session, ['session', ...MEASURES])),
    },
    {
      expected: {
        launches: [
          { from: 'parent', to: 'child' },
          { from: 'parent', to: 'listed child' },
          { from: 'parent', to: 'lost child' },
        ],
        subAgents: [
          { from: 'parent', session: 'child' },
          { from: 'parent', session: 'listed child' },
        ],
      },
      id: 'collection.claude-histories/lineage',
      project: (observation) => ({
        launches: rowsOf(observation, 'first', 'session_launch_edges').map((edge) => ({
          from: nameOf(edge.parent_source_session_id),
          to: nameOf(edge.child_source_session_id),
        })),
        subAgents: storedSessions(observation, 'first', nameOf)
          .filter(({ subagent }) => subagent === true)
          .map(({ session = null, source = null }) => ({
            from: nameOf(valueAt(source, ['parentSourceSessionId'])),
            session,
          })),
      }),
    },
    {
      expected: [{ session: 'origin', skill_name: 'synthetic-skill', success: 1 }],
      id: 'collection.claude-histories/skill-is-used-once',
      project: (observation) =>
        rowsOf(observation, 'first', 'skill_observations').map((use) => ({
          ...pick(use, ['skill_name', 'success']),
          session: nameOf(use.session_id),
        })),
    },
    {
      expected: {
        absent: { availability: 'not-detected', outcome: 'not-run', reason: 'input-missing', sessions: '<absent>' },
        changed: read(10),
        disabled: { availability: 'detected', outcome: 'not-run', reason: 'policy-disabled', sessions: '<absent>' },
        first: read(12),
        resumed: read(12),
        sound: read(5, 'success'),
        unchanged: read(12),
      },
      id: 'collection.claude-histories/source-states',
      project: (observation) =>
        Object.fromEntries(
          ['absent', ...COLLECTIONS].map((action) => [action, sourceStateIn(observation, action, SOURCE)]),
        ),
    },
    {
      // The negative counter, the two lines that are no JSON, the record that is too long, the sub-agent without a
      // transcript, and the record of a type nobody knows. An answer without any counter is left out without a word.
      expected: {
        first: [
          'metricValidation: 1',
          'skillObservationValidation: 2',
          'oversizedHistoryLine: 1',
          'claude.lineage-unresolved: 1',
          'unrecognizedRecordType: 1',
        ],
        sound: [],
      },
      id: 'collection.claude-histories/what-was-left-out-is-said',
      project: (observation) => ({
        first: warningsIn(observation, 'first', SOURCE),
        sound: warningsIn(observation, 'sound', SOURCE),
      }),
    },
    {
      // The same facts extend the term of the revision that tells them, and write no other.
      expected: {
        files: [],
        published: 1,
        report: 'the same',
        revision: 'the same',
        sessions: 'the same',
        term: 'later',
      },
      id: 'collection.claude-histories/unchanged-histories-write-nothing',
      project: (observation) => changedBetween(observation, ['first', 'unchanged']),
    },
    {
      // Half a line is no call. Once whole it is read, and what was read before it does not count again.
      expected: [
        { calls: 1, tokIn: 30 },
        { calls: 1, tokIn: 30 },
        { calls: 2, tokIn: 100 },
        { calls: 2, tokIn: 100 },
        { calls: 2, tokIn: 100 },
      ],
      id: 'collection.claude-histories/growing-transcript',
      project: (observation) =>
        COLLECTIONS.flatMap((action) =>
          storedSessions(observation, action, nameOf)
            .filter(({ session }) => session === 'growing')
            .map((session) => pick(session, ['calls', 'tokIn'])),
        ),
    },
    {
      // Retired when its transcript is seen without a call, left alone while nobody looks, and back with its calls.
      expected: [
        { sessions: 5, status: 'active' },
        { sessions: 12, status: 'active' },
        { sessions: 12, status: 'active' },
        { sessions: 11, status: 'deleted' },
        { sessions: 11, status: 'deleted' },
        { sessions: 12, status: 'active' },
      ],
      id: 'collection.claude-histories/retired-session',
      project: (observation) =>
        COLLECTIONS.map((action) => ({
          sessions: servedIn(observation, action)?.row_count ?? null,
          status:
            storedSessions(observation, action, nameOf).find(({ session }) => session === 'emptied')?.status ?? null,
        })),
    },
    {
      // A transcript that no longer shows a call, with a line that cannot be read, proves nothing. What was counted stays.
      expected: [700, 700, 700, 700, 700, 750].map((tokIn) => ({ status: 'active', tokIn })),
      id: 'collection.claude-histories/unreadable-remains-retire-nothing',
      project: (observation) =>
        COLLECTIONS.flatMap((action) =>
          storedSessions(observation, action, nameOf)
            .filter(({ session }) => session === 'cut short')
            .map((session) => pick(session, ['status', 'tokIn'])),
        ),
    },
    {
      expected: SESSIONS.map(({ session = null, tokIn = null }) => ({
        session,
        tokIn: LATER.get(session) ?? tokIn,
      })),
      id: 'collection.claude-histories/report',
      project: (observation) => reportedSessions(observation, 'report', ['tokIn'], nameOf),
    },
  ],
  collects: [`collection.source/${SOURCE}`],
  fixture: { files: machineFiles, id: 'collection.claude-histories', tools: {}, version: 1 },
  id: 'collection.claude-histories',
  perform: async ({ play, write }) => {
    await play('absent', collecting(1, 'claude'), pass(0));
    await write(SOUND);
    await play('sound', collecting(2, 'claude'), pass(1));
    await write(DAMAGED_AND_MORE);
    await play('first', collecting(3, 'claude'), pass(2));
    await play('unchanged', collecting(4, 'claude'), pass(3));
    await write({
      ...appendedTo(GROWING, LAST_LINE.slice(HALF), 40),
      ...transcript(EMPTIED, claudeLines(openedAndClosed(sessionId(EMPTIED), at(EMPTIED, 35))), 40),
      ...transcript(CUT_SHORT, unreadable(CUT_SHORT), 40),
      ...transcript(LONGEST, SHORTER_RECORDS, 40),
    });
    await play('changed', collecting(5, 'claude'), pass(4));
    await write({
      ...transcript(EMPTIED, COUNTED, 50),
      ...transcript(CUT_SHORT, claudeLines([request(CUT_SHORT, 'Read again'), answer(CUT_SHORT, 1, 750)]), 50),
    });
    await play('disable', allowing(6, SOURCE, false), pass(5));
    await play('disabled', collecting(7, 'claude'), pass(6));
    await play('enable', allowing(8, SOURCE, true), pass(7));
    await play('resumed', collecting(9, 'claude'), pass(8));
    await play('report', { arguments: ['report', '--stored', '--json'], kind: 'cli' }, pass(8));
  },
};
