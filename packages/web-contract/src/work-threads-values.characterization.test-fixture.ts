/**
 * Cases of `work-threads-values.characterization.test.ts`: the values the Work threads contract reads
 * through a report-core schema (a Work thread, a link, an event, the checkout status, pull request and Jira
 * issue facts, and the API value of the Work thread's volume), each placed at every place of the list and
 * detail answers that holds one. The outcomes
 * were recorded on the hand-parser bridges these schemas replace (plan 148, decision 9).
 */

export interface ValueCase {
  readonly name: string;
  readonly value: unknown;
}

export interface Placement {
  /** The procedure answer that carries the value. */
  readonly answer: 'detail' | 'list';
  /** Where the value sits in that answer, as an issue path. */
  readonly path: string;
  readonly place: (value: unknown) => unknown;
}

export interface ValueFamily {
  readonly cases: readonly ValueCase[];
  readonly name: string;
  readonly placements: readonly Placement[];
}

const id = '10000000-0000-4000-8000-000000000001';
const otherId = '10000000-0000-4000-8000-000000000002';
const thirdId = '10000000-0000-4000-8000-000000000003';
const at = '2026-10-24T10:00:00.000Z';

/** A copy of `record` with `key` removed. */
const without = (record: Record<string, unknown>, key: string): Record<string, unknown> => {
  const { [key]: _removed, ...rest } = record;
  return rest;
};

/** The same entries, in reverse key order. */
const reversed = (record: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(record).reverse());

const OPENING_BRACE = /^\{/u;
/** An own `__proto__` key, as `JSON.parse` writes it. */
const withOwnProto = (record: Record<string, unknown>, proto: unknown): unknown =>
  JSON.parse(JSON.stringify(record).replace(OPENING_BRACE, `{"__proto__":${JSON.stringify(proto)},`));

const row = {
  nativeRequests: [],
  nativeRequestCoverage: 'complete',
  afterDone: null,
  combinedThreads: [],
  delegatedSessionCount: 0,
  firstActivityAt: at,
  lastActivityAt: at,
  links: [],
  markers: { jiraIssues: [], local: [], pullRequests: [] },
  marks: [],
  reading: {
    band: 'in-flight',
    situation: { action: 'copy-context', hint: 'undecided', reason: 'source-unknown', remainders: [] },
    waitSince: { at, basis: 'activity' },
  },
  runningSessions: 0,
  sessionCount: 1,
  thread: {
    createdAt: at,
    doneAt: null,
    doneReason: null,
    followRevision: 1,
    followState: 'following',
    intent: null,
    machineId: 'machine-a',
    note: null,
    objective: null,
    origin: 'user',
    originKey: null,
    projectLabel: null,
    threadId: id,
    title: 'Synthetic task',
    updatedAt: at,
    waitingFor: null,
    waitingOn: null,
  },
  volume: {
    apiValue: { knownCost: 0, state: 'zero', unpricedFreshTokens: 0 },
    coverage: 'complete',
    incomplete: false,
    measuredSessions: 1,
    partialSessions: 0,
    rootOwnedSessions: 1,
    unmeasuredSessions: 0,
  },
} as const;

const list = {
  combineSuggestions: { items: [], truncated: false },
  counts: { done: 0, open: 1 },
  generatedAt: at,
  jiraIntake: { items: [], truncated: false },
  machineId: 'machine-a',
  nextCursor: null,
  projects: [],
  rows: [row],
  skippedEvents: 0,
  sources: [],
} as const;

const detail = {
  combinedInto: null,
  detachedLinks: [],
  episodes: [],
  events: [],
  factEvents: [],
  generatedAt: at,
  row,
  skippedEvents: 0,
  sources: [],
} as const;

const listRow = (fields: Record<string, unknown>) => ({ ...list, rows: [{ ...row, ...fields }] });
const detailRow = (fields: Record<string, unknown>) => ({ ...detail, row: { ...row, ...fields } });

const localMarker = (latest: unknown, latestSuccessful: unknown) => ({
  checkoutPath: null,
  key: 'branch:github.com/test/repo@feature',
  lastSessionActivityAt: null,
  latest,
  latestSuccessful,
  via: 'branch-link',
});
const pullRequestMarker = (latest: unknown, latestSuccessful: unknown) => ({
  key: 'github.com/test/repo#42',
  latest,
  latestSuccessful,
  mergeable: null,
  mergeStateStatus: null,
  role: null,
});
const jiraMarker = (latest: unknown, latestSuccessful: unknown) => ({
  key: 'jira:default/ABC-1',
  latest,
  latestSuccessful,
});
const markers = (fields: Record<string, unknown>) => ({ ...row.markers, ...fields });

// ---------------------------------------------------------------------------------------------
// Threads
// ---------------------------------------------------------------------------------------------

const thread: Record<string, unknown> = { ...row.thread };
const minimalThread = {
  createdAt: at,
  followRevision: 1,
  followState: 'following',
  machineId: 'machine-a',
  origin: 'user',
  threadId: id,
  title: 'Synthetic task',
  updatedAt: at,
};
const waitingThread = {
  ...thread,
  followState: 'waiting',
  intent: 'review',
  note: 'n'.repeat(2000),
  objective: 'o'.repeat(512),
  origin: 'pull-request',
  originKey: 'github.com/test/repo#42',
  projectLabel: 'p'.repeat(200),
  title: 't'.repeat(200),
  waitingFor: 'w'.repeat(256),
  waitingOn: { kind: 'pull-request-review', linkKey: 'github.com/test/repo#42', since: at },
};
const doneThread = {
  ...thread,
  doneAt: '2026-10-24T12:00:00.000Z',
  doneReason: 'r'.repeat(512),
  followState: 'done',
  intent: 'change',
  origin: 'jira-issue',
  originKey: 'jira:default/ABC-1',
};

const threadCases: readonly ValueCase[] = [
  { name: 'every optional key null', value: thread },
  { name: 'every optional key absent', value: minimalThread },
  { name: 'keys in reverse order', value: reversed(thread) },
  { name: 'waiting, every text at its bound', value: waitingThread },
  { name: 'done with its date and reason', value: doneThread },
  { name: 'a session origin', value: { ...thread, origin: 'session', originKey: 'session:machine-a/codex/one' } },
  {
    name: 'instants spelled with an offset and without milliseconds',
    value: {
      ...waitingThread,
      createdAt: '2026-10-24T12:00:00+02:00',
      updatedAt: '2026-10-24T10:00:00Z',
      waitingOn: { kind: 'jira-update', linkKey: 'jira:default/ABC-1', since: '2026-10-24T11:30:00+01:00' },
    },
  },
  { name: 'an instant in a date-only spelling', value: { ...thread, createdAt: '2026-10-24' } },
  { name: 'a revision at the largest safe integer', value: { ...thread, followRevision: Number.MAX_SAFE_INTEGER } },
  { name: 'null', value: null },
  { name: 'a list', value: [] },
  { name: 'a string', value: 'thread' },
  { name: 'title missing', value: without(thread, 'title') },
  { name: 'an extra key', value: { ...thread, extra: true } },
  { name: 'an own __proto__ key', value: withOwnProto(thread, {}) },
  { name: 'title a number', value: { ...thread, title: 7 } },
  { name: 'title blank', value: { ...thread, title: '   ' } },
  { name: 'title one over its bound', value: { ...thread, title: 't'.repeat(201) } },
  { name: 'note one over its bound', value: { ...waitingThread, note: 'n'.repeat(2001) } },
  { name: 'machine id empty', value: { ...thread, machineId: '' } },
  { name: 'createdAt not an instant', value: { ...thread, createdAt: 'yesterday' } },
  { name: 'createdAt a number', value: { ...thread, createdAt: 1_761_300_000_000 } },
  { name: 'an unknown follow state', value: { ...thread, followState: 'paused' } },
  { name: 'an unknown intent', value: { ...thread, intent: 'explore' } },
  { name: 'an unknown origin', value: { ...thread, origin: 'import' } },
  { name: 'revision zero', value: { ...thread, followRevision: 0 } },
  { name: 'revision fractional', value: { ...thread, followRevision: 1.5 } },
  { name: 'thread id not a UUID', value: { ...thread, threadId: 'thread-1' } },
  { name: 'thread id in upper case', value: { ...thread, threadId: 'ABCDEF00-0000-4000-8000-000000000001' } },
  { name: 'a user task with an origin key', value: { ...thread, originKey: 'github.com/test/repo#42' } },
  { name: 'a pull request task without its key', value: { ...thread, origin: 'pull-request' } },
  { name: 'done without its date', value: { ...doneThread, doneAt: null } },
  { name: 'followed with a done date', value: { ...thread, doneAt: at } },
  { name: 'followed with a done reason', value: { ...thread, doneReason: 'Finished.' } },
  { name: 'followed with what it waits for', value: { ...thread, waitingFor: 'A review' } },
  {
    name: 'followed with a wait',
    value: { ...thread, waitingOn: { kind: 'jira-update', linkKey: 'jira:default/ABC-1', since: at } },
  },
  {
    name: 'a wait of an unknown kind',
    value: { ...waitingThread, waitingOn: { ...waitingThread.waitingOn, kind: 'ci' } },
  },
  {
    name: 'a wait with an extra key',
    value: { ...waitingThread, waitingOn: { ...waitingThread.waitingOn, extra: 1 } },
  },
  {
    name: 'a wait whose date does not read',
    value: { ...waitingThread, waitingOn: { ...waitingThread.waitingOn, since: 'soon' } },
  },
];

// ---------------------------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------------------------

const link = {
  createdAt: at,
  detachedAt: null,
  key: 'github.com/test/repo#42',
  kind: 'pull-request',
  linkId: otherId,
  provenance: 'user',
  threadId: id,
};

const linkCases: readonly ValueCase[] = [
  { name: 'attached, detachedAt null', value: link },
  { name: 'detachedAt absent', value: without(link, 'detachedAt') },
  { name: 'detached', value: { ...link, detachedAt: '2026-10-25T10:00:00.000Z', provenance: 'declared' } },
  { name: 'keys in reverse order', value: reversed(link) },
  { name: 'a Jira issue key', value: { ...link, key: 'jira:default/ABC-1', kind: 'jira-issue', provenance: 'origin' } },
  {
    name: 'a session key',
    value: { ...link, key: 'session:machine-a/codex/one', kind: 'session', provenance: 'launched' },
  },
  { name: 'a branch key', value: { ...link, key: 'branch:github.com/test/repo@feature/x', kind: 'branch' } },
  {
    name: 'instants spelled with an offset',
    value: { ...link, createdAt: '2026-10-24T12:00:00+02:00', detachedAt: '2026-10-25T10:00:00Z' },
  },
  { name: 'null', value: null },
  { name: 'key missing', value: without(link, 'key') },
  { name: 'an extra key', value: { ...link, extra: true } },
  { name: 'a key of another kind', value: { ...link, key: 'jira:default/ABC-1' } },
  { name: 'a key one over its bound', value: { ...link, key: `github.com/test/repo#${'1'.repeat(620)}` } },
  { name: 'an unknown kind', value: { ...link, kind: 'commit' } },
  { name: 'an unknown provenance', value: { ...link, provenance: 'guessed' } },
  { name: 'link id not a UUID', value: { ...link, linkId: 'link-1' } },
  { name: 'createdAt not an instant', value: { ...link, createdAt: 'yesterday' } },
  { name: 'detachedAt a number', value: { ...link, detachedAt: 1_761_300_000_000 } },
];

// ---------------------------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------------------------

const event = { at, eventId: thirdId, kind: 'created', threadId: id };
const followEvent = {
  acknowledgedRemainders: Array.from({ length: 16 }, (_, index) => `${String(index)}${'r'.repeat(510)}`),
  at,
  eventId: thirdId,
  fromState: 'following',
  kind: 'follow-state',
  linkKey: 'github.com/test/repo#42',
  reason: 'r'.repeat(2000),
  threadId: id,
  toState: 'done',
};

const eventCases: readonly ValueCase[] = [
  { name: 'every optional key absent', value: event },
  {
    name: 'every optional key null',
    value: { ...event, acknowledgedRemainders: null, fromState: null, linkKey: null, reason: null, toState: null },
  },
  { name: 'every list and text at its bound', value: followEvent },
  { name: 'keys in reverse order', value: reversed(followEvent) },
  { name: 'an empty remainder list', value: { ...event, acknowledgedRemainders: [] } },
  { name: 'an instant spelled with an offset', value: { ...event, at: '2026-10-24T12:00:00+02:00' } },
  { name: 'a combination', value: { ...event, kind: 'combined', linkKey: 'jira:default/ABC-1' } },
  { name: 'null', value: null },
  { name: 'event id missing', value: without(event, 'eventId') },
  { name: 'an extra key', value: { ...event, extra: true } },
  { name: 'an unknown kind', value: { ...event, kind: 'deleted' } },
  { name: 'an unknown follow state', value: { ...event, toState: 'paused' } },
  {
    name: 'one remainder over the list bound',
    value: { ...followEvent, acknowledgedRemainders: [...followEvent.acknowledgedRemainders, 'x'] },
  },
  { name: 'a blank remainder', value: { ...event, acknowledgedRemainders: [' '] } },
  { name: 'a remainder one over its bound', value: { ...event, acknowledgedRemainders: ['r'.repeat(513)] } },
  { name: 'a remainder not a string', value: { ...event, acknowledgedRemainders: [1] } },
  { name: 'a reason one over its bound', value: { ...event, reason: 'r'.repeat(2001) } },
  { name: 'at not an instant', value: { ...event, at: 'yesterday' } },
];

// ---------------------------------------------------------------------------------------------
// Checkout status
// ---------------------------------------------------------------------------------------------

const checkout = { checkoutPath: '/work/repo', machineId: 'machine-a', observedAt: at, outcome: 'observed' };
const fullCheckout = {
  ahead: 2,
  behind: 0,
  branch: 'b'.repeat(256),
  checkoutPath: `/${'p'.repeat(4095)}`,
  dirty: true,
  headSha: 'abc123',
  lastCommitAt: at,
  machineId: 'm'.repeat(512),
  modifiedCount: 3,
  observedAt: at,
  outcome: 'observed',
  stagedCount: Number.MAX_SAFE_INTEGER,
  untrackedCount: 0,
  upstream: 'origin/feature',
};

const checkoutCases: readonly ValueCase[] = [
  { name: 'every optional key absent', value: checkout },
  {
    name: 'every optional key null',
    value: {
      ...checkout,
      ahead: null,
      behind: null,
      branch: null,
      dirty: null,
      headSha: null,
      lastCommitAt: null,
      modifiedCount: null,
      stagedCount: null,
      untrackedCount: null,
      upstream: null,
    },
  },
  { name: 'every field, texts at their bounds', value: fullCheckout },
  { name: 'keys in reverse order', value: reversed(fullCheckout) },
  { name: 'unknown keys, dropped', value: { ...checkout, extra: true, nested: { a: 1 } } },
  { name: 'an own __proto__ key carrying a branch', value: withOwnProto(checkout, { branch: 'planted' }) },
  {
    name: 'instants spelled with an offset and as milliseconds',
    value: { ...checkout, lastCommitAt: 1_761_300_000_000, observedAt: '2026-10-24T12:00:00+02:00' },
  },
  { name: 'a failed read', value: { ...checkout, outcome: 'timeout' } },
  { name: 'null', value: null },
  { name: 'checkout path missing', value: without(checkout, 'checkoutPath') },
  { name: 'checkout path blank', value: { ...checkout, checkoutPath: '  ' } },
  { name: 'checkout path one over its bound', value: { ...checkout, checkoutPath: `/${'p'.repeat(4096)}` } },
  { name: 'branch one over its bound', value: { ...checkout, branch: 'b'.repeat(257) } },
  { name: 'an unknown outcome', value: { ...checkout, outcome: 'lost' } },
  { name: 'a negative count', value: { ...checkout, ahead: -1 } },
  { name: 'a fractional count', value: { ...checkout, modifiedCount: 0.5 } },
  { name: 'a count past the safe integers', value: { ...checkout, stagedCount: Number.MAX_SAFE_INTEGER + 1 } },
  { name: 'dirty a string', value: { ...checkout, dirty: 'yes' } },
  { name: 'observedAt not an instant', value: { ...checkout, observedAt: 'yesterday' } },
  { name: 'observedAt an object', value: { ...checkout, observedAt: {} } },
];

// ---------------------------------------------------------------------------------------------
// Pull requests
// ---------------------------------------------------------------------------------------------

const pullRequest = {
  host: 'github.com',
  machineId: 'machine-a',
  number: 42,
  observedAt: at,
  outcome: 'observed',
  repository: 'test/repo',
};
const fullPullRequest = {
  ...pullRequest,
  accountLabel: 'account',
  baseRef: 'main',
  checksRollup: 'pending',
  closedAt: null,
  createdAt: '2026-10-20T10:00:00Z',
  crossRepository: false,
  discoveryRole: 'review-requested',
  draft: false,
  headRef: 'feature',
  history: {
    complete: true,
    items: [
      { actor: 'reviewer', at: '2026-10-21T10:00:00Z', kind: 'approved' },
      { at: '2026-10-22T10:00:00.000Z', kind: 'ready-for-review' },
    ],
  },
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  mergedAt: null,
  number: Number.MAX_SAFE_INTEGER,
  outcomeMessage: 'm'.repeat(512),
  reviewDecision: 'APPROVED',
  state: 'OPEN',
  title: 't'.repeat(256),
  unresolvedReviewThreads: 0,
  updatedAt: '2026-10-24T12:00:00+02:00',
  url: 'https://github.com/test/repo/pull/42',
};

const pullRequestCases: readonly ValueCase[] = [
  { name: 'every optional key absent', value: pullRequest },
  {
    name: 'every optional key null',
    value: {
      ...pullRequest,
      accountLabel: null,
      baseRef: null,
      checksRollup: null,
      closedAt: null,
      createdAt: null,
      discoveryRole: null,
      draft: null,
      headRef: null,
      history: null,
      mergeable: null,
      mergeStateStatus: null,
      mergedAt: null,
      outcomeMessage: null,
      reviewDecision: null,
      state: null,
      title: null,
      unresolvedReviewThreads: null,
      updatedAt: null,
      url: null,
    },
  },
  { name: 'every field, texts at their bounds', value: fullPullRequest },
  { name: 'keys in reverse order', value: reversed(fullPullRequest) },
  { name: 'a fork, merged', value: { ...pullRequest, crossRepository: true, mergedAt: at, state: 'MERGED' } },
  { name: 'closed without merging', value: { ...pullRequest, closedAt: '2026-10-24T10:00:00Z', state: 'CLOSED' } },
  { name: 'an empty history', value: { ...pullRequest, history: { complete: false, items: [] } } },
  {
    name: 'unknown keys at every level, dropped',
    value: {
      ...pullRequest,
      extra: 1,
      history: { complete: true, extra: 2, items: [{ at, extra: 3, kind: 'closed' }] },
    },
  },
  { name: 'an own __proto__ key carrying a title', value: withOwnProto(pullRequest, { title: 'planted' }) },
  { name: 'observedAt as milliseconds', value: { ...pullRequest, observedAt: 1_761_300_000_000 } },
  { name: 'a failed read', value: { ...pullRequest, outcome: 'unauthenticated', outcomeMessage: 'Sign in.' } },
  { name: 'null', value: null },
  { name: 'repository missing', value: without(pullRequest, 'repository') },
  { name: 'host blank', value: { ...pullRequest, host: ' ' } },
  { name: 'title one over its bound', value: { ...pullRequest, title: 't'.repeat(257) } },
  { name: 'number zero', value: { ...pullRequest, number: 0 } },
  { name: 'number fractional', value: { ...pullRequest, number: 1.5 } },
  { name: 'an unknown outcome', value: { ...pullRequest, outcome: 'lost' } },
  { name: 'an unknown state', value: { ...pullRequest, state: 'DRAFT' } },
  { name: 'an unknown mergeable answer', value: { ...pullRequest, mergeable: 'BLOCKED' } },
  { name: 'crossRepository null', value: { ...pullRequest, crossRepository: null } },
  { name: 'a lifecycle date with an offset', value: { ...pullRequest, closedAt: '2026-10-24T12:00:00+02:00' } },
  {
    name: 'a milestone of an unknown kind',
    value: { ...pullRequest, history: { complete: true, items: [{ at, kind: 'commented' }] } },
  },
  {
    name: 'one milestone over the history bound',
    value: {
      ...pullRequest,
      history: { complete: true, items: Array.from({ length: 81 }, () => ({ at, kind: 'approved' })) },
    },
  },
  { name: 'a history without its completeness', value: { ...pullRequest, history: { items: [] } } },
  { name: 'unresolved threads negative', value: { ...pullRequest, unresolvedReviewThreads: -1 } },
  { name: 'observedAt not an instant', value: { ...pullRequest, observedAt: 'yesterday' } },
];

// ---------------------------------------------------------------------------------------------
// Jira issues
// ---------------------------------------------------------------------------------------------

const jira = { key: 'ABC-1', machineId: 'machine-a', observedAt: at, outcome: 'observed' };
const comment = { authorLabel: 'Reviewer', createdAt: at, excerpt: 'Looks good.', id: '10001' };
const fullJira = {
  ...jira,
  assigneeLabel: 'a'.repeat(64),
  commentCount: 12,
  comments: Array.from({ length: 10 }, (_, index) => ({ ...comment, id: String(index), excerpt: 'e'.repeat(280) })),
  handedOff: true,
  outcomeMessage: null,
  parentKey: 'ABC-0',
  sprint: 'Sprint 1',
  status: 'In Review',
  statusCategory: 'in-progress',
  summary: 's'.repeat(256),
  updatedAt: '2026-10-24T12:00:00+02:00',
  url: 'https://example.atlassian.net/rest/api/3/issue/10001',
};

const jiraCases: readonly ValueCase[] = [
  { name: 'every optional key absent', value: jira },
  {
    name: 'every optional key null',
    value: {
      ...jira,
      assigneeLabel: null,
      commentCount: null,
      comments: null,
      outcomeMessage: null,
      parentKey: null,
      sprint: null,
      status: null,
      statusCategory: null,
      summary: null,
      updatedAt: null,
      url: null,
    },
  },
  { name: 'every field, texts and lists at their bounds', value: fullJira },
  { name: 'keys in reverse order', value: reversed(fullJira) },
  {
    name: 'a browse link kept as a browse link',
    value: { ...jira, url: 'https://example.atlassian.net/browse/ABC-1?x=1' },
  },
  { name: 'a link that is not a Jira link, dropped', value: { ...jira, url: 'https://example.com/elsewhere' } },
  { name: 'a link that is not a string, dropped', value: { ...jira, url: 7 } },
  { name: 'an empty comment list', value: { ...jira, comments: [] } },
  {
    name: 'unknown keys at every level, dropped',
    value: { ...jira, comments: [{ ...comment, extra: 1 }], extra: { a: 1 } },
  },
  { name: 'an own __proto__ key carrying a summary', value: withOwnProto(jira, { summary: 'planted' }) },
  {
    name: 'instants spelled with an offset and as milliseconds',
    value: {
      ...jira,
      comments: [{ ...comment, createdAt: 1_761_300_000_000 }],
      observedAt: '2026-10-24T12:00:00+02:00',
    },
  },
  { name: 'a failed read', value: { ...jira, outcome: 'network', outcomeMessage: 'Offline.' } },
  { name: 'null', value: null },
  { name: 'key missing', value: without(jira, 'key') },
  { name: 'key in lower case', value: { ...jira, key: 'abc-1' } },
  { name: 'an assignee that is an address', value: { ...jira, assigneeLabel: 'someone@example.com' } },
  { name: 'an assignee one over its bound', value: { ...jira, assigneeLabel: 'a'.repeat(65) } },
  { name: 'one comment over the list bound', value: { ...fullJira, comments: [...fullJira.comments, comment] } },
  { name: 'a comment with a blank id', value: { ...jira, comments: [{ ...comment, id: ' ' }] } },
  {
    name: 'a comment excerpt one over its bound',
    value: { ...jira, comments: [{ ...comment, excerpt: 'e'.repeat(281) }] },
  },
  { name: 'handedOff false', value: { ...jira, handedOff: false } },
  { name: 'a parent key that is not a key', value: { ...jira, parentKey: 'parent' } },
  { name: 'an unknown status category', value: { ...jira, statusCategory: 'blocked' } },
  { name: 'an unknown outcome', value: { ...jira, outcome: 'lost' } },
  { name: 'observedAt not an instant', value: { ...jira, observedAt: 'yesterday' } },
];

// ---------------------------------------------------------------------------------------------
// The API value of the Work thread's volume
// ---------------------------------------------------------------------------------------------

const apiValueCases: readonly ValueCase[] = [
  { name: 'zero', value: { knownCost: 0, state: 'zero', unpricedFreshTokens: 0 } },
  { name: 'measured', value: { knownCost: 1.25, state: 'measured', unpricedFreshTokens: 0 } },
  { name: 'partially measured', value: { knownCost: 1.25, state: 'partially measured', unpricedFreshTokens: 400 } },
  { name: 'partially measured at zero', value: { knownCost: 0, state: 'partially measured', unpricedFreshTokens: 0 } },
  { name: 'keys in reverse order', value: { unpricedFreshTokens: 400, state: 'partially measured', knownCost: 1.25 } },
  {
    name: 'the largest values',
    value: { knownCost: Number.MAX_VALUE, state: 'partially measured', unpricedFreshTokens: Number.MAX_SAFE_INTEGER },
  },
  { name: 'null', value: null },
  { name: 'a list', value: [0, 'zero', 0] },
  { name: 'an extra key', value: { extra: 1, knownCost: 0, state: 'zero', unpricedFreshTokens: 0 } },
  { name: 'a key missing', value: { knownCost: 0, state: 'zero' } },
  { name: 'a negative cost', value: { knownCost: -1, state: 'measured', unpricedFreshTokens: 0 } },
  { name: 'a cost as text', value: { knownCost: '1', state: 'measured', unpricedFreshTokens: 0 } },
  {
    name: 'fractional unpriced tokens',
    value: { knownCost: 1, state: 'partially measured', unpricedFreshTokens: 1.5 },
  },
  { name: 'negative unpriced tokens', value: { knownCost: 1, state: 'partially measured', unpricedFreshTokens: -1 } },
  {
    name: 'unpriced tokens past the safe integers',
    value: { knownCost: 1, state: 'partially measured', unpricedFreshTokens: Number.MAX_SAFE_INTEGER + 1 },
  },
  { name: 'an unknown state', value: { knownCost: 1, state: 'estimated', unpricedFreshTokens: 0 } },
  { name: 'zero with a cost', value: { knownCost: 1, state: 'zero', unpricedFreshTokens: 0 } },
  { name: 'measured at zero', value: { knownCost: 0, state: 'measured', unpricedFreshTokens: 0 } },
  { name: 'measured with unpriced tokens', value: { knownCost: 1, state: 'measured', unpricedFreshTokens: 5 } },
  { name: 'zero with unpriced tokens', value: { knownCost: 0, state: 'zero', unpricedFreshTokens: 5 } },
];

// ---------------------------------------------------------------------------------------------
// Placements: every spot of the two answers that holds a value of the family
// ---------------------------------------------------------------------------------------------

export const valueFamilies: readonly ValueFamily[] = [
  {
    cases: threadCases,
    name: 'thread',
    placements: [
      { answer: 'list', path: 'rows.0.thread', place: (value) => listRow({ thread: value }) },
      { answer: 'detail', path: 'row.thread', place: (value) => detailRow({ thread: value }) },
    ],
  },
  {
    cases: linkCases,
    name: 'link',
    placements: [
      { answer: 'list', path: 'rows.0.links.0', place: (value) => listRow({ links: [value] }) },
      { answer: 'detail', path: 'row.links.0', place: (value) => detailRow({ links: [value] }) },
      { answer: 'detail', path: 'detachedLinks.0', place: (value) => ({ ...detail, detachedLinks: [value] }) },
    ],
  },
  {
    cases: eventCases,
    name: 'event',
    placements: [{ answer: 'detail', path: 'events.0', place: (value) => ({ ...detail, events: [value] }) }],
  },
  {
    cases: checkoutCases,
    name: 'checkout status',
    placements: [
      {
        answer: 'list',
        path: 'rows.0.markers.local.0.latest',
        place: (value) => listRow({ markers: markers({ local: [localMarker(value, null)] }) }),
      },
      {
        answer: 'list',
        path: 'rows.0.markers.local.0.latestSuccessful',
        place: (value) => listRow({ markers: markers({ local: [localMarker(null, value)] }) }),
      },
      {
        answer: 'detail',
        path: 'row.markers.local.0.latest',
        place: (value) => detailRow({ markers: markers({ local: [localMarker(value, null)] }) }),
      },
      {
        answer: 'detail',
        path: 'row.markers.local.0.latestSuccessful',
        place: (value) => detailRow({ markers: markers({ local: [localMarker(null, value)] }) }),
      },
    ],
  },
  {
    cases: pullRequestCases,
    name: 'pull request',
    placements: [
      {
        answer: 'list',
        path: 'rows.0.markers.pullRequests.0.latest',
        place: (value) => listRow({ markers: markers({ pullRequests: [pullRequestMarker(value, null)] }) }),
      },
      {
        answer: 'list',
        path: 'rows.0.markers.pullRequests.0.latestSuccessful',
        place: (value) => listRow({ markers: markers({ pullRequests: [pullRequestMarker(null, value)] }) }),
      },
      {
        answer: 'detail',
        path: 'row.markers.pullRequests.0.latest',
        place: (value) => detailRow({ markers: markers({ pullRequests: [pullRequestMarker(value, null)] }) }),
      },
      {
        answer: 'detail',
        path: 'row.markers.pullRequests.0.latestSuccessful',
        place: (value) => detailRow({ markers: markers({ pullRequests: [pullRequestMarker(null, value)] }) }),
      },
    ],
  },
  {
    cases: jiraCases,
    name: 'Jira issue',
    placements: [
      {
        answer: 'list',
        path: 'rows.0.markers.jiraIssues.0.latest',
        place: (value) => listRow({ markers: markers({ jiraIssues: [jiraMarker(value, null)] }) }),
      },
      {
        answer: 'list',
        path: 'rows.0.markers.jiraIssues.0.latestSuccessful',
        place: (value) => listRow({ markers: markers({ jiraIssues: [jiraMarker(null, value)] }) }),
      },
      {
        answer: 'detail',
        path: 'row.markers.jiraIssues.0.latest',
        place: (value) => detailRow({ markers: markers({ jiraIssues: [jiraMarker(value, null)] }) }),
      },
      {
        answer: 'detail',
        path: 'row.markers.jiraIssues.0.latestSuccessful',
        place: (value) => detailRow({ markers: markers({ jiraIssues: [jiraMarker(null, value)] }) }),
      },
      {
        answer: 'list',
        path: 'jiraIntake.items.0.issue',
        place: (value) => ({
          ...list,
          jiraIntake: { items: [{ firstSeenAt: at, issue: value, key: 'jira:default/ABC-1' }], truncated: false },
        }),
      },
      {
        answer: 'list',
        path: 'combineSuggestions.items.0.issue',
        place: (value) => ({
          ...list,
          combineSuggestions: {
            items: [
              {
                blockers: [],
                issue: value,
                keptThreadId: id,
                participants: [id, otherId].map((threadId) => ({
                  followRevision: 1,
                  origin: 'jira-issue',
                  pullRequestKeys: [],
                  sessionCount: 1,
                  threadId,
                  title: 'Synthetic task',
                })),
                ticketKey: 'jira:default/ABC-1',
              },
            ],
            truncated: false,
          },
        }),
      },
    ],
  },
  {
    cases: apiValueCases,
    name: 'API value',
    placements: [
      {
        answer: 'list',
        path: 'rows.0.volume.apiValue',
        place: (value) => listRow({ volume: { ...row.volume, apiValue: value } }),
      },
      {
        answer: 'detail',
        path: 'row.volume.apiValue',
        place: (value) => detailRow({ volume: { ...row.volume, apiValue: value } }),
      },
    ],
  },
];

/** The value at `path` (dot-separated, as an issue path) inside `answer`. */
export const valueAt = (answer: unknown, path: string): unknown =>
  path
    .split('.')
    .reduce<unknown>(
      (current, segment) =>
        typeof current === 'object' && current !== null ? Reflect.get(current, segment) : undefined,
      answer,
    );
