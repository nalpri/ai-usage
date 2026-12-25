import { byCodeUnit, type JsonValue } from '../digest';
import type { Observation, Step } from '../replay/action';
import { recordOf, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { engineCommand } from './engine-requests';
import { listIn, pick, type Row, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { machineFiles } from './synthetic';
import { prepared } from './work-stores';
import { TASK } from './work-tasks';
import { issueKey, july, linkOfTask, numbered, pullKey, sessionKey, taskId } from './work-writes';

const instant = (minute: number): string => new Date(Date.UTC(2026, 6, 15, 10, minute)).toISOString();

/** What is asked of the engine, by what it is about. */
type Asked = Readonly<Record<string, Row>>;

/** The two tasks that are made first, as the answers told of them. */
const MADE = '<from first: ends/0/0/output/result/threadId>';
const FULL = '<from first: ends/1/0/output/result/threadId>';

const onTask = (op: string, threadId: string, told: Row = {}): Row => ({ op, threadId, ...told });
const follow = (threadId: string, expectedRevision: number, to: string, told: Row = {}): Row =>
  onTask('set-follow-state', threadId, { expectedRevision, to, ...told });
const link = (threadId: string, kind: string, key: string): Row => onTask('link', threadId, { key, kind });
const note = (threadId: string, words: string | null): Row => onTask('set-note', threadId, { note: words });
const rename = (threadId: string, title: string): Row => onTask('rename', threadId, { title });
const detach = (threadId: string, linkId: string): Row => onTask('detach-link', threadId, { linkId });
const detachSession = (threadId: string, key: string): Row => onTask('detach-session', threadId, { key });
const separate = (threadId: string, expectedRevision: number): Row =>
  onTask('separate', threadId, { expectedRevision });
const intake = (key: string, dismissed: boolean): Row => ({ dismissed, key: issueKey(key), op: 'dismiss-intake' });
/** The first of these tasks keeps the others. Each is as it was when somebody looked, by its number and its revision. */
const combine = (ticket: string, seen: readonly (readonly [number: number, revision: number])[]): Row =>
  onTask('combine', taskId(seen[0]?.[0] ?? 0), {
    participants: seen.map(([number, expectedRevision]) => ({ expectedRevision, threadId: taskId(number) })),
    ticketKey: issueKey(ticket),
  });

/** What somebody does with one task after the other. The first two are used by what comes after all of these. */
const FIRST = {
  'a task': {
    intent: 'analysis',
    links: [
      { key: 'github.com/Example/Shop#40', kind: 'pull-request' },
      { key: pullKey(40), kind: 'pull-request' },
      { key: 'branch:github.com/Example/Shop@Feature/One', kind: 'branch' },
      { key: issueKey('SHOP-40'), kind: 'jira-issue' },
    ],
    objective: 'What it is for',
    op: 'create',
    projectLabel: 'example/shop',
    title: 'Written by hand',
  },
  'a task with as many links as it can have': {
    links: Array.from({ length: 64 }, (_, index) => ({ key: pullKey(100 + index), kind: 'pull-request' })),
    op: 'create',
    title: 'Full',
  },
  'a task of nothing but a name': { op: 'create', title: 'Nothing else' },
  'a task that nobody knows': rename(TASK.unknown, 'Nobody'),
  'a link that is taken away': detach(TASK.cost, linkOfTask(25, 0)),
  'a link that was taken away': detach(TASK.cost, linkOfTask(25, 0)),
  'a link of another task': detach(TASK.cost, linkOfTask(28, 0)),
  'a ticket that nobody wants': intake('SHOP-30', true),
  'the same ticket again': intake('SHOP-30', true),
  'a ticket that somebody wants again': intake('SHOP-31', false),
  'a ticket that Jira did not tell of': intake('SHOP-99', true),
  'a task that belongs to another one': note(TASK.combined, 'Nobody reads this'),
} as const satisfies Asked;

const LATER = {
  'its request in other letters': link(MADE, 'pull-request', 'github.com/example/SHOP#40'),
  'its branch in other letters': link(MADE, 'branch', 'branch:github.com/EXAMPLE/shop@Feature/One'),
  'a branch whose own name has other letters': link(MADE, 'branch', 'branch:github.com/example/shop@feature/one'),
  'a note': note(MADE, 'Ask the others first'),
  'the same note': note(MADE, 'Ask the others first'),
  'no note': note(MADE, null),
  'another name': rename(MADE, 'Written again'),
  'the same name': rename(MADE, 'Written again'),
  'a wait': follow(MADE, 1, 'waiting'),
  'a state that somebody else changed': follow(MADE, 1, 'done'),
  'the state it has': follow(MADE, 2, 'waiting'),
  'the end': follow(MADE, 2, 'done', { acknowledgedRemainders: ['A review is open'], reason: 'Not needed' }),
  'a wait after the end': follow(MADE, 3, 'waiting'),
  'followed again': follow(MADE, 3, 'following', { reason: 'Needed after all' }),
  'a Session that was never linked': detachSession(MADE, sessionKey('codex', 4)),
  'the same Session again': detachSession(MADE, sessionKey('codex', 4)),
  'that Session after all': link(MADE, 'session', sessionKey('codex', 4)),
  'and not': detachSession(MADE, sessionKey('codex', 4)),
  'one link more': link(FULL, 'pull-request', pullKey(200)),
  // The time that it names is another one there.
  'a wait for a reviewer': follow(FULL, 1, 'waiting', {
    waitingFor: 'The answer of a reviewer',
    waitingOn: { kind: 'pull-request-review', linkKey: pullKey(100), since: '2026-07-15T12:00:00+02:00' },
  }),
} as const satisfies Asked;

/** What somebody does with the tasks of one ticket. */
const TOGETHER = {
  'with one that is of another ticket': combine('SHOP-24', [
    [24, 1],
    [3, 1],
  ]),
  'with one that nobody knows': combine('SHOP-24', [
    [24, 1],
    [99, 1],
  ]),
  'kept by the one that Jira did not make': combine('SHOP-24', [
    [23, 1],
    [24, 1],
  ]),
  'as one was not': combine('SHOP-24', [
    [24, 1],
    [23, 2],
  ]),
  'one waits': follow(taskId(23), 1, 'waiting', { waitingFor: 'Somebody' }),
  'with a note and a wait': combine('SHOP-24', [
    [24, 1],
    [23, 2],
  ]),
  'it waits no more': follow(taskId(23), 2, 'following'),
  'the note is gone': note(taskId(24), null),
  'as they are': combine('SHOP-24', [
    [24, 1],
    [23, 3],
  ]),
  'the one that is kept in the other': rename(taskId(23), 'Not by its own'),
  'a wait for what the other one brought': follow(taskId(24), 2, 'waiting', {
    waitingFor: 'A review',
    waitingOn: { kind: 'pull-request-review', linkKey: pullKey(23), since: july(15) },
  }),
  'apart as it was not': separate(taskId(24), 2),
  'apart while it waits': separate(taskId(24), 3),
  'no wait': follow(taskId(24), 3, 'following'),
  'a link of both': detach(TASK.kept, linkOfTask(22, 1)),
  apart: separate(taskId(24), 4),
  'apart again': separate(taskId(24), 5),
} as const satisfies Asked;

/** None of these is a command: the engine takes none of them, and no one can ask for it again. */
const REFUSED = {
  'a combination of one': combine('SHOP-24', [[24, 1]]),
  'a combination that its first task is not in': {
    ...combine('SHOP-24', [
      [23, 1],
      [3, 1],
    ]),
    threadId: taskId(24),
  },
  'a key of another kind': link(taskId(24), 'jira-issue', pullKey(40)),
  'a name of two hundred and one letters': rename(taskId(24), 'x'.repeat(201)),
  'a revision that no task has': separate(taskId(24), 0),
  'a wait of a task that does not wait': follow(taskId(24), 1, 'done', { waitingFor: 'Somebody' }),
  'more links than a task can have': {
    links: Array.from({ length: 65 }, (_, index) => ({ key: pullKey(100 + index), kind: 'pull-request' })),
    op: 'create',
    title: 'Too full',
  },
  'something else beside it': { ...rename(taskId(24), 'Other'), note: null },
  'something that nobody can do': onTask('erase', taskId(24)),
} as const satisfies Asked;

/** The number of the first command of each. */
const NUMBER_OF = { again: 1, first: 100, later: 200, refused: 400, together: 300 } as const;
const idOf = (number: number): string => numbered(4, 9000 + number);
const idAmong = (asked: Asked, first: number, name: string): string => idOf(first + Object.keys(asked).indexOf(name));

/** The engine that answers is another one, and what is asked under the same identifier is another thing. */
const AGAIN = {
  'a combination': {
    ...rename(MADE, 'Other'),
    threadId: taskId(1),
    commandId: idAmong(TOGETHER, NUMBER_OF.together, 'as they are'),
  },
  'a refusal': { ...rename(taskId(1), 'Other'), commandId: idAmong(TOGETHER, NUMBER_OF.together, 'as one was not') },
  'a task': { commandId: idAmong(FIRST, NUMBER_OF.first, 'a task'), op: 'create', title: 'Other' },
  'a ticket': {
    commandId: idAmong(FIRST, NUMBER_OF.first, 'a ticket that nobody wants'),
    op: 'create',
    title: 'Other',
  },
} as const satisfies Asked;

const ASKED = { again: AGAIN, first: FIRST, later: LATER, refused: REFUSED, together: TOGETHER } as const;
type Part = keyof typeof ASKED;

/** All of them are sent at once: an engine carries out one after the other, in the order in which they came. */
const stepOf = (part: Part): Step => ({
  kind: 'engine-http',
  requests: Object.values(ASKED[part]).map((input, position) => {
    const number = NUMBER_OF[part] + position;
    return engineCommand(number, { command: 'work-thread', input: { commandId: idOf(number), ...input } });
  }),
});

/** What the engine was told to do, and what came of each, in a few words. */
const toldOf = (observation: Observation, action: string, part: Part): JsonValue => {
  const step = valueAt(recordOf(observation, action).result, ['steps', part]) ?? null;
  return Object.fromEntries(
    Object.keys(ASKED[part]).map((name, position) => {
      const said = (field: string) => valueAt(step, ['ends', position, 0, 'output', 'result', field]) ?? null;
      const words =
        said('ok') === true
          ? [said('applied') === true ? 'done' : 'nothing to do', said('followRevision')]
          : [said('failure'), said('currentRevision'), said('message')];
      return [name, words.join(', ')];
    }),
  );
};

const ENDS = ['first', 'later'] as const;
const AFTERWARDS = 'store-together';
const text = (value: JsonValue | undefined): string => (typeof value === 'string' ? value : '');
/** The rows of a table that these commands wrote or changed, the ones that the start of the engine wrote left aside. */
const rowsWith = (observation: Observation, table: string, isMeant: (row: Row) => boolean): Row[] =>
  rowsOf(observation, AFTERWARDS, table).filter(isMeant);

/** The tasks that are looked at, by their names. */
const LOOKED_AT = ['Change of a ticket', 'Full', 'Ticket of a change', 'Written again'] as const;
const tasksIn = (observation: Observation): ReadonlyMap<JsonValue, string> =>
  new Map(
    rowsWith(observation, 'work_threads', ({ title }) => LOOKED_AT.some((name) => name === title)).map(
      ({ thread_id: id = null, title }) => [id, text(title)],
    ),
  );

const eventOf = (row: Row): string => {
  const [kind, from, to, key, reason, seen] = [
    'kind',
    'fromState',
    'toState',
    'linkKey',
    'reason',
    'acknowledgedRemainders',
  ].map((field) => valueAt(row, ['event_json', 'json', field]) ?? null);
  const states = to === null ? [] : [`${from ?? 'nothing'} to ${to}`];
  return [kind, ...states, key, reason, ...(seen as readonly JsonValue[])].filter((word) => word !== null).join(', ');
};

/** The store tells how far a rollout was read by its path, below the home of the implementation that was recorded. */
const WITHOUT_PLACES = "DELETE FROM provider_quota_source_state WHERE cursor_key LIKE '/work/home/%'";

/** Whoever works on a task tells the engine, which answers each time whether that was done, or why it was not. */
export const engineWorkCommands: Scenario = {
  cases: [
    ...sharedCases('engine.work-commands'),
    {
      expected: {
        'a task': 'done, 1',
        'a task with as many links as it can have': 'done, 1',
        'a task of nothing but a name': 'done, 1',
        'a task that nobody knows': 'not-found, , The work thread was not found',
        'a link that is taken away': 'done, 1',
        'a link that was taken away': 'nothing to do, 1',
        'a link of another task': 'invalid-link, 1, The link does not belong to this thread',
        'a ticket that nobody wants': 'done, 1',
        'the same ticket again': 'nothing to do, 1',
        'a ticket that somebody wants again': 'done, 1',
        'a ticket that Jira did not tell of': 'done, 1',
        'a task that belongs to another one':
          'task-combined, 2, This task was combined into “Kept for both”; act on that task or separate it first.',
        'its request in other letters': 'nothing to do, 1',
        'its branch in other letters': 'nothing to do, 1',
        'a branch whose own name has other letters': 'done, 1',
        'a note': 'done, 1',
        'the same note': 'nothing to do, 1',
        'no note': 'done, 1',
        'another name': 'done, 1',
        'the same name': 'nothing to do, 1',
        'a wait': 'done, 2',
        'a state that somebody else changed':
          'revision-conflict, 2, The follow state changed since this command was prepared',
        'the state it has': 'invalid-transition, 2, This follow-state transition is not allowed',
        'the end': 'done, 3',
        'a wait after the end': 'invalid-transition, 3, This follow-state transition is not allowed',
        'followed again': 'done, 4',
        'a Session that was never linked': 'done, 4',
        'the same Session again': 'nothing to do, 4',
        'that Session after all': 'done, 4',
        'and not': 'done, 4',
        'one link more': 'invalid-link, 1, The thread has reached its active link limit',
        'a wait for a reviewer': 'done, 2',
      },
      id: 'engine.work-commands/each',
      project: (observation) => Object.assign({}, ...ENDS.map((part) => toldOf(observation, 'each', part))),
    },
    {
      expected: {
        'with one that is of another ticket':
          'stale-preview, 1, The tasks following this ticket changed since the preview; review the combination again.',
        'with one that nobody knows': 'not-found, 1, A task of this combination was not found',
        'kept by the one that Jira did not make':
          'stale-preview, 1, Another task now keeps this combination; review it again.',
        'as one was not': 'revision-conflict, 1, “Change of a ticket” changed since the preview',
        'one waits': 'done, 2',
        'with a note and a wait':
          'invalid-transition, 1, “Ticket of a change” has a note; move or clear it first. “Change of a ticket” is Waiting; resume following it first.',
        'it waits no more': 'done, 3',
        'the note is gone': 'done, 1',
        'as they are': 'done, 2',
        'the one that is kept in the other':
          'task-combined, 4, This task was combined into “Ticket of a change”; act on that task or separate it first.',
        'a wait for what the other one brought': 'done, 3',
        'apart as it was not': 'revision-conflict, 3, The task changed since this command was prepared',
        'apart while it waits':
          'invalid-transition, 3, This task waits on a link that would leave with a separated task; change the wait first.',
        'no wait': 'done, 4',
        'a link of both': 'done, 2',
        apart: 'done, 5',
        'apart again': 'invalid-transition, 5, No task is combined into this one',
      },
      id: 'engine.work-commands/together',
      project: (observation) => toldOf(observation, 'together', 'together'),
    },
    {
      // The first answer counts, whatever is asked the second time, and nothing is done.
      expected: {
        stored: 'unchanged',
        told: {
          'a combination': 'nothing to do, 2',
          'a refusal': 'revision-conflict, 1, “Change of a ticket” changed since the preview',
          'a task': 'nothing to do, 1',
          'a ticket': 'nothing to do, 1',
        },
      },
      id: 'engine.work-commands/again',
      project: (observation) => ({
        stored: recordOf(observation, 'again').stored,
        told: toldOf(observation, 'again', 'again'),
      }),
    },
    {
      expected: { statuses: Object.keys(REFUSED).map(() => 400), stored: 'unchanged' },
      id: 'engine.work-commands/no-command',
      project: (observation) => {
        const { result, stored } = recordOf(observation, 'refused');
        return {
          statuses: listIn(result, ['steps', 'refused', 'responses']).map(({ status = null }) => status),
          stored,
        };
      },
    },
    {
      expected: {
        'Ticket of a change': {
          follow_state: 'following',
          follow_revision: 5,
          done_at: null,
          done_reason: null,
          objective: null,
          updated_at: '2026-07-15T10:02:00.000Z',
          waiting_for: null,
          waiting_on_json: null,
        },
        'Change of a ticket': {
          follow_state: 'following',
          follow_revision: 5,
          done_at: null,
          done_reason: null,
          objective: null,
          updated_at: '2026-07-15T10:02:00.000Z',
          waiting_for: null,
          waiting_on_json: null,
        },
        Full: {
          follow_state: 'waiting',
          follow_revision: 2,
          done_at: null,
          done_reason: null,
          objective: null,
          updated_at: '2026-07-15T10:01:00.000Z',
          waiting_for: 'The answer of a reviewer',
          waiting_on_json: {
            json: {
              kind: 'pull-request-review',
              linkKey: 'github.com/example/shop#100',
              since: '2026-07-15T10:00:00.000Z',
            },
          },
        },
        'Written again': {
          follow_state: 'following',
          follow_revision: 4,
          done_at: null,
          done_reason: null,
          objective: 'What it is for',
          updated_at: '2026-07-15T10:01:00.000Z',
          waiting_for: null,
          waiting_on_json: null,
        },
      },
      id: 'engine.work-commands/tasks',
      project: (observation) =>
        Object.fromEntries(
          rowsWith(observation, 'work_threads', ({ thread_id: id = null }) => tasksIn(observation).has(id)).map(
            (row) => [
              text(row.title),
              pick(row, [
                'follow_state',
                'done_at',
                'done_reason',
                'follow_revision',
                'objective',
                'updated_at',
                'waiting_for',
                'waiting_on_json',
              ]),
            ],
          ),
        ),
    },
    {
      expected: [
        '21: jira:default/SHOP-21, origin, until 2026-07-15T10:02:00.000Z',
        '22: jira:default/SHOP-21, user, until 2026-07-15T10:02:00.000Z',
        '25: session:10000000-0000-4000-8000-000000000001/codex/50000000-0000-4000-8000-000000000006, user, until 2026-07-15T10:01:00.000Z',
        'Written again: branch:github.com/example/shop@Feature/One, user',
        'Written again: branch:github.com/example/shop@feature/one, user',
        'Written again: github.com/example/shop#40, user',
        'Written again: jira:default/SHOP-40, user',
        'Written again: session:10000000-0000-4000-8000-000000000001/codex/50000000-0000-4000-8000-000000000004, user, until 2026-07-15T10:01:00.000Z',
        'Written again: session:10000000-0000-4000-8000-000000000001/codex/50000000-0000-4000-8000-000000000004, user, until 2026-07-15T10:01:00.000Z',
      ],
      id: 'engine.work-commands/links',
      project: (observation) => {
        const names = tasksIn(observation);
        return rowsWith(
          observation,
          'work_thread_links',
          ({ detached_at: at, thread_id: id = null }) => names.get(id) === 'Written again' || text(at) >= instant(0),
        )
          .map(
            ({ detached_at: at, link_key: key, provenance, thread_id: id = null }) =>
              `${names.get(id) ?? text(id).slice(-2)}: ${key}, ${provenance}${at === null ? '' : `, until ${at}`}`,
          )
          .toSorted(byCodeUnit);
      },
    },
    {
      expected: [
        'Change of a ticket: combined, jira:default/SHOP-24, Combined into “Ticket of a change”',
        'Change of a ticket: follow-state, following to waiting',
        'Change of a ticket: follow-state, waiting to following',
        'Change of a ticket: link-added, branch:github.com/example/shop@change-23, Head branch of github.com/example/shop#23',
        'Change of a ticket: separated, Separated from “Ticket of a change”',
        'Full: created, nothing to following',
        'Full: follow-state, following to waiting',
        'Ticket of a change: combined, jira:default/SHOP-24, Combined 1 task: “Change of a ticket”',
        'Ticket of a change: follow-state, following to waiting',
        'Ticket of a change: follow-state, waiting to following',
        'Ticket of a change: note',
        'Ticket of a change: separated, Separated 1 task',
        'Written again: created, nothing to following',
        'Written again: follow-state, done to following, Needed after all',
        'Written again: follow-state, following to waiting',
        'Written again: follow-state, waiting to done, Not needed, A review is open',
        'Written again: link-added, branch:github.com/example/shop@feature/one',
        'Written again: link-added, session:10000000-0000-4000-8000-000000000001/codex/50000000-0000-4000-8000-000000000004',
        'Written again: link-detached, session:10000000-0000-4000-8000-000000000001/codex/50000000-0000-4000-8000-000000000004',
        'Written again: link-detached, session:10000000-0000-4000-8000-000000000001/codex/50000000-0000-4000-8000-000000000004',
        'Written again: note',
        'Written again: note, Ask the others first',
        'Written again: renamed, Written again',
      ],
      id: 'engine.work-commands/history',
      project: (observation) => {
        const names = tasksIn(observation);
        return rowsWith(
          observation,
          'work_thread_events',
          (row) => names.has(row.thread_id ?? null) && text(row.at) >= instant(0),
        )
          .map((row) => `${names.get(row.thread_id ?? null)}: ${eventOf(row)}`)
          .toSorted(byCodeUnit);
      },
    },
    {
      expected: {
        'jira:default/SHOP-32': { assigned: 0, dismissed: null, seen: '2026-07-11T09:00:00.000Z' },
        'jira:default/SHOP-99': {
          assigned: 0,
          dismissed: '2026-07-15T10:01:00.000Z',
          seen: '2026-07-15T10:01:00.000Z',
        },
        'jira:default/SHOP-30': {
          assigned: 1,
          dismissed: '2026-07-15T10:01:00.000Z',
          seen: '2026-07-12T09:00:00.000Z',
        },
        'jira:default/SHOP-14': { assigned: 1, dismissed: null, seen: '2026-07-12T09:00:00.000Z' },
        'jira:default/SHOP-31': { assigned: 1, dismissed: null, seen: '2026-07-12T09:00:00.000Z' },
      },
      id: 'engine.work-commands/tickets',
      project: (observation) =>
        Object.fromEntries(
          rowsOf(observation, AFTERWARDS, 'work_jira_intake').map((row) => [
            text(row.link_key),
            { assigned: row.assigned ?? null, dismissed: row.dismissed_at ?? null, seen: row.first_seen_at ?? null },
          ]),
        ),
    },
    {
      expected: {
        combinations: [
          'jira:default/SHOP-21, 2026-07-14T10:00:00.000Z, null',
          'jira:default/SHOP-24, 2026-07-15T10:02:00.000Z, 2026-07-15T10:02:00.000Z',
        ],
        commands: [FIRST, LATER, TOGETHER].reduce((sum, asked) => sum + Object.keys(asked).length, 0),
      },
      id: 'engine.work-commands/kept',
      project: (observation) => ({
        combinations: rowsOf(observation, AFTERWARDS, 'work_thread_combinations').map(
          ({ combined_at: combined, separated_at: apart, ticket_key: ticket }) => `${ticket}, ${combined}, ${apart}`,
        ),
        commands: rowsWith(observation, 'work_thread_commands', ({ command_id: id }) => text(id) >= idOf(0)).length,
      }),
    },
  ],
  fixture: {
    files: { ...machineFiles, ...prepared('work-tasks', WITHOUT_PLACES) },
    id: 'engine.work-commands',
    tools: {},
    version: 1,
  },
  id: 'engine.work-commands',
  perform: async ({ play }) => {
    const ask = (name: string, parts: readonly Part[], minute: number): Promise<JsonValue> =>
      play(
        name,
        {
          besideEngine: true,
          kind: 'steps',
          steps: Object.fromEntries(parts.map((part) => [part, stepOf(part)])),
        },
        instant(minute),
      );
    await ask('each', ENDS, 1);
    await ask('together', ['together'], 2);
    await play(AFTERWARDS, { kind: 'store' }, instant(2));
    await ask('refused', ['refused'], 3);
    // The engine that answers is another one.
    await ask('again', ['again'], 4);
  },
};
