import { byCodeUnit, type JsonValue } from '../digest';
import { type Observation, type ProcedureCall, recordOf, type Step, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { pick, type Row, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { machineFiles } from './synthetic';
import { prepared, WITHOUT_PLACES } from './work-stores';
import { TASK } from './work-tasks';
import { issueKey, linkOfTask, numbered, pullKey, sessionKey, taskId } from './work-writes';

/** What the page asks, by what it is about. Each is a command with an identifier of its own, unless it has one. */
type Asked = Readonly<Record<string, Row>>;

/** The page takes the blanks around a name away. The server takes it as it is. */
const NAME = '  Another name  ';
/** The task that is made first, as the answer told of it. */
const MADE = '<from made: answers/0/value/threadId>';
const onTask = (op: string, threadId: string, told: Row): Row => ({ op, threadId, ...told });
const follow = (expectedRevision: number, to: string, told: Row = {}): Row =>
  onTask('set-follow-state', MADE, { expectedRevision, to, ...told });
const rename = (threadId: string, title: string): Row => onTask('rename', threadId, { title });
/** What the page sends once more when it did not hear the answer. */
const WAIT = onTask('set-follow-state', MADE, {
  acknowledgedRemainders: [],
  commandId: numbered(4, 9900),
  expectedRevision: 1,
  reason: null,
  to: 'waiting',
  waitingFor: 'The words of a reviewer',
  waitingOn: null,
});

export const COMMANDS = {
  made: {
    'a task': {
      intent: 'change',
      links: [{ key: issueKey('SHOP-40'), kind: 'jira-issue' }],
      objective: 'What it is for',
      op: 'create',
      projectLabel: 'example/shop',
      title: 'Written on the page',
    },
  },
  changed: {
    'a request': onTask('link', MADE, { key: 'github.com/Example/Shop#40', kind: 'pull-request' }),
    'a note': onTask('set-note', MADE, { note: '  The first line\nand the second  ' }),
    'another name': rename(MADE, NAME),
    'a wait': WAIT,
    'the same wait once more': WAIT,
    'a state that somebody else changed': follow(1, 'done'),
    'followed again': follow(2, 'following'),
    'the end': follow(3, 'done', { acknowledgedRemainders: ['A review is open'], reason: 'Not needed' }),
    'a wait after the end': follow(4, 'waiting'),
    'taken up again': follow(4, 'following', { reason: 'Needed after all' }),
    'a wait for a review': follow(5, 'waiting', {
      // Written as the application writes an instant, when it is stored.
      waitingOn: { kind: 'pull-request-review', linkKey: pullKey(40), since: '2026-07-15T11:30:00+02:00' },
    }),
  },
  known: {
    'a task that nobody knows': rename(TASK.unknown, 'Nobody'),
    'a link that is taken away': onTask('detach-link', TASK.cost, { linkId: linkOfTask(25, 0) }),
    'a Session that was never linked': onTask('detach-session', TASK.cost, { key: sessionKey('codex', 4) }),
    'a ticket that nobody wants': { dismissed: true, key: issueKey('SHOP-30'), op: 'dismiss-intake' },
    'a note that is taken away': onTask('set-note', taskId(24), { note: null }),
    'two tasks of a ticket': onTask('combine', taskId(24), {
      participants: [24, 23].map((task) => ({ expectedRevision: 1, threadId: taskId(task) })),
      ticketKey: issueKey('SHOP-24'),
    }),
    'one of them': rename(taskId(23), 'Not by its own'),
    'both by themselves': onTask('separate', taskId(24), { expectedRevision: 2 }),
  },
  /** None of these is a command, and the engine hears of none. */
  refused: {
    'one that nobody knows': { op: 'remove', threadId: TASK.cost },
    'one without a number of its own': { ...rename(TASK.cost, 'Never'), commandId: 'first' },
    'no name': rename(TASK.cost, ' \n'),
    'a name that is too long': rename(TASK.cost, 'x'.repeat(201)),
    'a revision that no task has': onTask('separate', TASK.cost, { expectedRevision: 0 }),
    'a request that is none': onTask('link', TASK.cost, { key: issueKey('SHOP-1'), kind: 'pull-request' }),
    'something to wait for of one that is followed': follow(6, 'following', { waitingFor: 'A word' }),
    'one task with itself': onTask('combine', TASK.cost, {
      participants: [{ expectedRevision: 1, threadId: TASK.cost }],
      ticketKey: issueKey('SHOP-24'),
    }),
  },
} as const satisfies Readonly<Record<string, Asked>>;
type Part = keyof typeof COMMANDS;
const PARTS = Object.keys(COMMANDS) as Part[];

const FIRST_NUMBER = { changed: 9820, known: 9840, made: 9800, refused: 9860 } as const satisfies Record<Part, number>;
const identified = (part: Part, position: number, asked: Row): Row => ({
  commandId: numbered(4, FIRST_NUMBER[part] + position),
  ...asked,
});
const stepOf = (part: Part): Step => ({
  calls: Object.values<Row>(COMMANDS[part]).map(
    (command, position): ProcedureCall => ({
      input: identified(part, position, command),
      procedure: 'workThreads.command',
    }),
  ),
  kind: 'procedures',
});

/** What the page is told of each: what was done and the revision then, or why it was not. */
const toldOf = (observation: Observation, part: Part): Readonly<Record<string, JsonValue>> =>
  Object.fromEntries(
    Object.keys(COMMANDS[part]).map((name, position) => {
      const answer = valueAt(recordOf(observation, 'asked').result, ['steps', part, 'answers', position]) ?? null;
      const said = (...path: string[]) => valueAt(answer, ['value', ...path]) ?? null;
      const status = valueAt(answer, ['status']) ?? null;
      if (status !== 200) {
        return [name, `${status}, ${said('code')}`];
      }
      const words =
        said('ok') === true
          ? [said('applied') === true ? 'done' : 'nothing to do', said('followRevision')]
          : [said('failure'), said('currentRevision'), said('message')];
      return [name, words.join(', ')];
    }),
  );

/** The task that was made, by its last name. */
const madeIn = (observation: Observation): Row =>
  rowsOf(observation, 'store', 'work_threads').find(({ title }) => title === NAME) ?? {};
const ofTheTask = (observation: Observation, table: string): Row[] => {
  const { thread_id: made } = madeIn(observation);
  return rowsOf(observation, 'store', table).filter(({ thread_id: of }) => made !== undefined && of === made);
};
const happenedIn = (row: Row): string => {
  const said = (field: string) => valueAt(row, ['event_json', 'json', field]) ?? null;
  const states = said('toState') === null ? [] : [`${said('fromState') ?? 'nothing'} to ${said('toState')}`];
  const open = said('acknowledgedRemainders') as readonly JsonValue[];
  return [said('kind'), ...states, said('linkKey'), said('reason'), ...open].filter((word) => word !== null).join(', ');
};
const keptIn = (observation: Observation): string[] => {
  const kept = new Set(rowsOf(observation, 'store', 'work_thread_commands').map(({ command_id: id }) => id));
  return PARTS.flatMap((part) =>
    Object.entries<Row>(COMMANDS[part])
      .filter(([, asked], position) => kept.has(identified(part, position, asked).commandId ?? null))
      .map(([name]) => name),
  );
};

/** Whoever changes a task on the page tells the web server, which lets the engine do it and says what came of it. */
export const webWorkCommands: Scenario = {
  cases: [
    ...sharedCases('web.work-commands'),
    {
      expected: {
        'a task': 'done, 1',
        'a request': 'done, 1',
        'a note': 'done, 1',
        'another name': 'done, 1',
        'a wait': 'done, 2',
        'the same wait once more': 'nothing to do, 2',
        'a state that somebody else changed':
          'revision-conflict, 2, The follow state changed since this command was prepared',
        'followed again': 'done, 3',
        'the end': 'done, 4',
        'a wait after the end': 'invalid-transition, 4, This follow-state transition is not allowed',
        'taken up again': 'done, 5',
        'a wait for a review': 'done, 6',
        'a task that nobody knows': 'not-found, , The work thread was not found',
        'a link that is taken away': 'done, 1',
        'a Session that was never linked': 'done, 1',
        'a ticket that nobody wants': 'done, 1',
        'a note that is taken away': 'done, 1',
        'two tasks of a ticket': 'done, 2',
        'one of them':
          'task-combined, 2, This task was combined into “Ticket of a change”; act on that task or separate it first.',
        'both by themselves': 'done, 3',
        ...Object.fromEntries(Object.keys(COMMANDS.refused).map((name) => [name, '400, BAD_REQUEST'])),
      },
      id: 'web.work-commands/told',
      project: (observation) => Object.assign({}, ...PARTS.map((part) => toldOf(observation, part))),
    },
    {
      expected: {
        task: {
          intent: 'change',
          note: '  The first line\nand the second  ',
          objective: 'What it is for',
          project_label: 'example/shop',
          title: NAME,
          waiting_on_json: {
            json: { kind: 'pull-request-review', linkKey: pullKey(40), since: '2026-07-15T09:30:00.000Z' },
          },
        },
        // All of it happened in one moment, and is told in the order of the words here.
        history: [
          'created, nothing to following',
          'follow-state, done to following, Needed after all',
          'follow-state, following to done, Not needed, A review is open',
          'follow-state, following to waiting',
          'follow-state, following to waiting',
          'follow-state, waiting to following',
          'link-added, github.com/example/shop#40',
          'note,   The first line\nand the second  ',
          'renamed,   Another name  ',
        ],
        links: [`jira-issue ${issueKey('SHOP-40')}`, `pull-request ${pullKey(40)}`],
        kept: PARTS.filter((part) => part !== 'refused').flatMap((part) => Object.keys(COMMANDS[part])),
      },
      id: 'web.work-commands/stored',
      project: (observation) => ({
        task: pick(madeIn(observation), ['intent', 'note', 'objective', 'project_label', 'title', 'waiting_on_json']),
        history: ofTheTask(observation, 'work_thread_events').map(happenedIn).sort(byCodeUnit),
        links: ofTheTask(observation, 'work_thread_links')
          .map(({ kind = null, link_key: key = null }) => `${kind} ${key}`)
          .sort(byCodeUnit),
        // The answer to a command is kept, also when it was not done. The engine heard of no other.
        kept: keptIn(observation),
      }),
    },
  ],
  fixture: {
    files: { ...machineFiles, ...prepared('work-tasks', WITHOUT_PLACES) },
    id: 'web.work-commands',
    tools: {},
    version: 1,
  },
  id: 'web.work-commands',
  perform: async ({ play }) => {
    const at = '2026-07-15T10:00:00.000Z';
    const steps = Object.fromEntries(PARTS.map((part) => [part, stepOf(part)]));
    await play('asked', { besideEngine: true, kind: 'steps', steps }, at);
    await play('store', { kind: 'store' }, at);
  },
};
