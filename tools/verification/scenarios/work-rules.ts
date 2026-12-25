import type { Row } from './projections';
import type { Situation } from './work-situations';
import {
  type Change,
  checkout,
  closed,
  declares,
  detached,
  ended,
  failedCheckout,
  failedPull,
  followedAgain,
  issue,
  issueKey,
  july,
  linked,
  linkOfTask,
  merged,
  milestones,
  OTHER,
  pull,
  pullKey,
  sessionKey,
  type Task,
  task,
  waits,
} from './work-writes';

/** A task that follows the one request of its number, about which GitHub says this. */
const ofRequest = (number: number, title: string, change: Row = {}, more: Partial<Task> = {}): Situation => ({
  facts: [pull(number, change)],
  tasks: task({ links: [pullKey(number)], number, title, ...more }),
});

const LONG_AGO = { createdAt: july(2), updatedAt: july(4) };

/** Requests that differ in one thing each from one that can be merged. */
const REQUESTS: readonly Situation[] = [
  ofRequest(54, 'Behind its base', { mergeStateStatus: 'BEHIND' }),
  ofRequest(55, 'A review asked of its owner', { discoveryRole: 'review-requested' }),
  ofRequest(56, 'Without checks', { checksRollup: null }),
  ofRequest(57, 'With checks that are not needed', { mergeStateStatus: 'UNSTABLE' }),
  ofRequest(58, 'Changes and open threads', { reviewDecision: 'CHANGES_REQUESTED', unresolvedReviewThreads: 2 }),
  // See `unreadableRequest`.
  ofRequest(89, 'A request that nobody can read'),
  ofRequest(60, 'A draft with checks', { checksRollup: 'pending', draft: true }),
  ofRequest(61, 'Threads that nobody counted', {
    history: milestones([july(12), 'closed', 'someone'], [july(12), 'converted-to-draft', 'someone']),
    unresolvedReviewThreads: null,
  }),
  // The last read of it failed, and it was closed by then.
  {
    facts: [pull(62, { ...closed(july(13)), observedAt: july(14) }), failedPull(62, 'network')],
    tasks: task({ links: [pullKey(62)], number: 62, title: 'Closed and then unread' }),
  },
  {
    facts: [
      pull(63, { ...closed(july(4)), createdAt: july(2), observedAt: july(14) }),
      failedPull(63, 'network', { outcomeMessage: 'Away' }),
    ],
    tasks: task({ createdAt: july(1), links: [pullKey(63)], number: 63, title: 'Closed long ago and then unread' }),
  },
];

/** Two requests of one task, of which the first was merged. */
const PAIRS: readonly Situation[] = [
  {
    facts: [pull(64, merged(july(14))), pull(164, closed(july(13)))],
    tasks: task({ links: [pullKey(64), pullKey(164)], number: 64, title: 'Merged and closed' }),
  },
  {
    facts: [pull(65, merged(july(14))), pull(165, { reviewDecision: 'REVIEW_REQUIRED' })],
    tasks: task({ links: [pullKey(65), pullKey(165)], number: 65, title: 'Merged and open' }),
  },
  {
    facts: [pull(66, { ...merged(july(4)), createdAt: july(2) }), pull(166, LONG_AGO)],
    tasks: task({
      createdAt: july(1),
      links: [pullKey(66), pullKey(166)],
      number: 66,
      title: 'Merged and open long ago',
    }),
  },
  {
    facts: [pull(67, merged(july(14)))],
    tasks: task({ links: [pullKey(67), pullKey(167)], number: 67, title: 'Merged and never read' }),
  },
  {
    facts: [pull(68, merged(july(14))), pull(168, { ...closed(july(4)), createdAt: july(2), observedAt: july(5) })],
    tasks: task({ links: [pullKey(68), pullKey(168)], number: 68, title: 'Merged and closed, read long ago' }),
  },
];

/** What is left of a task beside its request, or without one. */
const REMAINING: readonly Situation[] = [
  {
    codex: [
      { lastEventAt: july(14, '08:00'), number: 690, requests: [{ askedAt: july(14, '07:10'), text: 'Go on?' }] },
    ],
    facts: [pull(69, { checksRollup: 'failure' })],
    sessions: [{ endedAt: july(14, '08:00'), number: 690, startedAt: july(14, '07:00'), title: 'Asks with a request' }],
    tasks: task({ links: [pullKey(69), sessionKey('codex', 690)], number: 69, title: 'A question and failing checks' }),
  },
  // Its owner waits for something, and one of its Sessions for its owner.
  {
    codex: [
      {
        lastEventAt: july(14, '08:00'),
        number: 700,
        requests: [
          { askedAt: july(14, '07:10'), text: 'One?' },
          { askedAt: july(14, '07:20'), text: 'Two?' },
        ],
      },
    ],
    sessions: [{ endedAt: july(14, '08:00'), number: 700, startedAt: july(14, '07:00'), title: 'Asks while waiting' }],
    tasks: task({
      changes: [waits(july(13), 'Synthetic')],
      links: [sessionKey('codex', 700)],
      number: 70,
      title: 'Waits and is asked',
    }),
  },
  {
    facts: [pull(71, { ...merged(july(4)), createdAt: july(2) }), issue('SHOP-71', { updatedAt: july(4) })],
    tasks: task({
      createdAt: july(1),
      links: [pullKey(71), issueKey('SHOP-71')],
      number: 71,
      title: 'Merged long ago with an open ticket',
    }),
  },
  {
    facts: [issue('SHOP-72', { statusCategory: null })],
    tasks: task({ links: [issueKey('SHOP-72')], number: 72, title: 'A status that Jira does not group' }),
  },
  // The application follows the branch by itself, as nobody else does, and has another task for it.
  {
    facts: [checkout('/work/alone', { ahead: null, behind: null, branch: 'alone', upstream: null })],
    sessions: [
      {
        branches: ['alone'],
        endedAt: july(13, '08:00'),
        harness: 'claude',
        number: 730,
        place: '/work/alone',
        startedAt: july(13, '07:00'),
        title: 'Without an upstream',
      },
    ],
    tasks: task({ links: [sessionKey('claude', 730)], number: 73, title: 'A branch that nobody knows elsewhere' }),
  },
  {
    codex: [{ lastEventAt: july(12, '08:00'), number: 740 }],
    facts: [
      pull(74, merged(july(13))),
      checkout('/work/empty', { branch: 'change-74', observedAt: july(14) }),
      failedCheckout('/work/empty', 'missing', july(15)),
    ],
    sessions: [
      {
        endedAt: july(12, '08:00'),
        number: 740,
        place: '/work/empty',
        startedAt: july(12, '07:00'),
        title: 'Session in an empty place',
      },
    ],
    tasks: task({ links: [pullKey(74), sessionKey('codex', 740)], number: 74, title: 'Gone, and nothing was in it' }),
  },
  {
    codex: [{ lastEventAt: july(13, '08:00'), number: 750 }],
    sessions: [
      { endedAt: july(13, '08:00'), number: 750, startedAt: july(13, '07:00'), title: 'Session that reviewed' },
    ],
    tasks: task({ intent: 'review', links: [sessionKey('codex', 750)], number: 75, title: 'Reviewed to the end' }),
  },
  {
    codex: [
      {
        lastEventAt: july(4, '08:00'),
        number: 760,
        requests: [
          { askedAt: july(4, '07:10'), text: 'First?' },
          { askedAt: july(4, '07:20'), text: 'Second?' },
        ],
      },
    ],
    sessions: [{ endedAt: july(4, '08:00'), number: 760, startedAt: july(4, '07:00'), title: 'Session of long ago' }],
    tasks: task({ createdAt: july(3), links: [sessionKey('codex', 760)], number: 76, title: 'Asked long ago' }),
  },
  { tasks: task({ createdAt: july(8, '10:00'), number: 77, title: 'Quiet for seven days' }) },
  { tasks: task({ createdAt: july(8, '09:59'), number: 78, title: 'Quiet for a minute more' }) },
  ofRequest(79, 'Read a minute too long ago', { observedAt: july(8, '09:59'), ...LONG_AGO }, { createdAt: july(3) }),
];

/** Something that happened after somebody ended the task, and at the very moment. */
const ENDED: readonly Situation[] = [
  ofRequest(80, 'Went on after its end', merged(july(14)), { changes: [ended(july(12))], createdAt: july(9) }),
  ofRequest(81, 'Ended with its last change', merged(july(14)), { changes: [ended(july(14))], createdAt: july(9) }),
];

const HALF_A_MINUTE_LATER = '2026-07-14T10:00:30.000Z';
const MINUTE_MS = 60_000;
const minuteOf = (day: number, minute: number): string =>
  new Date(Date.parse(july(day, '00:00')) + minute * MINUTE_MS).toISOString();
const approvedOften = (times: number): Row => ({
  history: milestones(
    ...Array.from({ length: times }, (_, index) => [minuteOf(11, index), 'approved', 'synthetic-reviewer'] as const),
  ),
});
/** Its owner waits and does not, one time after the other. */
const undecided = (times: number): Change[] =>
  Array.from({ length: times }, (_, index) =>
    index % 2 === 0
      ? waits(minuteOf(13, index), 'Synthetic', null, index + 1)
      : followedAgain(minuteOf(13, index), index + 1),
  );

/** What a task shows of its past. */
const HISTORIES: readonly Situation[] = [
  // Its merge closed it once more, as a merge does.
  ofRequest(82, 'Back and forth', {
    ...merged(july(14, '10:00')),
    closedAt: HALF_A_MINUTE_LATER,
    history: milestones(
      [july(10, '12:00'), 'converted-to-draft', 'synthetic-owner'],
      [july(11, '12:00'), 'ready-for-review', 'synthetic-owner'],
      [july(12, '12:00'), 'closed'],
      [july(13, '12:00'), 'reopened'],
      [HALF_A_MINUTE_LATER, 'closed', 'synthetic-owner'],
    ),
  }),
  ofRequest(83, 'Closed without a history', { ...closed(july(13)), history: null }),
  // More than a task tells of what happened to its requests, and more than it marks. The first ones are left out.
  {
    facts: [...[90, 99, 100].map((number) => pull(number, approvedOften(47))), pull(101, approvedOften(48))],
    sessions: [{ endedAt: july(12, '08:00'), number: 840, startedAt: july(12, '07:00'), title: 'Beside many reviews' }],
    tasks: task({
      changes: undecided(48),
      createdAt: july(11),
      links: [...[90, 99, 100, 101].map(pullKey), sessionKey('codex', 840)],
      number: 84,
      title: 'More than it tells',
    }),
  },
  // Three hundred and sixty-seven days before the question, which comes two minutes after ten, and the question itself,
  // with a minute beside each.
  ofRequest(85, 'A year and two days', {
    createdAt: '2025-07-01T00:00:00.000Z',
    history: milestones(
      ['2025-07-13T10:01:00.000Z', 'approved', 'a'],
      ['2025-07-13T10:02:00.000Z', 'approved', 'b'],
      [july(15, '10:02'), 'approved', 'c'],
      [july(15, '10:03'), 'approved', 'd'],
    ),
  }),
  {
    sessions: ['Zebra', 'apple', 'Éclair'].map((title, index) => ({
      endedAt: july(13, '08:00'),
      number: 860 + index,
      startedAt: july(13, '07:00'),
      title,
    })),
    tasks: task({
      links: [860, 861, 862].map((number) => sessionKey('codex', number)),
      number: 86,
      title: 'Three of one moment',
    }),
  },
  {
    facts: [pull(87, { headRef: 'SHOP-87/SHOP-187' }), issue('SHOP-87'), issue('SHOP-187')],
    tasks: task({ links: [pullKey(87)], number: 87, title: 'A branch with two tickets' }),
  },
  {
    facts: [
      checkout('/work/counts', { branch: 'counts', observedAt: july(13) }),
      checkout('/work/counts', { ahead: 1, branch: 'counts', observedAt: july(14, '03:00') }),
      checkout('/work/counts', { ahead: 1, branch: 'counts' }),
    ],
    sessions: [
      {
        branches: ['counts'],
        endedAt: july(12),
        harness: 'claude',
        number: 880,
        place: '/work/counts',
        startedAt: july(12, '08:00'),
        title: 'Session that committed',
      },
    ],
    tasks: task({ links: [sessionKey('claude', 880)], number: 88, title: 'Counts that changed' }),
  },
];

/** What counts as the last thing that happened to a task, and what somebody finds it by. */
const FOUND: readonly Situation[] = [
  { tasks: task({ number: 40, title: 'ÉTÉ 100% of a_b' }) },
  {
    tasks: task({
      changes: [detached(july(12), linkOfTask(41, 0))],
      links: [pullKey(4141)],
      number: 41,
      title: 'Its request was taken away',
    }),
  },
  {
    desktop: [
      {
        change: { priorCliSessionIds: [sessionKey('claude', 420).slice(-36)] },
        lastActivityAt: july(14, '06:00'),
        number: 421,
        place: '/work/nowhere',
        title: 'Renamed in Desktop',
      },
    ],
    sessions: [
      {
        endedAt: july(5, '08:00'),
        harness: 'claude',
        number: 420,
        startedAt: july(5, '07:00'),
        title: 'Under its first identity',
      },
    ],
    tasks: task({ links: [sessionKey('claude', 420)], number: 42, title: 'Under an earlier identity' }),
  },
  {
    tasks: task({
      changes: [linked(july(10), issueKey('SHOP-43'))],
      createdAt: july(1),
      number: 43,
      title: 'Its owner linked it',
    }),
  },
  ofRequest(44, 'Made by its request', { createdAt: july(9), updatedAt: july(10) }, { of: 'pull-request' }),
  // Its Session said later which request it had worked on, which nobody did with the task.
  {
    facts: [pull(49, { createdAt: july(9), updatedAt: july(10) })],
    sessions: [{ endedAt: july(9, '08:00'), number: 490, startedAt: july(9, '07:00'), title: 'Session that says so' }],
    tasks: [
      ...task({ links: [pullKey(49)], number: 49, of: 'pull-request', title: 'Its Session said so later' }),
      declares(sessionKey('codex', 490), 49, july(14, '12:00')),
    ],
  },
  // This machine read the request, and later another one did.
  {
    facts: [
      pull(45, { createdAt: july(9), updatedAt: july(10) }),
      pull(45, {
        machineId: OTHER,
        observedAt: july(15, '09:59'),
        title: 'Read elsewhere',
        updatedAt: july(14, '20:00'),
      }),
    ],
    sessions: [
      {
        endedAt: july(14, '08:00'),
        machine: OTHER,
        number: 450,
        startedAt: july(14, '07:00'),
        title: 'Session of elsewhere',
      },
    ],
    tasks: task({
      links: [sessionKey('codex', 450, OTHER), pullKey(45)],
      number: 45,
      title: 'A Session of another machine',
    }),
  },
  {
    sessions: [
      {
        endedAt: july(13, '08:00'),
        isBrought: true,
        number: 460,
        startedAt: july(13, '07:00'),
        title: 'Told by a file',
      },
    ],
    tasks: task({ links: [sessionKey('codex', 460)], number: 46, title: 'Known by a file alone' }),
  },
  // The branch names a ticket that somebody took away.
  {
    facts: [pull(47, { headRef: 'SHOP-47', updatedAt: july(12) }), issue('SHOP-47', { updatedAt: july(14, '21:00') })],
    tasks: task({
      changes: [detached(july(12), linkOfTask(47, 1))],
      links: [pullKey(47), issueKey('SHOP-47')],
      number: 47,
      title: 'Not of that ticket',
    }),
  },
  { tasks: task({ number: 48, project: 'exact', title: 'Alone in its project' }) },
];

/** Everything that a request, a ticket, a checkout or a date alone decides. */
export const RULES: readonly Situation[] = [...FOUND, ...REQUESTS, ...PAIRS, ...REMAINING, ...ENDED, ...HISTORIES];
