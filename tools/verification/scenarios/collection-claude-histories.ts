import type { JsonValue } from '../digest';
import { type Observation, recordOf, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import type { Fixture } from '../sandbox/fixture';
import { pick, type Row, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { engineRequest, machineFiles, UNPRICED_MODEL } from './synthetic';
import {
  type ClaudeUsage,
  claudeAnswer,
  claudeFile,
  claudeLaunch,
  claudeLines,
  claudeRequest,
  claudeSkill,
  openedAndClosed,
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
const OVERSIZED = 10;

const CHILD = 'agent-child';
/** Named by the result of its launch, and by no transcript. */
const LOST_CHILD = 'agent-lost';

/** One byte more than the longest record that is read. */
const TOO_LONG = 32 * 1024 * 1024 + 1;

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

const transcript = (session: number, content: string, minute = 30): Fixture['files'] =>
  claudeFile(`${sessionId(session)}.jsonl`, content, at(session, minute));

const child = { agentId: CHILD, isSidechain: true };

const remembered = (session: number, text: string) => ({
  display: text,
  project: '/work/repository',
  sessionId: sessionId(session),
  timestamp: Date.parse(at(session, 0)),
});

const HISTORIES: Fixture['files'] = {
  // What was typed. It tells of Sessions whose transcript is gone, and nothing new of the others.
  '.claude/history.jsonl': {
    content: claudeLines([remembered(FORGOTTEN, 'Asked long ago'), remembered(ORIGIN, 'Two calls')]),
  },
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
  ...transcript(
    PARENT,
    claudeLines([
      request(PARENT, 'Hands work over'),
      ...claudeLaunch(sessionId(PARENT), call(PARENT, 1, { input: 10, output: 1 }), CHILD),
      ...claudeLaunch(sessionId(PARENT), call(PARENT, 2, { input: 20, output: 2 }), LOST_CHILD),
    ]),
  ),
  ...claudeFile(
    `${sessionId(PARENT)}/subagents/${CHILD}.jsonl`,
    claudeLines([
      { ...request(PARENT, 'Synthetic errand', 1), ...child },
      { ...answer(PARENT, 3, 600), ...child },
    ]),
    at(PARENT, 30),
  ),
  ...claudeFile(
    `${sessionId(PARENT)}/subagents/${CHILD}.meta.json`,
    JSON.stringify({ agentType: 'reviewer', toolUseId: `toolu_${CHILD}` }),
    at(PARENT, 30),
  ),
  ...transcript(DAMAGED, damaged()),
  ...transcript(GROWING, GROWING_START),
  ...transcript(EMPTIED, COUNTED),
  ...transcript(EMPTY, ''),
  ...transcript(
    OVERSIZED,
    claudeLines([
      request(OVERSIZED, 'One record is too long'),
      { ...answer(OVERSIZED, 1, 5), image: 'A'.repeat(TOO_LONG) },
      answer(OVERSIZED, 2, 80),
    ]),
  ),
};

const asking = (sequence: number, command: Parameters<typeof engineRequest>[1]) =>
  ({ kind: 'engine-once', request: engineRequest(sequence, command) }) as const;

const collecting = (sequence: number) =>
  asking(sequence, { command: 'collect-fresh-report', harness: 'claude', includeCursor: false });

const allowing = (sequence: number, enabled: boolean) =>
  asking(sequence, { command: 'set-source-enabled', enabled, sourceId: SOURCE });

const NAMES: ReadonlyMap<JsonValue, string> = new Map([
  [sessionId(ORIGIN), 'origin'],
  [sessionId(FORK), 'fork'],
  [sessionId(RESUMED), 'resumed'],
  [sessionId(PARENT), 'parent'],
  [CHILD, 'child'],
  [LOST_CHILD, 'lost child'],
  [sessionId(DAMAGED), 'damaged'],
  [sessionId(GROWING), 'growing'],
  [sessionId(EMPTIED), 'emptied'],
  [sessionId(FORGOTTEN), 'forgotten'],
  [sessionId(EMPTY), 'empty'],
  [sessionId(OVERSIZED), 'oversized'],
]);

/** A Session no transcript told of keeps the identity it was given. */
const nameOf = (session: JsonValue | undefined): JsonValue => NAMES.get(session ?? null) ?? session ?? null;

/** Every Session as the store holds it. */
const storedSessions = (observation: Observation, action: string): Row[] =>
  rowsOf(observation, action, 'usage_rows').map((row) => {
    const session = (valueAt(row.row_json ?? null, ['json']) ?? {}) as Row;
    return { ...session, session: nameOf(row.source_session_id), status: row.status ?? null };
  });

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
  measured('parent', [2, 30, 3], { tools: 2 }),
  measured('child', [1, 600, 60]),
  measured('damaged', [1, 500, 50]),
  measured('growing', [1, 30, 3]),
  measured('emptied', [1, 900, 90]),
  // What it used is unknown, and so is its price: neither is nothing.
  measured('forgotten', [0, 0, 0], { costKnown: false, usageUnavailable: true }),
  measured('oversized', [1, 80, 8]),
];

const sourceIn = (observation: Observation, action: string): JsonValue => {
  const sources = valueAt(recordOf(observation, action).result, ['stdout', 'completion', 'output', 'sources']);
  return (Array.isArray(sources) ? sources : []).find((source) => valueAt(source, ['id']) === SOURCE) ?? null;
};

/** What a collection says of the source: whether it was read, how, and how many Sessions it held. */
const stateIn = (observation: Observation, action: string): Row => {
  const source = sourceIn(observation, action);
  const told = (...keys: string[]): JsonValue => valueAt(source, keys) ?? null;
  return {
    availability: told('availability'),
    outcome: told('lastOutcome'),
    reason: told('reason', 'code'),
    sessions: told('outputCount'),
  };
};

const read = (sessions: number): Row => ({ availability: 'detected', outcome: 'warning', reason: 'none', sessions });

const COLLECTIONS = ['first', 'unchanged', 'changed', 'disabled', 'resumed'];

const servedRevision = (observation: Observation, action: string): JsonValue =>
  rowsOf(observation, action, 'served_report_current')[0]?.revision ?? null;

/** The revision people read: how many Sessions it holds, and the term it is kept for. */
const servedIn = (observation: Observation, action: string): Row | undefined =>
  rowsOf(observation, action, 'served_report_revisions').find(
    ({ revision }) => revision === servedRevision(observation, action),
  );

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
        storedSessions(observation, 'first').map((session) => pick(session, ['session', ...MEASURES])),
    },
    {
      expected: {
        launches: [
          { from: 'parent', to: 'child' },
          { from: 'parent', to: 'lost child' },
        ],
        subAgents: [{ from: 'parent', session: 'child' }],
      },
      id: 'collection.claude-histories/lineage',
      project: (observation) => ({
        launches: rowsOf(observation, 'first', 'session_launch_edges').map((edge) => ({
          from: nameOf(edge.parent_source_session_id),
          to: nameOf(edge.child_source_session_id),
        })),
        subAgents: storedSessions(observation, 'first')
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
        absent: { availability: 'not-detected', outcome: 'not-run', reason: 'input-missing', sessions: null },
        changed: read(9),
        disabled: { availability: 'detected', outcome: 'not-run', reason: 'policy-disabled', sessions: null },
        first: read(10),
        resumed: read(10),
        unchanged: read(10),
      },
      id: 'collection.claude-histories/source-states',
      project: (observation) =>
        Object.fromEntries(['absent', ...COLLECTIONS].map((action) => [action, stateIn(observation, action)])),
    },
    {
      expected: [
        'claude.lineage-unresolved',
        'metricValidation',
        'oversizedHistoryLine',
        'skillObservationValidation',
        'unrecognizedRecordType',
      ],
      id: 'collection.claude-histories/what-was-left-out-is-said',
      project: (observation) => {
        const warnings = valueAt(sourceIn(observation, 'first'), ['warnings']);
        return (Array.isArray(warnings) ? warnings : []).map((warning) => valueAt(warning, ['code']) ?? null).sort();
      },
    },
    {
      // The same facts extend the term of the revision that tells them, and write no other.
      expected: { published: 1, revision: 'the same', sessions: 'the same', term: 'later' },
      id: 'collection.claude-histories/unchanged-histories-write-nothing',
      project: (observation) => {
        const [first, unchanged] = ['first', 'unchanged'].map((action) => ({
          revision: servedRevision(observation, action),
          sessions: JSON.stringify(rowsOf(observation, action, 'usage_rows')),
          term: Number(servedIn(observation, action)?.expires_at),
        }));
        return {
          published: rowsOf(observation, 'unchanged', 'served_report_revisions').length,
          revision: first?.revision === unchanged?.revision ? 'the same' : 'another',
          sessions: first?.sessions === unchanged?.sessions ? 'the same' : 'others',
          term: Number(first?.term) < Number(unchanged?.term) ? 'later' : 'the same',
        };
      },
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
          storedSessions(observation, action)
            .filter(({ session }) => session === 'growing')
            .map((session) => pick(session, ['calls', 'tokIn'])),
        ),
    },
    {
      // Retired when its transcript is seen without a call, left alone while nobody looks, and back with its calls.
      expected: [
        { sessions: 10, status: 'active' },
        { sessions: 10, status: 'active' },
        { sessions: 9, status: 'deleted' },
        { sessions: 9, status: 'deleted' },
        { sessions: 10, status: 'active' },
      ],
      id: 'collection.claude-histories/retired-session',
      project: (observation) =>
        COLLECTIONS.map((action) => ({
          sessions: servedIn(observation, action)?.row_count ?? null,
          status: storedSessions(observation, action).find(({ session }) => session === 'emptied')?.status ?? null,
        })),
    },
    {
      expected: SESSIONS.map(({ session, tokIn }) => ({
        session: session ?? null,
        tokIn: session === 'growing' ? 100 : (tokIn ?? null),
      })),
      id: 'collection.claude-histories/report',
      project: (observation) => {
        const { stdout } = recordOf(observation, 'report').result as { readonly stdout?: JsonValue };
        return ((Array.isArray(stdout) ? stdout : []) as Row[])
          .map(({ source = null, tokIn = null }) => ({
            session: nameOf(valueAt(source, ['sourceSessionId'])),
            tokIn,
          }))
          .reverse();
      },
    },
  ],
  collects: [`collection.source/${SOURCE}`],
  fixture: { files: machineFiles, id: 'collection.claude-histories', tools: {}, version: 1 },
  id: 'collection.claude-histories',
  perform: async ({ play, write }) => {
    await play('absent', collecting(1), pass(0));
    await write(HISTORIES);
    await play('first', collecting(2), pass(1));
    await play('unchanged', collecting(3), pass(2));
    await write({
      ...transcript(GROWING, `${GROWING_START}${LAST_LINE.slice(HALF)}`, 40),
      ...transcript(EMPTIED, claudeLines(openedAndClosed(sessionId(EMPTIED), at(EMPTIED, 35))), 40),
    });
    await play('changed', collecting(4), pass(3));
    await write(transcript(EMPTIED, COUNTED, 50));
    await play('disable', allowing(5, false), pass(4));
    await play('disabled', collecting(6), pass(5));
    await play('enable', allowing(7, true), pass(6));
    await play('resumed', collecting(8), pass(7));
    await play('report', { arguments: ['report', '--stored', '--json'], kind: 'cli' }, pass(7));
  },
};
