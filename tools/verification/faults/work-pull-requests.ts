import { workPullRequestWaits } from '../scenarios/work-pull-request-waits';
import { workPullRequests } from '../scenarios/work-pull-requests';
import type { Mutation } from './mutation';

const SEEDS = 'packages/report-core/src/work-thread-seeds.ts';
const STORE = 'packages/usage-store/src/work-thread-seeding.ts';
const TICKETS = 'packages/usage-store/src/work-thread-combination.ts';
const WAITS = 'packages/usage-store/src/work-thread-waits.ts';
const SOURCE = 'packages/usage-engine-runtime/src/pull-request-source.ts';

const BOTH = ['first', 'later'];

export const WORK_PULL_REQUEST_MUTATIONS: readonly Mutation[] = [
  {
    fault: {
      file: STORE,
      from: " && holder !== undefined && holder.followState !== 'done' ? holder",
      kind: 'source',
      to: ' && holder !== undefined ? holder',
    },
    id: 'a-branch-of-an-ended-task-counts',
    invariants: ['what-a-task-is-made-of', 'what-is-told-of-a-new-task', 'which-tasks-they-belong-to'],
    parity: { 'parity.stored': BOTH },
    scenario: workPullRequests,
  },
  {
    fault: {
      file: STORE,
      from: "branchKey === null || seed.intent === 'review' ? null",
      kind: 'source',
      to: 'branchKey === null ? null',
    },
    id: 'a-review-is-of-whoever-has-the-branch',
    invariants: ['what-a-task-is-made-of', 'what-is-told-of-a-new-task', 'which-tasks-they-belong-to'],
    parity: { 'parity.stored': BOTH },
    scenario: workPullRequests,
  },
  {
    fault: {
      file: STORE,
      from: 'followers?.open.length === 1 &&',
      kind: 'source',
      to: '(followers?.open.length ?? 0) > 0 &&',
    },
    id: 'of-two-tasks-of-a-ticket-the-first-one-counts',
    invariants: ['what-a-task-is-made-of', 'what-is-told-of-a-new-task', 'which-tasks-they-belong-to'],
    parity: { 'parity.stored': BOTH },
    scenario: workPullRequests,
  },
  {
    fault: {
      file: STORE,
      from: 'if (branchHolder !== null &&',
      kind: 'source',
      to: 'if (branchHolder !== null && !(seed.routingJiraKey && jiraKeyFollowers(db, input.machineId, seed.routingJiraKey).open.length > 0) &&',
    },
    id: 'a-ticket-says-more-than-a-branch',
    invariants: ['which-tasks-they-belong-to'],
    parity: { 'parity.stored': BOTH },
    scenario: workPullRequests,
  },
  {
    fault: {
      file: STORE,
      from: 'if (routingKey !== null && followers?.open.length === 0 && followers.done === 0) {',
      kind: 'source',
      to: 'if (routingKey === undefined) {',
    },
    id: 'a-new-task-does-not-follow-its-ticket',
    invariants: ['what-a-task-is-made-of', 'what-is-told-of-a-new-task'],
    parity: { 'parity.stored': BOTH },
    scenario: workPullRequests,
  },
  {
    fault: {
      file: STORE,
      from: 'if (hasKnownWorkThreadLink(db, seed.linkKind, originKey)) {',
      kind: 'source',
      to: "if (db.query('SELECT 1 FROM work_thread_links WHERE kind = ? AND lower(link_key) = ? AND detached_at IS NULL').get(seed.linkKind, originKey) !== null) {",
    },
    id: 'a-request-that-was-taken-away-is-new',
    invariants: ['what-a-task-is-made-of', 'what-is-told-of-a-new-task', 'which-tasks-they-belong-to'],
    parity: { 'parity.stored': BOTH },
    scenario: workPullRequests,
  },
  {
    fault: { file: STORE, from: 'strongTasks.has(task.threadId) &&\n', kind: 'source', to: '' },
    id: 'any-word-of-a-session-is-enough',
    invariants: ['what-a-task-is-made-of', 'what-is-told-of-a-new-task', 'which-tasks-they-belong-to'],
    parity: { 'parity.stored': BOTH },
    scenario: workPullRequests,
  },
  {
    fault: { file: STORE, from: 'priorPR === null &&\n', kind: 'source', to: '' },
    id: 'a-task-takes-the-next-request-of-its-session',
    invariants: ['what-a-task-is-made-of', 'what-is-told-of-a-new-task', 'which-tasks-they-belong-to'],
    parity: { 'parity.stored': BOTH },
    scenario: workPullRequests,
  },
  {
    fault: {
      file: STORE,
      from: '      result.set(key, null);\n',
      kind: 'source',
      to: '      additions.set(task.threadId, (additions.get(task.threadId) ?? 1) - 1);\n      result.set(key, null);\n',
    },
    id: 'one-of-two-requests-takes-the-last-place',
    invariants: ['nothing-is-made-twice'],
    parity: { 'parity.stored': ['later'] },
    scenario: workPullRequests,
  },
  {
    fault: {
      file: STORE,
      from: 'const thread = effectiveThread(db, threadFromRecord(candidate));',
      kind: 'source',
      to: 'const thread = threadFromRecord(candidate);',
    },
    id: 'a-session-goes-to-a-task-that-was-put-into-another',
    invariants: ['which-tasks-they-belong-to'],
    parity: { 'parity.stored': BOTH },
    scenario: workPullRequests,
  },
  {
    fault: {
      file: WAITS,
      from: 'fact.mergedAt !== null && fact.mergedAt > wait.since &&',
      kind: 'source',
      to: 'fact.mergedAt !== null &&',
    },
    id: 'a-merge-before-the-wait-ends-it',
    invariants: ['which-end', 'why-they-end'],
    parity: { 'parity.stored': BOTH },
    scenario: workPullRequestWaits,
  },
  {
    fault: { file: WAITS, from: 'item.observedAt >= wait.since &&\n', kind: 'source', to: '' },
    id: 'a-look-before-the-wait-counts',
    invariants: ['what-a-run-says', 'which-end', 'why-they-end'],
    parity: { 'parity.result': BOTH, 'parity.stored': BOTH },
    scenario: workPullRequestWaits,
  },
  {
    fault: { file: WAITS, from: 'item.value !== fact.value &&\n', kind: 'source', to: '' },
    id: 'the-same-review-is-another-one',
    invariants: ['what-a-run-says', 'which-end', 'why-they-end'],
    parity: { 'parity.result': ['later'], 'parity.stored': ['later'] },
    scenario: workPullRequestWaits,
  },
  {
    fault: {
      file: SEEDS,
      from: 'observation.crossRepository === false &&',
      kind: 'source',
      to: 'observation.crossRepository !== null &&',
    },
    id: 'a-branch-of-a-fork-counts',
    invariants: ['what-a-task-is-made-of', 'what-is-told-of-a-new-task', 'which-tasks-they-belong-to'],
    parity: { 'parity.stored': BOTH },
    scenario: workPullRequests,
  },
  {
    fault: {
      file: STORE,
      from: '      if (candidate) {\n        attach',
      kind: 'source',
      to: '      if (candidate && !(seed.branchKey && openBranchHolder(db, seed.branchKey))) {\n        attach',
    },
    id: 'a-branch-says-more-than-a-session',
    invariants: ['which-tasks-they-belong-to'],
    parity: { 'parity.stored': BOTH },
    scenario: workPullRequests,
  },
  {
    fault: {
      file: SEEDS,
      from: '(left < right ? -1 : Number(left > right))',
      kind: 'source',
      to: "Number(left.split('#')[1]) - Number(right.split('#')[1])",
    },
    id: 'requests-are-taken-by-their-numbers',
    invariants: ['what-a-task-is-made-of', 'what-is-told-of-a-new-task'],
    parity: { 'parity.stored': BOTH },
    scenario: workPullRequests,
  },
  {
    fault: {
      file: TICKETS,
      from: 'jiraKeysInBranch(headRef).includes(parsed.key)',
      kind: 'source',
      to: 'headRef === parsed.key',
    },
    id: 'a-branch-of-a-request-follows-no-ticket',
    invariants: ['what-a-task-is-made-of', 'what-is-told-of-a-new-task'],
    parity: { 'parity.stored': BOTH },
    scenario: workPullRequests,
  },
  {
    fault: {
      file: TICKETS,
      from: '.filter((task) => !vetoedTasks.has(task.threadId))',
      kind: 'source',
      to: '.filter((task) => vetoedTasks.size >= 0 || task)',
    },
    id: 'a-ticket-that-was-taken-away-is-followed',
    invariants: ['what-a-task-is-made-of', 'what-is-told-of-a-new-task', 'which-tasks-they-belong-to'],
    parity: { 'parity.stored': BOTH },
    scenario: workPullRequests,
  },
  {
    fault: {
      file: 'packages/usage-engine-runtime/src/desktop-work-fact-wake.ts',
      from: 'if (pullRequest.own === true) {',
      kind: 'source',
      to: 'if (pullRequest) {',
    },
    id: 'all-that-desktop-lists-is-its-own',
    invariants: ['which-tasks-they-belong-to'],
    parity: { 'parity.stored': BOTH },
    scenario: workPullRequests,
  },
  {
    fault: {
      file: SOURCE,
      from: "            .filter((observation) => observation.outcome === 'observed')\n            .map(",
      kind: 'source',
      to: '            .map(',
    },
    id: 'a-request-that-nobody-could-see-is-given',
    invariants: ['nothing-is-made-twice', 'which-tasks-they-belong-to'],
    parity: { 'parity.stored': BOTH },
    scenario: workPullRequests,
  },
  {
    fault: {
      file: WAITS,
      from: " || fact.value === 'CHANGES_REQUESTED'",
      kind: 'source',
      to: '',
    },
    id: 'whoever-asks-for-changes-ends-no-wait',
    invariants: ['what-a-run-says', 'which-end', 'why-they-end'],
    parity: { 'parity.result': BOTH, 'parity.stored': BOTH },
    scenario: workPullRequestWaits,
  },
  {
    fault: {
      file: WAITS,
      from: '        if (\n          stored.some(',
      kind: 'source',
      to: '        if (\n          stored.length >= 0 || stored.some(',
    },
    id: 'a-look-that-was-not-stored-counts',
    invariants: ['which-end', 'why-they-end'],
    parity: { 'parity.stored': BOTH },
    scenario: workPullRequestWaits,
  },
  {
    fault: {
      file: 'packages/usage-store/src/work-thread-reads.ts',
      from: "observation.merged_at > json_extract(threads.waiting_on_json, '$.since')",
      kind: 'source',
      to: "observation.merged_at < json_extract(threads.waiting_on_json, '$.since')",
    },
    id: 'a-merge-that-is-known-is-not-looked-at',
    invariants: ['what-a-run-says', 'which-end', 'why-they-end'],
    parity: { 'parity.calls': BOTH, 'parity.result': BOTH, 'parity.stored': BOTH },
    scenario: workPullRequestWaits,
  },
  {
    fault: {
      file: STORE,
      from: 'saveThread(db, { ...branchHolder, updatedAt: now });',
      kind: 'source',
      to: "saveThread(db, { ...branchHolder, followState: 'following', updatedAt: now, waitingFor: null, waitingOn: null });",
    },
    id: 'a-request-ends-the-wait-of-its-task',
    invariants: ['a-new-request-ends-no-wait'],
    parity: { 'parity.stored': BOTH },
    scenario: workPullRequests,
  },
  {
    fault: {
      file: STORE,
      from: "      result.truncated ||= validated(typeof stats.full === 'number' ? stats.full : null, 'full thread count') > 0;\n",
      kind: 'source',
      to: '',
    },
    id: 'a-task-without-room-is-not-told',
    invariants: ['what-a-run-says'],
    parity: { 'parity.result': BOTH, 'parity.stored': BOTH },
    scenario: workPullRequests,
  },
  {
    fault: {
      file: SOURCE,
      from: 'const pullRequestSeeds = workThreadSeedsFromPullRequests(observations);',
      kind: 'source',
      to: 'const pullRequestSeeds = waits.candidates.length > 0 ? [] : workThreadSeedsFromPullRequests(observations);',
    },
    id: 'nothing-is-made-while-somebody-waits',
    invariants: ['what-is-found-as-they-end'],
    parity: { 'parity.stored': BOTH },
    scenario: workPullRequestWaits,
  },
];
