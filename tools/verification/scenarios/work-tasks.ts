import {
  branchKey,
  checkout,
  codexWork,
  combination,
  declaration,
  desktopCollected,
  desktopSession,
  failedCheckout,
  failedPull,
  intake,
  issue,
  issueKey,
  july,
  onBranch,
  pull,
  pullKey,
  served,
  sessionKey,
  sourceRun,
  storeWith,
  task,
  taskId,
} from './work-store';

const milestones = (
  ...items: readonly { readonly actor: string | null; readonly at: string; readonly kind: string }[]
) => JSON.stringify({ complete: true, items });
const merged = (at: string) => ({ closed_at: at, merged_at: at, state: 'MERGED', updated_at: at });

/** One task for each thing that a list can say is next, with what its sources told. */
const SITUATIONS: readonly (string | readonly string[])[] = [
  // Codex asked three things: one is open, one was answered, and one never came to anybody.
  task({ links: [sessionKey('codex', 2)], number: 1, title: 'Answer a question of Codex' }),
  served({ endedAt: july(14, '08:00'), number: 2, startedAt: july(14, '07:00'), title: 'Session with questions' }),
  codexWork(2, july(14, '08:00'), [
    { askedAt: july(13), text: 'Which colour?' },
    { answeredAt: july(13, '11:00'), askedAt: july(13, '10:00'), text: 'Which size?' },
    { askedAt: july(13, '12:00'), rejectedAt: july(13, '12:01'), text: 'Which shape?' },
  ]),

  task({ links: [pullKey(2)], number: 2, title: 'Requested changes' }),
  pull(2, {
    history: milestones(
      { actor: 'synthetic-reviewer', at: july(12), kind: 'approved' },
      { actor: 'synthetic-reviewer', at: july(13), kind: 'changes-requested' },
    ),
    review_decision: 'CHANGES_REQUESTED',
  }),
  task({ links: [pullKey(3)], number: 3, title: 'Failing checks' }),
  pull(3, { checks_rollup: 'failure', review_decision: 'REVIEW_REQUIRED' }),
  // GitHub spells the name with capitals, and a link never does.
  task({ links: [pullKey(4)], number: 4, title: 'Ready to merge' }),
  pull(4, { repository: 'Example/Shop', review_decision: 'APPROVED' }),
  task({ links: [pullKey(5), issueKey('SHOP-5')], number: 5, title: 'Merged and done' }),
  pull(5, {
    ...merged(july(14, '10:00')),
    // A merge closes the request, which nobody did on its own.
    history: milestones(
      { actor: 'synthetic-reviewer', at: july(14, '08:00'), kind: 'approved' },
      { actor: 'synthetic-owner', at: july(14, '10:00'), kind: 'closed' },
    ),
  }),
  issue('SHOP-5', { status: 'Done', status_category: 'done' }),
  task({ links: [pullKey(6)], number: 6, title: 'Closed and not merged' }),
  pull(6, { closed_at: july(13), state: 'CLOSED', updated_at: july(13) }),
  // Nobody ever looked where the branch is, and it may hold what is nowhere else.
  task({ links: [pullKey(7), branchKey('change-7')], number: 7, title: 'Merged from an unread checkout' }),
  pull(7, merged(july(12))),
  task({
    change: {
      follow_state: 'waiting',
      waiting_for: 'A reply of the shop',
      waiting_on_json: JSON.stringify({ kind: 'jira-update', linkKey: issueKey('SHOP-8'), since: july(14) }),
    },
    links: [issueKey('SHOP-8')],
    number: 8,
    title: 'Waits for a reply',
  }),
  issue('SHOP-8'),
  task({
    change: { done_at: july(13), done_reason: 'Delivered', follow_state: 'done' },
    events: [{ at: july(13), fromState: 'following', kind: 'follow-state', reason: 'Delivered', toState: 'done' }],
    links: [pullKey(9)],
    number: 9,
    title: 'Ended',
  }),
  pull(9, merged(july(10))),
  task({
    change: { done_at: july(8), follow_state: 'done', project_label: 'attic' },
    createdAt: july(7),
    events: [{ at: july(8), fromState: 'following', kind: 'follow-state', toState: 'done' }],
    number: 10,
    title: 'Ended without a word',
  }),
  task({ createdAt: july(1), links: [pullKey(11)], number: 11, title: 'Nobody came back' }),
  pull(11, { created_at: july(2), draft: 1, updated_at: july(3) }),
  task({ links: [pullKey(12)], number: 12, title: 'Review for a team' }),
  pull(12, { checks_rollup: 'failure', discovery_role: 'team-review-requested', repository: 'example/shop' }),
  task({ links: [sessionKey('claude', 3)], number: 13, title: 'Files in a checkout' }),
  served({
    endedAt: july(14, '12:00'),
    harness: 'claude',
    number: 3,
    source: { '$.source.sourcePath': '/work/shop-13' },
    startedAt: july(14, '11:00'),
    title: 'Session with files',
  }),
  desktopSession({
    change: { branch: 'windows' },
    checkoutPath: '/work/shop-13',
    lastActivityAt: july(14, '12:00'),
    number: 3,
    title: 'Paint the window',
  }),
  checkout('/work/shop-13', { ahead: 1, branch: 'windows', dirty: 1, modified_count: 2, untracked_count: 1 }),
  task({
    change: { origin: 'jira-issue', origin_key: issueKey('SHOP-14'), project_label: 'SHOP' },
    links: [issueKey('SHOP-14')],
    number: 14,
    title: 'Ticket still open',
  }),
  issue('SHOP-14'),
  // The ticket is known by the branch alone. Its next step is one of others.
  task({ links: [pullKey(15)], number: 15, title: 'Ticket with the testers' }),
  pull(15, { ...merged(july(13)), head_ref: 'owner/SHOP-15/fix' }),
  issue('SHOP-15', { handed_off: 1, status: 'In Test' }),
  task({ links: [pullKey(16)], number: 16, title: 'In conflict' }),
  pull(16, { merge_state_status: 'DIRTY', mergeable: 'CONFLICTING', unresolved_review_threads: 3 }),
  task({ change: { intent: 'analysis' }, links: [sessionKey('codex', 4)], number: 17, title: 'Read to the end' }),
  served({ endedAt: july(13, '08:00'), number: 4, startedAt: july(13, '07:00'), title: 'Session that only read' }),
  codexWork(4, july(13, '08:00'), []),
  checkout('/work/repository'),
  task({ createdAt: july(1), number: 18, title: 'Nothing is known' }),
  task({ links: [pullKey(19), sessionKey('codex', 5)], number: 19, title: 'The checkout is gone' }),
  pull(19, merged(july(13))),
  served({
    endedAt: july(12, '08:00'),
    number: 5,
    source: { '$.source.sourcePath': '/work/gone' },
    startedAt: july(12, '07:00'),
    title: 'Session in a lost place',
  }),
  codexWork(5, july(12, '08:00'), []),
  checkout('/work/gone', { ahead: 2, branch: 'change-19', observed_at: july(14) }),
  failedCheckout('/work/gone', { observed_at: july(15), outcome: 'missing' }),
  task({ links: [pullKey(20)], number: 20, title: 'GitHub did not answer' }),
  pull(20, { observed_at: july(14, '09:30'), review_decision: 'REVIEW_REQUIRED' }),
  failedPull(20, { outcome: 'network', outcome_message: 'The network is away' }),
  task({ createdAt: july(3), links: [pullKey(27)], number: 27, title: 'Read long ago' }),
  pull(27, { checks_rollup: 'pending', created_at: july(2), observed_at: july(5), updated_at: july(4) }),
];

/** Tasks that belong together, and tickets that nobody follows. */
const TOGETHER: readonly (string | readonly string[])[] = [
  task({
    change: { origin: 'jira-issue', origin_key: issueKey('SHOP-21') },
    events: [{ at: july(9), kind: 'combined', linkKey: issueKey('SHOP-21') }],
    links: [issueKey('SHOP-21')],
    number: 21,
    title: 'Kept for both',
  }),
  task({ links: [pullKey(22), issueKey('SHOP-21')], number: 22, title: 'Combined into it' }),
  combination(22, 21, 'SHOP-21', july(9)),
  pull(22, { review_decision: 'REVIEW_REQUIRED' }),
  issue('SHOP-21'),
  task({ links: [pullKey(23), issueKey('SHOP-24')], number: 23, title: 'Change of a ticket' }),
  pull(23),
  task({
    change: { note: 'Synthetic note', origin: 'jira-issue', origin_key: issueKey('SHOP-24') },
    links: [issueKey('SHOP-24')],
    number: 24,
    title: 'Ticket of a change',
  }),
  issue('SHOP-24'),
  intake('SHOP-30'),
  issue('SHOP-30', { summary: 'Nobody follows this' }),
  intake('SHOP-31', { dismissed_at: july(13) }),
  intake('SHOP-32', { assigned: 0 }),
  intake('SHOP-14'),
];

const UNPRICED = { cost_approx: 0, cost_known: 0, unpriced_fresh_tokens: 700 };
const NO_FIGURES = { ...UNPRICED, tok_cr: 0, tok_in: 0, tok_out: 0, unpriced_fresh_tokens: 0, usage_unavailable: 1 };
const ROOT = '10000000-0000-4000-8000-000000000001:codex:50000000-0000-4000-8000-000000000006';
const child = (number: number, title: string, change = {}) =>
  served({
    change: { campaign_key: ROOT, campaign_label: 'Session that delegates', campaign_root: 0, ...change },
    endedAt: july(11, `1${number}:30`),
    number,
    source: { '$.source.parentSourceSessionId': '50000000-0000-4000-8000-000000000006' },
    startedAt: july(11, `1${number}:00`),
    title,
  });

/** Sessions of a task: those below another one, those of its branch, and what each used. */
const SESSIONS: readonly (string | readonly string[])[] = [
  task({
    events: [{ at: july(12), kind: 'note', reason: 'Synthetic note' }],
    links: [
      { key: sessionKey('codex', 6), provenance: 'user' },
      sessionKey('codex', 9),
      sessionKey('codex', 10),
      { detachedAt: july(12), key: sessionKey('codex', 12) },
      branchKey('delegated'),
    ],
    number: 25,
    title: 'What it cost',
  }),
  served({
    change: { campaign_key: ROOT, campaign_total_count: 3 },
    endedAt: july(11, '19:00'),
    number: 6,
    startedAt: july(11, '16:00'),
    title: 'Session that delegates',
  }),
  child(7, 'First delegated session', { origin: 'subagent' }),
  child(8, 'Second delegated session', { origin: 'subagent', ...UNPRICED }),
  served({ change: UNPRICED, endedAt: july(10, '10:00'), number: 9, startedAt: july(10), title: 'Without a price' }),
  served({ change: NO_FIGURES, endedAt: july(9, '10:00'), number: 10, startedAt: july(9), title: 'Without figures' }),
  // Of the branch, and one that its owner took away from the task.
  served({ endedAt: july(8, '10:00'), number: 13, startedAt: july(8), title: 'Session of the branch' }),
  onBranch(13, 'delegated', july(8)),
  served({ endedAt: july(8, '12:00'), number: 12, startedAt: july(8, '11:00'), title: 'Taken away' }),
  onBranch(12, 'delegated', july(8, '11:00')),

  // Events that no version wrote. The task has the date of the one that has a kind and a moment.
  task({
    events: [
      'no JSON',
      { at: july(13), kind: 'note', mood: 'synthetic' },
      { at: july(14), kind: 'synthetic' },
      { at: july(12), kind: 'renamed', reason: 'Read' },
    ],
    number: 26,
    title: 'Events nobody can read',
  }),

  // Claude asks for its own request, for one of somebody else, and once more in other words.
  task({ links: [pullKey(28), sessionKey('claude', 11)], number: 28, title: 'Answer a question of Claude' }),
  pull(28, { review_decision: 'REVIEW_REQUIRED' }),
  served({
    endedAt: july(14, '15:00'),
    harness: 'claude',
    number: 11,
    startedAt: july(14, '14:00'),
    title: 'Session that declares',
  }),
  desktopSession({
    checkoutPath: '/work/repository',
    lastActivityAt: july(14, '15:00'),
    number: 11,
    title: 'Ask for a merge',
  }),
  declaration(11, 'first', july(13), 'May I begin #28?', { superseded_at: july(14), superseded_by_key: 'second' }),
  declaration(11, 'second', july(14), 'Please merge #28'),
  declaration(11, 'third', july(14, '14:30'), 'Please merge #99'),
  declaration(11, 'fourth', july(14, '14:40'), 'Nothing to do', { status_category: 'completed' }),
  desktopCollected(2),
];

const READ = [
  sourceRun('checkouts.status'),
  sourceRun('github.pull-requests', { failed: 1, message: 'One request could not be read' }),
  sourceRun('jira.issues', { failed: 2, observed: 0, outcome_code: 'unauthenticated' }),
];

export const TASKS = storeWith(...SITUATIONS, ...TOGETHER, ...SESSIONS, ...READ);

/** One task, and no report that is served: a source that is off, one that never ran, and one that said nothing. */
export const FEW_TASKS = storeWith(
  task({ links: [sessionKey('codex', 1), pullKey(1)], number: 1, title: 'Before the first report' }),
  sourceRun('checkouts.status', { failed: 1, observed: 0 }),
  sourceRun('jira.issues', { disabled: 1, message: 'Synthetic reason', observed: 0 }),
  'DELETE FROM served_report_current;',
);

export const TASK = {
  combined: taskId(22),
  cost: taskId(25),
  events: taskId(26),
  few: taskId(1),
  kept: taskId(21),
  merged: taskId(5),
  unknown: taskId(99),
} as const;
