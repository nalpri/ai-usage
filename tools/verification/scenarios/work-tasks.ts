import { insert } from './synthetic-database';
import {
  assigned,
  branchesRead,
  branchKey,
  checkout,
  closed,
  codexRead,
  combined,
  desktopRead,
  dismissed,
  ended,
  failedCheckout,
  failedPull,
  issue,
  issueKey,
  july,
  merged,
  milestones,
  noted,
  numbered,
  OTHER,
  pull,
  pullKey,
  renamed,
  report,
  type Session,
  sessionKey,
  sourceRun,
  takenAway,
  task,
  taskId,
  type Write,
  waits,
} from './work-writes';

/** Tasks that Jira made, and then those that somebody made: one for each thing that a list can say is next. */
const FOLLOWED: readonly Write[] = [
  task({ links: [issueKey('SHOP-14')], number: 14, of: 'jira-issue', project: 'SHOP', title: 'Ticket still open' }),
  task({ links: [issueKey('SHOP-21')], number: 21, of: 'jira-issue', title: 'Kept for both' }),
  task({
    changes: [noted(july(12), 'Synthetic note')],
    links: [issueKey('SHOP-24')],
    number: 24,
    of: 'jira-issue',
    title: 'Ticket of a change',
  }),
  task({ links: [sessionKey('codex', 2)], number: 1, title: 'Answer a question of Codex' }),
  task({ links: [pullKey(3)], number: 3, title: 'Failing checks' }),
  task({ links: [pullKey(4)], number: 4, title: 'Ready to merge' }),
  task({ links: [pullKey(5), issueKey('SHOP-5')], number: 5, title: 'Merged and done' }),
  task({ links: [pullKey(6)], number: 6, title: 'Closed and not merged' }),
  // Nobody ever looked where the branch is, and it may hold what is nowhere else.
  task({ links: [pullKey(7), branchKey('change-7')], number: 7, title: 'Merged from an unread checkout' }),
  task({
    changes: [
      waits(july(14), 'A reply of the shop', {
        kind: 'jira-update',
        linkKey: issueKey('SHOP-8'),
        since: july(14),
      }),
    ],
    links: [issueKey('SHOP-8')],
    number: 8,
    title: 'Waits for a reply',
  }),
  task({ changes: [ended(july(13), 'Delivered')], links: [pullKey(9)], number: 9, title: 'Ended' }),
  task({
    changes: [ended(july(8))],
    createdAt: july(7),
    number: 10,
    project: 'attic',
    title: 'Ended without a word',
  }),
  task({ createdAt: july(1), links: [pullKey(11)], number: 11, title: 'Nobody came back' }),
  task({ links: [pullKey(12)], number: 12, title: 'Review for a team' }),
  task({ createdAt: july(3), links: [sessionKey('claude', 3)], number: 13, title: 'Files in a checkout' }),
  task({ links: [pullKey(15)], number: 15, title: 'Ticket with the testers' }),
  task({ links: [pullKey(16)], number: 16, title: 'In conflict' }),
  task({ intent: 'analysis', links: [sessionKey('codex', 4)], number: 17, title: 'Read to the end' }),
  task({ createdAt: july(1), number: 18, title: 'Nothing is known' }),
  task({ links: [pullKey(19), sessionKey('codex', 5)], number: 19, title: 'The checkout is gone' }),
  task({ links: [pullKey(20)], number: 20, title: 'GitHub did not answer' }),
  // Of the same moment as others that were made before it and come after it.
  task({ links: [pullKey(2)], number: 2, title: 'Requested changes' }),
  task({ createdAt: july(3), links: [pullKey(27)], number: 27, title: 'Read seven days ago' }),
  task({ links: [pullKey(22), issueKey('SHOP-21')], number: 22, title: 'Combined into it' }),
  task({ links: [pullKey(23), issueKey('SHOP-24')], number: 23, title: 'Change of a ticket' }),
  task({
    changes: [noted(july(12), 'Synthetic note'), takenAway(july(12), sessionKey('codex', 12))],
    links: [
      sessionKey('codex', 6),
      sessionKey('codex', 9),
      sessionKey('codex', 10),
      sessionKey('codex', 12),
      branchKey('delegated'),
    ],
    number: 25,
    title: 'What it cost',
  }),
  task({ changes: [renamed(july(12, '10:00'), 'Events nobody can read')], number: 26, title: 'Events' }),
  task({
    links: [pullKey(28), sessionKey('claude', 11), sessionKey('claude', 14)],
    number: 28,
    title: 'Answer a question of Claude',
  }),
  combined(21, [22], 'SHOP-21', july(14, '10:00')),
  assigned(july(11), ['SHOP-32']),
  assigned(july(12), ['SHOP-30', 'SHOP-31', 'SHOP-14']),
  dismissed(1, 'SHOP-31', july(13)),
].flat();

const SESSIONS: readonly Session[] = [
  { endedAt: july(14, '08:00'), number: 2, startedAt: july(14, '07:00'), title: 'Session with questions' },
  // It ended long before the last commit where it worked.
  {
    endedAt: july(4, '12:00'),
    harness: 'claude',
    number: 3,
    place: '/work/shop-13',
    startedAt: july(4, '11:00'),
    title: 'Session with files',
  },
  { endedAt: july(13, '08:00'), number: 4, startedAt: july(13, '07:00'), title: 'Session that only read' },
  {
    endedAt: july(12, '08:00'),
    number: 5,
    place: '/work/gone',
    startedAt: july(12, '07:00'),
    title: 'Session in a lost place',
  },
  { endedAt: july(11, '19:00'), number: 6, startedAt: july(11, '16:00'), title: 'Session that delegates' },
  {
    below: 6,
    endedAt: july(11, '17:30'),
    number: 7,
    startedAt: july(11, '17:00'),
    title: 'First delegated session',
  },
  {
    below: 6,
    endedAt: july(11, '18:30'),
    number: 8,
    startedAt: july(11, '18:00'),
    title: 'Second delegated session',
    usage: 'unpriced',
  },
  // Somebody brought the report of another machine, which knows a Session by the same identifier.
  {
    endedAt: july(11, '22:00'),
    machine: OTHER,
    number: 6,
    startedAt: july(11, '21:00'),
    title: 'Session of another machine',
  },
  { endedAt: july(10, '10:00'), number: 9, startedAt: july(10), title: 'Without a price', usage: 'unpriced' },
  { endedAt: july(9, '10:00'), number: 10, startedAt: july(9), title: 'Without figures', usage: 'unknown' },
  {
    endedAt: july(14, '15:00'),
    harness: 'claude',
    number: 11,
    startedAt: july(13, '08:00'),
    title: 'Session that declares',
  },
  {
    endedAt: july(14, '14:30'),
    harness: 'claude',
    number: 14,
    startedAt: july(14, '14:00'),
    title: 'Session of a neighbour',
  },
  // Of the branch, and one that its owner took away from the task.
  {
    branches: ['delegated'],
    endedAt: july(8, '10:00'),
    number: 13,
    startedAt: july(8),
    title: 'Session of the branch',
  },
  {
    branches: ['delegated'],
    endedAt: july(8, '12:00'),
    number: 12,
    startedAt: july(8, '11:00'),
    title: 'Taken away',
  },
];

/** What GitHub, Jira and the checkouts told of each. */
const FACTS: readonly Write[] = [
  pull(2, {
    history: milestones(
      [july(12), 'approved', 'synthetic-reviewer'],
      [july(13), 'changes-requested', 'synthetic-reviewer'],
    ),
    mergeStateStatus: 'BLOCKED',
    reviewDecision: 'CHANGES_REQUESTED',
  }),
  pull(3, { checksRollup: 'failure', mergeStateStatus: 'BLOCKED', reviewDecision: 'REVIEW_REQUIRED' }),
  // GitHub spells the name with capitals, and a link never does.
  pull(4, { repository: 'Example/Shop', reviewDecision: 'APPROVED' }),
  // A merge closes the request, which nobody did on its own.
  pull(5, {
    ...merged(july(14, '10:00')),
    history: milestones(
      [july(14, '08:00'), 'approved', 'synthetic-reviewer'],
      [july(14, '10:00'), 'closed', 'synthetic-owner'],
    ),
  }),
  issue('SHOP-5', { status: 'Done', statusCategory: 'done' }),
  pull(6, closed(july(13))),
  pull(7, merged(july(12))),
  issue('SHOP-8'),
  pull(9, merged(july(12, '08:00'))),
  pull(11, { createdAt: july(2), draft: true, updatedAt: july(3) }),
  pull(12, { checksRollup: 'failure', discoveryRole: 'team-review-requested' }),
  checkout('/work/shop-13', {
    ahead: 1,
    branch: 'windows',
    dirty: true,
    lastCommitAt: july(12),
    modifiedCount: 2,
    untrackedCount: 1,
  }),
  issue('SHOP-14'),
  // The ticket is known by the branch alone. Its next step is one of others.
  pull(15, { ...merged(july(13)), headRef: 'owner/SHOP-15/fix' }),
  issue('SHOP-15', { handedOff: true, status: 'In Test' }),
  pull(16, { mergeStateStatus: 'DIRTY', mergeable: 'CONFLICTING', unresolvedReviewThreads: 3 }),
  checkout('/work/repository'),
  pull(19, merged(july(13))),
  checkout('/work/gone', { ahead: 2, branch: 'change-19', observedAt: july(14) }),
  failedCheckout('/work/gone', 'missing', july(15)),
  pull(20, { observedAt: july(14, '09:30'), reviewDecision: 'REVIEW_REQUIRED' }),
  failedPull(20, 'network', { outcomeMessage: 'The network is away' }),
  // Seven days before the first question, to the instant.
  pull(27, {
    checksRollup: 'pending',
    createdAt: july(2),
    observedAt: july(8, '10:00'),
    updatedAt: july(8, '10:00'),
  }),
  pull(22, { reviewDecision: 'REVIEW_REQUIRED' }),
  issue('SHOP-21'),
  pull(23),
  issue('SHOP-24'),
  pull(28, { reviewDecision: 'REVIEW_REQUIRED' }),
  issue('SHOP-30', { summary: 'Nobody follows this' }),
];

const DECLARING = {
  lastActivityAt: july(14, '15:00'),
  number: 11,
  place: '/work/repository',
  title: 'Ask for a merge',
};

/** What the Sessions asked of their owner. */
const ASKED: readonly Write[] = [
  // Codex asked three things: one is open, one was answered, and one never came to anybody.
  ...codexRead(july(15), [
    {
      lastEventAt: july(14, '08:00'),
      number: 2,
      requests: [
        { askedAt: july(14, '07:10'), text: 'Which colour?' },
        { answeredAt: july(14, '07:30'), askedAt: july(14, '07:20'), text: 'Which size?' },
        { askedAt: july(14, '07:40'), rejectedAt: july(14, '07:41'), text: 'Which shape?' },
      ],
    },
    { lastEventAt: july(13, '08:00'), number: 4 },
    { lastEventAt: july(12, '08:00'), number: 5 },
  ]),
  // Claude asks for its own request in other words, and in another Session for one of somebody else.
  desktopRead(july(13, '10:00'), [
    {
      ...DECLARING,
      asks: { name: 'first', text: 'May I begin #28?' },
      lastActivityAt: july(13),
    },
  ]),
  desktopRead(july(15), [
    { ...DECLARING, asks: { name: 'second', text: 'Please merge #28' } },
    {
      asks: { name: 'other', text: 'Please merge #99' },
      lastActivityAt: july(14, '14:30'),
      number: 14,
      place: '/work/repository',
      title: 'Ask for another merge',
    },
    {
      change: { branch: 'windows' },
      lastActivityAt: july(4, '12:00'),
      number: 3,
      place: '/work/shop-13',
      title: 'Paint the window',
    },
  ]),
];

/** What nearly every situation of a task is made of. */
export const TASKS: readonly Write[] = [
  report(SESSIONS),
  ...FOLLOWED,
  branchesRead(),
  ...FACTS,
  ...ASKED,
  sourceRun('checkouts.status'),
  sourceRun('github.pull-requests', { failed: 1, message: 'One request could not be read' }),
  sourceRun('jira.issues', { failed: 2, observed: 0, outcomeCode: 'unauthenticated' }),
];

/** Events that no version wrote. A task has the date of the one that has a kind and a moment. */
export const UNREADABLE_EVENTS = [
  'no JSON',
  JSON.stringify({ at: july(13), kind: 'note', mood: 'synthetic' }),
  JSON.stringify({ at: july(14), kind: 'synthetic' }),
]
  .map((told, index) =>
    insert('work_thread_events', {
      at: july(12, '11:00'),
      event_id: numbered(9, 9001 + index),
      event_json: told,
      thread_id: taskId(26),
    }),
  )
  .join('\n');

/** A wait of which nobody can read what it is for. */
export const UNREADABLE_WAIT = `UPDATE work_threads SET waiting_on_json = 'no JSON' WHERE thread_id = '${taskId(8)}';`;

/** One task, of a source that is off, one that never ran, and one that said nothing. */
export const FEW_TASKS: readonly Write[] = [
  ...task({ links: [sessionKey('codex', 1), pullKey(1)], number: 1, title: 'Before the first report' }),
  sourceRun('checkouts.status', { failed: 1, observed: 0 }),
  sourceRun('jira.issues', { disabled: true, message: 'Synthetic reason', observed: 0 }),
];
/** A report of more than seven days ago, and a GitHub that does not know who asks. */
export const OLD_REPORT: readonly Write[] = [
  report(
    [{ endedAt: july(4, '08:00'), number: 1, startedAt: july(4, '07:00'), title: 'Session of an old report' }],
    july(8, '09:59'),
  ),
  ...task({ links: [sessionKey('codex', 1), pullKey(1), pullKey(2)], number: 1, title: 'Before an old report' }),
  pull(1),
  failedPull(2, 'unauthenticated'),
  sourceRun('checkouts.status'),
  sourceRun('github.pull-requests', { failed: 1 }),
  sourceRun('jira.issues', { machineId: OTHER }),
];
/** A date that is none, and a state that no version knows. */
export const UNREADABLE_RUN =
  "UPDATE work_fact_run_state SET ran_at = 'synthetic' WHERE source_id = 'checkouts.status';";
export const unreadableRequest = (number: number): string =>
  `UPDATE pull_request_observations SET state = 'SYNTHETIC' WHERE number = ${number};`;

/** Nobody asked for a report yet. */
export const NO_REPORT = 'DELETE FROM served_report_current;';
export const NO_TASK = 'DELETE FROM work_thread_events; DELETE FROM work_thread_links; DELETE FROM work_threads;';

export const TASK = {
  asks: taskId(28),
  combined: taskId(22),
  cost: taskId(25),
  events: taskId(26),
  few: taskId(1),
  files: taskId(13),
  kept: taskId(21),
  merged: taskId(5),
  unknown: taskId(99),
  waits: taskId(8),
} as const;
