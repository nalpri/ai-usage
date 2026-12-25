import { workPullRequests } from '../scenarios/work-pull-requests';
import type { Mutation } from './mutation';

const SEEDS = 'packages/report-core/src/work-thread-seeds.ts';
const STORE = 'packages/usage-store/src/work-thread-seeding.ts';
const WAITS = 'packages/usage-store/src/work-thread-waits.ts';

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
      to: 'if (branchHolder !== null && !seed.routingJiraKey &&',
    },
    id: 'a-ticket-says-more-than-a-branch',
    invariants: ['what-a-task-is-made-of', 'what-is-told-of-a-new-task', 'which-tasks-they-belong-to'],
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
    invariants: ['which-tasks-they-belong-to'],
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
      from: 'active + (additions.get(task.threadId) ?? 0) > WORK_THREAD_BOUNDS.maxLinksPerThread',
      kind: 'source',
      to: 'active + (additions.get(task.threadId) ?? 0) > WORK_THREAD_BOUNDS.maxLinksPerThread + 9',
    },
    id: 'one-of-two-requests-takes-the-last-place',
    invariants: ['nothing-is-made-twice', 'what-a-run-says'],
    parity: { 'parity.result': ['later'], 'parity.stored': ['later'] },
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
    invariants: ['which-tasks-they-belong-to', 'which-waits-end'],
    parity: { 'parity.stored': BOTH },
    scenario: workPullRequests,
  },
  {
    fault: { file: WAITS, from: 'item.observedAt >= wait.since &&\n', kind: 'source', to: '' },
    id: 'a-look-before-the-wait-counts',
    invariants: ['what-a-run-says', 'which-tasks-they-belong-to', 'which-waits-end'],
    parity: { 'parity.result': BOTH, 'parity.stored': BOTH },
    scenario: workPullRequests,
  },
  {
    fault: { file: WAITS, from: 'item.value !== fact.value &&\n', kind: 'source', to: '' },
    id: 'the-same-review-is-another-one',
    invariants: ['nothing-is-made-twice', 'what-a-run-says', 'which-waits-end'],
    parity: { 'parity.result': ['later'], 'parity.stored': ['later'] },
    scenario: workPullRequests,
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
];
