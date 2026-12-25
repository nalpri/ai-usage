import { byCodeUnit, type JsonValue } from '../digest';
import { type Observation, recordOf, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { listIn, pick, type Row, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { machineFiles } from './synthetic';
import {
  AS_OTHERS_WROTE,
  ASKED,
  CUT_NAME,
  identifiersOf,
  LONG_NAME,
  LONG_NAME_OF_KEPT,
  LONG_OPEN_THINGS,
  long,
  NAMES_AT_THE_LIMIT,
  type Part,
  pullInCapitals,
  stepOf,
} from './work-command-inputs';
import { prepared } from './work-stores';
import { numbered, sessionKey } from './work-writes';

const instant = (minute: number): string => new Date(Date.UTC(2026, 6, 15, 10, minute)).toISOString();

/** What came of a command, in a few words. */
const wordsOf = (result: JsonValue): string => {
  const said = (field: string) => valueAt(result, [field]) ?? null;
  return said('ok') === true
    ? `${said('applied') === true ? 'done' : 'nothing to do'}, ${said('followRevision')}`
    : [said('failure'), said('currentRevision'), said('message')].join(', ');
};

/** What the engine was told to do, and what came of each. */
const toldOf = (observation: Observation, action: string, part: Part): Readonly<Record<string, JsonValue>> => {
  const step = valueAt(recordOf(observation, action).result, ['steps', part]) ?? null;
  // Only what the engine took has an end.
  const ends = Array.isArray(valueAt(step, ['ends'])) ? (valueAt(step, ['ends']) as JsonValue[]).values() : undefined;
  return Object.fromEntries(
    Object.keys(ASKED[part]).map((name, position) => {
      const response = valueAt(step, ['responses', position]) ?? null;
      if (valueAt(response, ['body', 'ok']) !== true) {
        const code = valueAt(response, ['body', 'error', 'code']) ?? null;
        return [name, `${valueAt(response, ['status']) ?? null}, ${code}`];
      }
      const end = valueAt(ends?.next().value ?? null, [0]) ?? null;
      const result = valueAt(end, ['output', 'result']) ?? null;
      const told = result === null ? (valueAt(end, ['error', 'code']) ?? null) : wordsOf(result);
      return [name, valueAt(response, ['body', 'admission']) === 'coalesced' ? `one with it: ${told}` : told];
    }),
  );
};

const FIRST_ONES = ['first', 'later', 'everywhere'] as const;
const COMBINED = ['together', 'ofMore', 'lastly'] as const;
const KEPT = [...FIRST_ONES, ...COMBINED] as const;
const AFTERWARDS = 'store-together';
const text = (value: JsonValue | undefined): string => (typeof value === 'string' ? value : '');
/** The rows of a table that are meant, as the store holds them after all these commands. */
const rowsWith = (observation: Observation, table: string, isMeant: (row: Row) => boolean): Row[] =>
  rowsOf(observation, AFTERWARDS, table).filter(isMeant);

/** The answer that is kept of each command that was sent, by the identifier of the command. */
const keptIn = (observation: Observation): ReadonlyMap<JsonValue, string> =>
  new Map(
    rowsWith(observation, 'work_thread_commands', ({ command_id: id }) => text(id) >= numbered(4, 9000)).map(
      ({ command_id: id = null, result_json: result = null }) => [id, wordsOf(valueAt(result, ['json']) ?? null)],
    ),
  );

/** The tasks that are looked at, by their names. */
const LOOKED_AT = [
  'Change of a ticket',
  'Combined into it',
  'Files in a checkout',
  'Full',
  LONG_NAME_OF_KEPT,
  'Nearly full',
  'Ticket of a change',
  'Ticket with the testers',
  'Written again',
] as const;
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
        'a task with nearly as many links': 'done, 1',
        'a review of the longest words': 'done, 1',
        'a task as the page writes it': 'done, 1',
        'another wait before the end of that one': 'invalid-transition, 2, This follow-state transition is not allowed',
        'a name of a task that waits': 'done, 2',
        'what it waits for': 'done, 2',
        'an end that says all that it can': 'done, 2',
        // The state changed since, which counts before what the new one allows.
        'that end again': 'revision-conflict, 2, The follow state changed since this command was prepared',
        'an end after the end': 'invalid-transition, 2, This follow-state transition is not allowed',
        'followed as it is': 'invalid-transition, 1, This follow-state transition is not allowed',
        'a wait for a request of another task': 'done, 2',
        'a note on a task that ended': 'done, 2',
        'a request of another task, after the end': 'done, 2',
        'a branch with the sign that ends its repository': 'done, 2',
        'a Session below a folder': 'done, 1',
        'a link that was taken away, again': 'done, 1',
        'the one before it': 'nothing to do, 1',
        'no word of a note': 'done, 1',
        'no note where there is none': 'nothing to do, 1',
        'a request that an old version wrote': 'nothing to do, 1',
        'a wait for somebody, without a link': 'done, 2',
        'that request taken away': 'done, 2',
        'a task of another machine': 'done, 1',
        'a link that the full task has': 'nothing to do, 2',
        'one link less': 'done, 1',
        'the last link that it can have': 'done, 1',
        'an unknown ticket that somebody wants': 'done, 1',
        'a ticket that was not put aside': 'nothing to do, 1',
        'a ticket of another site': 'done, 1',
        'a separation of nothing, as it was not':
          'revision-conflict, 2, The task changed since this command was prepared',
        'a request for the review': 'done, 1',
        'one more for a combination': 'done, 1',
        'with those that are combined':
          'invalid-transition, 2, “Kept for both” is already part of a combination. “Combined into it” is already part of a combination.',
        'into one that is combined':
          'task-combined, 2, This task was combined into “Kept for both”; act on that task or separate it first.',
        'one that is combined apart':
          'task-combined, 2, This task was combined into “Kept for both”; act on that task or separate it first.',
        'the same number in other digits': 'done, 2',
        'a name of a task that ended': 'done, 2',
        'its request after the end': 'done, 2',
        'a state that is still to come':
          'revision-conflict, 1, The follow state changed since this command was prepared',
        'a wait since a moment of another zone': 'done, 2',
        'a wait for what is no key': 'done, 2',
        'a note alone': 'done, 1',
        'the name that it has': 'nothing to do, 1',
        'the note that it has': 'nothing to do, 1',
        'a wait of one that is combined, as it was not':
          'task-combined, 2, This task was combined into “Kept for both”; act on that task or separate it first.',
        'eight of one ticket':
          'stale-preview, 1, The tasks following this ticket changed since the preview; review the combination again.',
      },
      id: 'engine.work-commands/each',
      project: (observation) => Object.assign({}, ...FIRST_ONES.map((part) => toldOf(observation, 'each', part))),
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
        'a note of the one that waits': 'done, 2',
        // Everything that is in the way of one, and then of the other.
        'with a note and a wait':
          'invalid-transition, 1, “Ticket of a change” has a note; move or clear it first. “Change of a ticket” is Waiting; resume following it first. “Change of a ticket” has a note; move or clear it first.',
        'it waits no more': 'done, 3',
        'the note is gone': 'done, 1',
        'as the one that keeps the other was not':
          'revision-conflict, 1, “Ticket of a change” changed since the preview',
        'the other one is gone, too': 'done, 3',
        'for the ticket of another site':
          'stale-preview, 1, The tasks following this ticket changed since the preview; review the combination again.',
        'as they are': 'done, 2',
        'the one that is kept in the other':
          'task-combined, 4, This task was combined into “Ticket of a change”; act on that task or separate it first.',
        'a wait for what the other one brought': 'done, 3',
        'apart as it was not': 'revision-conflict, 3, The task changed since this command was prepared',
        'apart while it waits':
          'invalid-transition, 3, This task waits on a link that would leave with a separated task; change the wait first.',
        'apart while it waits, again':
          'invalid-transition, 3, This task waits on a link that would leave with a separated task; change the wait first.',
        'that request for the one that waits': 'done, 3',
        'that request of both': 'done, 3',
        'apart while it waits for what was taken away':
          'invalid-transition, 3, This task waits on a link that would leave with a separated task; change the wait first.',
        'no wait': 'done, 4',
        'a link of both': 'done, 2',
        apart: 'done, 5',
        'apart again': 'invalid-transition, 5, No task is combined into this one',
        'its ticket': 'done, 1',
        'a long name of the one that keeps': 'done, 1',
        'the ticket of another one': 'done, 1',
        'the other one waits': 'done, 2',
        'and waits no more': 'done, 3',
        'without one of them':
          'stale-preview, 1, The tasks following this ticket changed since the preview; review the combination again.',
        'with one more than follow it':
          'stale-preview, 1, The tasks following this ticket changed since the preview; review the combination again.',
        // The first of them that changed is named, with its own revision, before anybody asks who keeps the others.
        'as two of them were not, into another one':
          'revision-conflict, 1, “Ticket with the testers” changed since the preview',
        'three of them, as one was not': 'revision-conflict, 3, “Ready to merge” changed since the preview',
        'three of them, into another one':
          'stale-preview, 1, Another task now keeps this combination; review it again.',
        'three of them': 'done, 2',
        'a branch that another one has': 'done, 2',
        'one of three by its own': `task-combined, 4, This task was combined into “${LONG_NAME_OF_KEPT}”; act on that task or separate it first.`,
        'a wait for what is its own': 'done, 3',
        'three apart, as they were not': 'revision-conflict, 3, The task changed since this command was prepared',
        'three apart': 'done, 4',
        'by its own again': 'done, 3',
        'its request is gone': 'done, 3',
        'with the one that lost its request':
          'stale-preview, 4, The tasks following this ticket changed since the preview; review the combination again.',
        'the ticket of a task': 'done, 1',
        'the ticket of an older one': 'done, 1',
        'the ticket of a review': 'done, 1',
        'a Session of the task': 'done, 1',
        'it goes': 'done, 1',
        'it is back': 'done, 1',
        'another ticket of the task': 'done, 1',
        'the ticket of one of another machine': 'done, 1',
        'with one of another machine': 'not-found, 1, A task of this combination was not found',
        'with a review': `invalid-transition, 1, “${CUT_NAME}” is a review; a review stays its own task.`,
        'refused in too many words': 'command-failed',
        'the end of the review': 'done, 2',
        'a Session that only one of them wants': 'done, 1',
        'with the Session that only one wants': `invalid-transition, 1, ${sessionKey('codex', 4)} is detached from one task but active on another.`,
        'the Session that nobody wants': 'done, 1',
        'into the older one': 'done, 2',
        'that Session for both': 'done, 2',
        'a Session of the other one': 'done, 2',
        'a wait for the ticket': 'done, 3',
        'two apart': 'done, 4',
        'the ticket is awaited no more': 'done, 5',
        'together again': 'done, 6',
        'a wait in words': 'done, 7',
        'apart while it waits in words': 'done, 8',
        'the ticket of the nearly full one': 'done, 1',
        'more links than one task can have': 'invalid-transition, 1, Together they hold more than 64 links.',
        'the end of one that had too many': 'done, 2',
        'the same ticket for one without a link': 'done, 1',
        'as many links as one task can have': 'done, 2',
        'one link more for the one that keeps': 'done, 2',
        'a Session that the other one lost': 'nothing to do, 2',
        'the end of one that keeps another': 'done, 3',
        'apart after the end': 'done, 4',
        'the ticket that Jira made it of': 'done, 1',
        // Its origin does not count once somebody took the ticket away from it.
        'with the one that has it no more':
          'stale-preview, 1, The tasks following this ticket changed since the preview; review the combination again.',
        'that ticket once more': 'done, 1',
        // What was taken away once stays taken away, also when it is linked again.
        'with the one that has it once more':
          'stale-preview, 1, The tasks following this ticket changed since the preview; review the combination again.',
        'a ticket that nobody wants, a minute later': 'nothing to do, 1',
        'a request of the other one': 'done, 2',
        'a long name': 'done, 2',
        'refused in as many words as an answer can have': `task-combined, 2, This task was combined into “${NAMES_AT_THE_LIMIT[0]}”; act on that task or separate it first.`,
        'a name of one letter more': 'done, 2',
        'refused in one word too many': 'command-failed',
        'apart after a day': 'done, 3',
      },
      id: 'engine.work-commands/together',
      project: (observation) => Object.assign({}, ...COMBINED.map((part) => toldOf(observation, 'together', part))),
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
          'the whole request': 'nothing to do, 1',
        },
      },
      id: 'engine.work-commands/again',
      project: (observation) => ({
        stored: recordOf(observation, 'again').stored,
        told: toldOf(observation, 'again', 'again'),
      }),
    },
    {
      expected: { statuses: Object.keys(ASKED.refused).map(() => 400), stored: 'unchanged' },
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
        // It was combined the day before.
        'Combined into it': {
          follow_state: 'following',
          follow_revision: 3,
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
        'Files in a checkout': {
          follow_state: 'done',
          follow_revision: 2,
          done_at: '2026-07-15T10:01:00.000Z',
          done_reason: long(512),
          objective: null,
          updated_at: '2026-07-15T10:01:00.000Z',
          waiting_for: null,
          waiting_on_json: null,
        },
        [LONG_NAME_OF_KEPT]: {
          follow_state: 'waiting',
          follow_revision: 4,
          done_at: null,
          done_reason: null,
          objective: null,
          updated_at: '2026-07-15T10:02:00.000Z',
          waiting_for: null,
          // It is kept as it was asked.
          waiting_on_json: {
            json: { kind: 'pull-request-review', linkKey: pullInCapitals(3), since: '2026-07-15T09:00:00.000Z' },
          },
        },
        'Nearly full': {
          follow_state: 'following',
          follow_revision: 3,
          done_at: null,
          done_reason: null,
          objective: null,
          updated_at: '2026-07-15T10:02:00.000Z',
          waiting_for: null,
          waiting_on_json: null,
        },
        'Ticket with the testers': {
          follow_state: 'following',
          follow_revision: 3,
          done_at: null,
          done_reason: null,
          objective: null,
          updated_at: '2026-07-15T10:02:00.000Z',
          waiting_for: null,
          waiting_on_json: null,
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
        '08: jira:default/SHOP-8, user, until 2026-07-15T10:01:00.000Z',
        '09: github.com/example/shop#9, user, until 2026-07-15T10:01:00.000Z',
        '11: github.com/Example/Shop#11, user, until 2026-07-15T10:01:00.000Z',
        '14: jira:default/SHOP-14, origin, until 2026-07-15T10:02:00.000Z',
        '17: session:10000000-0000-4000-8000-000000000001/codex/50000000-0000-4000-8000-000000000004, user, until 2026-07-15T10:02:00.000Z',
        '17: session:10000000-0000-4000-8000-000000000001/codex/50000000-0000-4000-8000-000000000010, user, until 2026-07-15T10:02:00.000Z',
        '17: session:10000000-0000-4000-8000-000000000001/codex/50000000-0000-4000-8000-000000000010, user, until 2026-07-15T10:02:00.000Z',
        '19: session:10000000-0000-4000-8000-000000000001/codex/folder/50000000-0000-4000-8000-000000000005, user, until 2026-07-15T10:01:00.000Z',
        '21: jira:default/SHOP-21, origin, until 2026-07-15T10:02:00.000Z',
        '25: session:10000000-0000-4000-8000-000000000001/codex/50000000-0000-4000-8000-000000000006, user, until 2026-07-15T10:01:00.000Z',
        '27: session:10000000-0000-4000-8000-000000000001/codex/50000000-0000-4000-8000-000000000004, user, until 2026-07-15T10:02:00.000Z',
        '27: session:10000000-0000-4000-8000-000000000001/codex/50000000-0000-4000-8000-000000000010, user, until 2026-07-15T10:02:00.000Z',
        'Change of a ticket: github.com/example/shop#23, user, until 2026-07-15T10:02:00.000Z',
        'Combined into it: jira:default/SHOP-21, user, until 2026-07-15T10:02:00.000Z',
        'Nearly full: session:10000000-0000-4000-8000-000000000001/codex/50000000-0000-4000-8000-000000000009, user, until 2026-07-15T10:01:00.000Z',
        'Ticket of a change: github.com/example/shop#23, user, until 2026-07-15T10:02:00.000Z',
        'Ticket with the testers: github.com/example/shop#15, user, until 2026-07-15T10:02:00.000Z',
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
        'Change of a ticket: note',
        'Change of a ticket: note, Synthetic note',
        'Change of a ticket: separated, Separated from “Ticket of a change”',
        `Combined into it: separated, Separated from “${NAMES_AT_THE_LIMIT[1]}”`,
        `${LONG_NAME_OF_KEPT}: combined, jira:default/SHOP-15, Combined 2 tasks: “Ticket with the testers”, “Ready to merge”`,
        `${LONG_NAME_OF_KEPT}: follow-state, following to waiting`,
        `${LONG_NAME_OF_KEPT}: link-added, branch:github.com/example/shop@change-3, Head branch of github.com/example/shop#3`,
        `${LONG_NAME_OF_KEPT}: link-added, branch:github.com/example/shop@change-4`,
        `${LONG_NAME_OF_KEPT}: link-added, jira:default/SHOP-15`,
        `${LONG_NAME_OF_KEPT}: renamed, ${LONG_NAME_OF_KEPT}`,
        `${LONG_NAME_OF_KEPT}: separated, Separated 2 tasks`,
        `Files in a checkout: follow-state, following to done, ${long(512)}, ${LONG_OPEN_THINGS.join(', ')}`,
        'Full: created, nothing to following',
        'Full: follow-state, following to waiting',
        'Nearly full: combined, jira:default/SHOP-61, Combined into “Nothing is known”',
        'Nearly full: created, nothing to following',
        'Nearly full: link-added, github.com/example/shop#400',
        'Nearly full: link-detached, session:10000000-0000-4000-8000-000000000001/codex/50000000-0000-4000-8000-000000000009',
        'Nearly full: separated, Separated from “Nothing is known”',
        'Ticket of a change: combined, jira:default/SHOP-24, Combined 1 task: “Change of a ticket”',
        'Ticket of a change: follow-state, following to waiting',
        'Ticket of a change: follow-state, waiting to following',
        'Ticket of a change: link-added, github.com/example/shop#23',
        'Ticket of a change: link-detached, github.com/example/shop#23',
        'Ticket of a change: note',
        'Ticket of a change: separated, Separated 1 task',
        `Ticket with the testers: combined, jira:default/SHOP-15, Combined into “${LONG_NAME_OF_KEPT}”`,
        'Ticket with the testers: link-added, branch:github.com/example/shop@owner/SHOP-15/fix, Head branch of github.com/example/shop#15',
        'Ticket with the testers: link-detached, github.com/example/shop#15',
        'Ticket with the testers: note, By its own',
        `Ticket with the testers: separated, Separated from “${LONG_NAME_OF_KEPT}”`,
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
        'jira:default/SHOP-98': { assigned: 0, dismissed: null, seen: '2026-07-15T10:01:00.000Z' },
        'jira:other/SHOP-30': {
          assigned: 0,
          dismissed: '2026-07-15T10:01:00.000Z',
          seen: '2026-07-15T10:01:00.000Z',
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
          'jira:default/SHOP-21, 2026-07-14T10:00:00.000Z, 2026-07-15T10:02:00.000Z',
          'jira:default/SHOP-24, 2026-07-15T10:02:00.000Z, 2026-07-15T10:02:00.000Z',
          'jira:default/SHOP-15, 2026-07-15T10:02:00.000Z, 2026-07-15T10:02:00.000Z',
          'jira:default/SHOP-15, 2026-07-15T10:02:00.000Z, 2026-07-15T10:02:00.000Z',
          'jira:default/SHOP-60, 2026-07-15T10:02:00.000Z, 2026-07-15T10:02:00.000Z',
          'jira:default/SHOP-60, 2026-07-15T10:02:00.000Z, 2026-07-15T10:02:00.000Z',
          'jira:default/SHOP-61, 2026-07-15T10:02:00.000Z, 2026-07-15T10:02:00.000Z',
        ],
        // Two more were sent under identifiers of their own.
        commands: KEPT.reduce((sum, part) => sum + Object.keys(ASKED[part]).length, 2),
        // The engine had no room for the words of these two, and told of commands that failed.
        otherwise: {
          'refused in one word too many': `task-combined, 2, This task was combined into “${NAMES_AT_THE_LIMIT[1]}”; act on that task or separate it first.`,
          'refused in too many words': `revision-conflict, 1, “${LONG_NAME}” changed since the preview`,
        },
      },
      id: 'engine.work-commands/kept',
      project: (observation) => ({
        combinations: rowsOf(observation, AFTERWARDS, 'work_thread_combinations').map(
          ({ combined_at: combined, separated_at: apart, ticket_key: ticket }) => `${ticket}, ${combined}, ${apart}`,
        ),
        commands: keptIn(observation).size,
        otherwise: Object.fromEntries(
          KEPT.flatMap((part) => {
            const told = toldOf(observation, FIRST_ONES.some((first) => first === part) ? 'each' : 'together', part);
            return [...identifiersOf(part)].map(([name, id]) => [name, told[name], keptIn(observation).get(id)]);
          })
            .filter(([, told, kept]) => told !== kept)
            .map(([name, , kept]) => [name, kept ?? null]),
        ),
      }),
    },
    {
      // The engine knows a request again by its identifier, and a command that was carried out by its own.
      expected: {
        'a command that is none': '400, command-rejected',
        'a right one under the same identifiers': 'done, 1',
        'the same request once more': 'one with it: done, 1',
        'another command in the same request': '200, command-rejected',
        'the same command for something else': '200, command-rejected',
        'the same command in another request': 'nothing to do, 1',
        'the longest request': 'done, 1',
        'one byte more': '413, request-too-large',
      },
      id: 'engine.work-commands/identified',
      project: (observation) => toldOf(observation, 'each', 'identified'),
    },
  ],
  fixture: {
    files: { ...machineFiles, ...prepared('work-tasks', `${WITHOUT_PLACES};${AS_OTHERS_WROTE}`) },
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
    await ask('each', [...FIRST_ONES, 'identified'], 1);
    await ask('together', COMBINED, 2);
    await play(AFTERWARDS, { kind: 'store' }, instant(2));
    await ask('refused', ['refused'], 3);
    // The engine that answers is another one.
    await ask('again', ['again'], 4);
  },
};
