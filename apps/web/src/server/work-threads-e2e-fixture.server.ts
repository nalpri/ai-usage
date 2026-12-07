// biome-ignore-all lint/style/noExcessiveLinesPerFile: legacy, plan 127
import {
  type CanonicalInstant,
  canonicalInstantFromDate,
  parseCanonicalInstant,
} from '@ai-usage/report-core/canonical-instant';
import { apiPriceMeasurement } from '@ai-usage/report-core/provenance';
import type {
  CheckoutStatusObservation,
  JiraIssueObservation,
  PullRequestObservation,
} from '@ai-usage/report-core/work-attention';
import {
  branchLinkKey,
  jiraIssueLinkKey,
  parseWorkThreadCommand,
  pullRequestLinkKey,
  sessionLinkKey,
  WORK_THREAD_BOUNDS,
  type WorkIntakeCommandResult,
  type WorkThread,
  type WorkThreadCommand,
  type WorkThreadCommandResult,
  type WorkThreadEvent,
  type WorkThreadLink,
  type WorkThreadLinkInput,
  type WorkThreadTaskCommand,
} from '@ai-usage/report-core/work-thread';
import {
  WORK_THREAD_VIEW_BOUNDS,
  type WorkThreadDetailDataset,
  type WorkThreadListDataset,
  type WorkThreadListQuery,
  type WorkThreadSessionVolume,
} from '@ai-usage/report-core/work-thread-view';
import {
  assembleWorkThreadDetail,
  assembleWorkThreadRows,
  assembleWorkThreadSources,
  mergeWorkThreadEvents,
  mergeWorkThreadLinks,
  type WorkThreadFactRecords,
  type WorkThreadRowScope,
  type WorkThreadRunStates,
  workThreadRowFacts,
} from '@ai-usage/report-data/work-thread-read';
import type { WorkThreadSessionEvidence } from '@ai-usage/usage-store/reader';
import type { WorkThreadServerPorts } from './work-threads.server';

/**
 * The synthetic composition of `workThreads` for the default e2e suite and the demo. It holds the
 * records the store would hold (tasks, links, history, served sessions, the latest source
 * observations keyed as the store keys them, and the fact producers' run states) and answers reads
 * through the production assembly of `@ai-usage/report-data/work-thread-read`. The web app may not
 * import the store writer, so what this fixture keeps of its own is the store's selection: the page
 * (filters, ordering, cursor), which sessions a link reads (a linked session and its declared or
 * attested children, unless detached), the Jira intake and the combination preview with its
 * blockers, and the command half. Every row, episode, mark, fact event and source status is the
 * production code.
 */

export const WORK_THREADS_SYNTHETIC_LABEL = 'Synthetic demo';
export const WORK_THREADS_SYNTHETIC_NOW = parseCanonicalInstant('2026-10-24T11:00:00.000Z');
export const WORK_THREADS_SYNTHETIC_MACHINE = 'fixture-machine';
export const WORK_THREADS_SYNTHETIC_LONG_TITLE =
  'feat: delegate independent read-only reviews across coding harnesses while preserving task history, reviewer context and explicit follow-up ownership';
const MAX_SYNTHETIC_THREADS = 200;
/** Recorded answers kept for replay; the oldest go first, so refused retries cannot grow the process. */
const MAX_SYNTHETIC_RECEIPTS = 2000;
export const WORK_THREADS_FIXTURE_IDS = {
  payments: '12000000-0000-4000-8000-000000000001',
  tests: '12000000-0000-4000-8000-000000000002',
  badges: '12000000-0000-4000-8000-000000000003',
  analysis: '12000000-0000-4000-8000-000000000004',
  uploads: '12000000-0000-4000-8000-000000000005',
  review: '12000000-0000-4000-8000-000000000006',
  sessions: '12000000-0000-4000-8000-000000000007',
  done: '12000000-0000-4000-8000-000000000008',
  longTitle: '12000000-0000-4000-8000-000000000009',
  mergedPr: '12000000-0000-4000-8000-000000000010',
  unknownDuration: '12000000-0000-4000-8000-000000000011',
  draft: '12000000-0000-4000-8000-000000000012',
  webhookTicket: '12000000-0000-4000-8000-000000000013',
  webhookPullRequest: '12000000-0000-4000-8000-000000000014',
} as const;

const at = (day: number, time = '09:00'): CanonicalInstant =>
  parseCanonicalInstant(`2026-10-${String(day).padStart(2, '0')}T${time}:00.000Z`);
const repository = 'synthetic/example-shop';
const host = 'github.example';
const machineId = WORK_THREADS_SYNTHETIC_MACHINE;
const SYNTHETIC_REVISION = 'synthetic-served-revision';

/** The fact producers' last runs on this machine: every source ran, and Jira collection is turned off. */
const syntheticRunStates = (): WorkThreadRunStates => {
  const ran = { disabled: false, failed: 0, machineId, message: WORK_THREADS_SYNTHETIC_LABEL, observed: 1 };
  return {
    runs: [
      { ...ran, ranAt: WORK_THREADS_SYNTHETIC_NOW, sourceId: 'checkouts.status' },
      { ...ran, ranAt: WORK_THREADS_SYNTHETIC_NOW, sourceId: 'github.pull-requests' },
      {
        ...ran,
        disabled: true,
        message: 'Synthetic demo: Jira collection is disabled; the last recorded issues remain available.',
        ranAt: at(23),
        sourceId: 'jira.issues',
      },
    ],
    skipped: 0,
  };
};

export interface FixtureRecord {
  events: WorkThreadEvent[];
  links: WorkThreadLink[];
  thread: WorkThread;
}

type ServedSession = WorkThreadSessionEvidence['sessions'][number];
const sessionKeyOf = (session: ServedSession): string =>
  sessionLinkKey({
    harness: session.harness,
    machineId: session.member.machineId,
    sessionId: session.member.sourceSessionId,
  });

/** The records the store holds beside the tasks: served sessions and the latest source observations. */
export interface SyntheticSources {
  /** The checkout a branch link names: where a served session of that branch ran. */
  readonly branchCheckouts: Map<string, string>;
  readonly checkouts: Map<string, WorkThreadFactRecords['checkouts'][number]>;
  readonly jiraIssues: Map<string, JiraIssueObservation>;
  readonly pullRequests: Map<string, PullRequestObservation>;
  readonly sessions: Map<string, ServedSession>;
}

const makeThread = (threadId: string, title: string, overrides: Partial<WorkThread> = {}): WorkThread => ({
  createdAt: at(19),
  doneAt: null,
  doneReason: null,
  followRevision: 1,
  followState: 'following',
  intent: 'change',
  machineId,
  note: null,
  objective: 'Synthetic demo: keep one task through its sessions and source updates.',
  origin: 'user',
  originKey: null,
  projectLabel: 'Example shop',
  threadId,
  title,
  updatedAt: WORK_THREADS_SYNTHETIC_NOW,
  waitingFor: null,
  waitingOn: null,
  ...overrides,
});

interface SessionSeed {
  readonly delegated?: readonly string[];
  /** Recorded active turn time; `null` when the harness recorded none. */
  readonly durationMs?: number | null;
  /** `null`: the harness recorded no end. */
  readonly endedAt?: CanonicalInstant | null;
  readonly harness?: string;
  readonly machine?: string;
  readonly origin?: string | null;
  readonly parent?: string | null;
  readonly projectLabel?: string;
  readonly startedAt?: CanonicalInstant;
  /** The session's volume as its served row carries it; `null` when the row has none to read. */
  readonly volume?: WorkThreadSessionVolume | null;
}

/** A fictional, fully priced session volume. */
const pricedVolume = (
  knownCost: number,
  overrides: Partial<WorkThreadSessionVolume> = {},
): WorkThreadSessionVolume => ({
  apiValue: apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost }),
  partial: false,
  rootOwnedCandidate: false,
  usageUnavailable: false,
  ...overrides,
});

/** A served session as the store's evidence read returns it: the harness's row, no Desktop record. */
const makeSession = (id: string, title: string, day: number, seed: SessionSeed = {}): ServedSession => {
  const endedAt = seed.endedAt === undefined ? at(day, '09:44') : seed.endedAt;
  const harness = seed.harness ?? 'claude';
  const parent = seed.parent ?? null;
  return {
    // The served campaign key names the machine, the harness and the root; the root's shown member count
    // is the store's to count, so `sessionEvidence` adds it as the store reads it.
    campaign: {
      key: [seed.machine ?? machineId, harness, parent ?? id].join(':'),
      root: parent === null,
      shownMembers: null,
    },
    volume: seed.volume === undefined ? pricedVolume(0.42) : seed.volume,
    desktop: null,
    // The store returns a first prompt only for a first-prompt title; these titles declare none.
    firstPrompt: null,
    harness,
    member: {
      activeAt: endedAt === null ? null : Date.parse(endedAt),
      branch: null,
      campaignRoot: parent === null,
      checkoutPath: null,
      delegatedSessions: (seed.delegated ?? []).map((sourceSessionId) => ({ harness: 'codex', sourceSessionId })),
      delegatedSessionsTruncated: false,
      durationMs: seed.durationMs === undefined ? 24 * 60_000 : seed.durationMs,
      machineId: seed.machine ?? machineId,
      origin: seed.origin === undefined ? 'human' : seed.origin,
      parentSourceSessionId: parent,
      projectLabel: seed.projectLabel ?? 'Example shop',
      rowId: `synthetic-row-${id}`,
      sourceSessionId: id,
      startedAt: seed.startedAt ?? at(day, '09:20'),
      title,
    },
  };
};

const pullRequest = (number: number, overrides: Partial<PullRequestObservation> = {}): PullRequestObservation => ({
  accountLabel: 'Synthetic demo',
  baseRef: 'main',
  checksRollup: 'success',
  closedAt: null,
  createdAt: at(19, '08:00'),
  discoveryRole: 'author',
  draft: false,
  headRef: `synthetic/pull-${number}`,
  host,
  machineId,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  mergedAt: null,
  number,
  observedAt: WORK_THREADS_SYNTHETIC_NOW,
  outcome: 'observed',
  outcomeMessage: null,
  repository,
  reviewDecision: 'REVIEW_REQUIRED',
  state: 'OPEN',
  title: `Synthetic pull request ${number}`,
  updatedAt: at(23),
  unresolvedReviewThreads: 0,
  url: `https://${host}/${repository}/pull/${number}`,
  ...overrides,
});

const jiraIssue = (key: string, overrides: Partial<JiraIssueObservation> = {}): JiraIssueObservation => ({
  url: `https://jira.example/browse/${key}`,
  assigneeLabel: 'Synthetic operator',
  commentCount: 0,
  comments: [],
  key,
  machineId,
  observedAt: at(23),
  outcome: 'observed',
  outcomeMessage: null,
  parentKey: null,
  sprint: null,
  status: 'In Progress',
  statusCategory: 'in-progress',
  summary: `Synthetic ticket ${key}`,
  updatedAt: at(23),
  ...overrides,
});
const doneIssue = (key: string): JiraIssueObservation => jiraIssue(key, { status: 'Done', statusCategory: 'done' });
/** The Jira CLI's own site: the only authority the stored Jira reads can prove. */
const ticketLinkKey = (key: string): string => jiraIssueLinkKey({ key, site: 'default' });

/** Assigned issues no seeded task follows, plus one (SHOP-2085) that a task already follows. */
const syntheticIntakeIssues = (): readonly JiraIssueObservation[] => [
  jiraIssue('SHOP-3001', {
    status: 'To Do',
    statusCategory: 'todo',
    summary: 'Synthetic: show delivery dates on the cart summary',
  }),
  jiraIssue('SHOP-3002', { status: 'To Review', summary: 'Synthetic: localise the coupon error messages' }),
  jiraIssue('SHOP-2085'),
];

const PRIMARY_CHECKOUT = '/synthetic/example-shop';
interface CheckoutSeed {
  readonly branch: string;
  readonly checkoutPath?: string;
  readonly modifiedCount?: number;
}
const checkoutObservation = ({
  branch,
  checkoutPath = PRIMARY_CHECKOUT,
  modifiedCount = 0,
}: CheckoutSeed): CheckoutStatusObservation => ({
  ahead: 0,
  behind: 0,
  branch,
  checkoutPath,
  dirty: modifiedCount > 0,
  headSha: 'a'.repeat(40),
  lastCommitAt: at(23),
  machineId,
  modifiedCount,
  observedAt: WORK_THREADS_SYNTHETIC_NOW,
  outcome: 'observed',
  stagedCount: 0,
  untrackedCount: 0,
  upstream: `origin/${branch}`,
});

/** Monotonic identities, so history entries recorded at one instant keep the order they were written in. */
const identities = (prefix: string): (() => string) => {
  let next = 0;
  return () => {
    next += 1;
    return `${prefix}-0000-4000-8000-${next.toString(16).padStart(12, '0')}`;
  };
};

interface TaskSeed {
  readonly checkouts?: readonly CheckoutSeed[];
  readonly jiraIssues?: readonly JiraIssueObservation[];
  readonly pullRequests?: readonly PullRequestObservation[];
  /** Linked sessions; their declared children are served beside them. */
  readonly sessions?: readonly ServedSession[];
}

const seedRecords = (
  sources: SyntheticSources,
  ids: { readonly event: () => string; readonly link: () => string },
): FixtureRecord[] => {
  const record = (thread: WorkThread, seed: TaskSeed = {}): FixtureRecord => {
    const sessions = seed.sessions ?? [];
    const inputs: WorkThreadLinkInput[] = [
      ...(seed.checkouts ?? []).map((checkout) => {
        const key = branchLinkKey({ host, ref: checkout.branch, repository });
        const observation = checkoutObservation(checkout);
        sources.branchCheckouts.set(key, observation.checkoutPath);
        // One latest observation per checkout, as the store keeps it: the first task to name a path wins.
        if (!sources.checkouts.has(observation.checkoutPath)) {
          sources.checkouts.set(observation.checkoutPath, {
            countsChangedAt: null,
            latest: observation,
            latestObserved: null,
          });
        }
        return { key, kind: 'branch' as const };
      }),
      ...(seed.pullRequests ?? []).map((observation) => {
        const key = pullRequestLinkKey(observation);
        sources.pullRequests.set(key, observation);
        return { key, kind: 'pull-request' as const };
      }),
      ...(seed.jiraIssues ?? []).map((observation) => {
        const key = ticketLinkKey(observation.key);
        sources.jiraIssues.set(key, observation);
        return { key, kind: 'jira-issue' as const };
      }),
      ...sessions.map((session) => ({ key: sessionKeyOf(session), kind: 'session' as const })),
    ];
    for (const session of sessions) {
      sources.sessions.set(sessionKeyOf(session), session);
    }
    const links: WorkThreadLink[] = inputs.map((input) => {
      let provenance: WorkThreadLink['provenance'] = 'user';
      if (thread.origin !== 'user') {
        provenance = input.key === thread.originKey ? 'origin' : 'declared';
      }
      return {
        ...input,
        createdAt: thread.createdAt,
        detachedAt: null,
        linkId: ids.link(),
        provenance,
        threadId: thread.threadId,
      };
    });
    const events: WorkThreadEvent[] = [
      {
        acknowledgedRemainders: [],
        at: thread.createdAt,
        eventId: ids.event(),
        fromState: null,
        kind: 'created',
        linkKey: null,
        reason: 'Synthetic demo: task created.',
        threadId: thread.threadId,
        toState: thread.followState,
      },
      ...links
        .filter((link) => link.provenance !== 'user')
        .map((link) => ({
          acknowledgedRemainders: [],
          at: thread.createdAt,
          eventId: ids.event(),
          fromState: null,
          kind: 'link-added' as const,
          linkKey: link.key,
          reason: 'Synthetic demo: declared source association.',
          threadId: thread.threadId,
          toState: null,
        })),
    ];
    return { events, links, thread };
  };
  const served = (...sessions: readonly ServedSession[]): void => {
    for (const session of sessions) {
      sources.sessions.set(sessionKeyOf(session), session);
    }
  };
  const uploadsCheckout = `${PRIMARY_CHECKOUT}/.claude/worktrees/uploads`;
  served(
    ...Array.from({ length: 17 }, (_, index) =>
      makeSession(`ownership-child-${index + 1}`, `Review ownership scenario ${index + 1}`, 21, {
        origin: 'delegated',
        parent: 'ownership-design',
      }),
    ),
    makeSession('ownership-handoff-child', 'Review handoff evidence', 22, {
      durationMs: 18 * 60_000,
      endedAt: at(22, '22:48'),
      origin: 'delegated',
      parent: 'ownership-check',
      startedAt: at(22, '22:30'),
    }),
  );
  const records = [
    record(
      makeThread(WORK_THREADS_FIXTURE_IDS.payments, 'Prevent duplicate payments', {
        objective: 'A payment retry must never charge the same order twice.',
      }),
      {
        checkouts: [{ branch: 'fix/SHOP-2085/payment-retry' }],
        jiraIssues: [jiraIssue('SHOP-2085')],
        pullRequests: [pullRequest(1487, { reviewDecision: 'CHANGES_REQUESTED', unresolvedReviewThreads: 2 })],
        sessions: [
          makeSession('payment-approaches', 'Compare retry approaches', 19, {
            durationMs: 14 * 60_000,
            endedAt: at(22, '13:33'),
          }),
          // Its served row could not be read: the task's value is a lower bound.
          makeSession('payment-logs', 'Confirm the cause in the logs', 20, { volume: null }),
          makeSession('payment-guard', 'Add the duplicate payment guard', 22, { delegated: ['payment-tests'] }),
          makeSession('payment-review', 'Respond to the review', 24, { harness: 'codex' }),
          makeSession('payment-tests', 'Check the retry invariant', 22, { harness: 'codex', origin: 'delegated' }),
        ],
      },
    ),
    record(makeThread(WORK_THREADS_FIXTURE_IDS.tests, 'Bring the E2E tests up to date'), {
      checkouts: [{ branch: 'fix/SHOP-1740/e2e' }],
      pullRequests: [
        pullRequest(1478, { checksRollup: 'failure', mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }),
      ],
      sessions: [makeSession('refresh-tests', 'Inspect the failing browser tests', 19)],
    }),
    record(
      makeThread(WORK_THREADS_FIXTURE_IDS.badges, 'Clarify promotional badges', {
        followState: 'waiting',
        intent: 'analysis',
        waitingFor: 'A product answer on SHOP-1998',
        waitingOn: { kind: 'jira-update', linkKey: ticketLinkKey('SHOP-1998'), since: at(20) },
      }),
      {
        jiraIssues: [jiraIssue('SHOP-1998')],
        sessions: [makeSession('badge-analysis', 'Clarify the promotion rules', 20)],
      },
    ),
    record(
      makeThread(WORK_THREADS_FIXTURE_IDS.analysis, 'Understand a declined payment', {
        intent: 'analysis',
        objective: 'Explain why the payment was declined. No code change is needed.',
      }),
      { sessions: [makeSession('payment-analysis', 'Explain the payment refusal', 24)] },
    ),
    record(makeThread(WORK_THREADS_FIXTURE_IDS.uploads, 'Fix file uploads'), {
      checkouts: [{ branch: 'fix/SHOP-2086/uploads', checkoutPath: uploadsCheckout }],
      jiraIssues: [doneIssue('SHOP-2086')],
      pullRequests: [
        pullRequest(1479, {
          history: {
            complete: true,
            items: [
              { actor: 'synthetic-author', at: at(20, '11:30'), kind: 'ready-for-review' },
              { actor: 'synthetic-reviewer', at: at(21, '15:10'), kind: 'changes-requested' },
              { actor: 'synthetic-reviewer', at: at(22, '10:05'), kind: 'approved' },
            ],
          },
          mergedAt: at(23),
          reviewDecision: 'APPROVED',
          state: 'MERGED',
        }),
      ],
      sessions: [
        // A measured zero beside a session without usage counters: a lower bound whose known part is zero.
        makeSession('upload-fix', 'Repair upload validation', 20, { volume: pricedVolume(0) }),
        makeSession('upload-check', 'Check the file upload fix', 21, {
          volume: pricedVolume(0, { usageUnavailable: true }),
        }),
      ],
    }),
    record(
      makeThread(WORK_THREADS_FIXTURE_IDS.review, 'Check cart rounding', {
        intent: 'review',
        objective: 'Review the rounding change before the author merges it.',
      }),
      { pullRequests: [pullRequest(1492, { discoveryRole: 'review-requested' })] },
    ),
    record(
      makeThread(WORK_THREADS_FIXTURE_IDS.sessions, 'Connect sessions to a task', {
        projectLabel: 'ai-usage',
        objective: 'Keep related sessions together without inferring links from timing.',
      }),
      {
        checkouts: [{ branch: 'feat/work-threads', checkoutPath: '/synthetic/ai-usage', modifiedCount: 3 }],
        sessions: [
          makeSession('thread-implementation', 'Implement explicit session links', 24, {
            durationMs: null,
            endedAt: null,
            projectLabel: 'ai-usage',
          }),
        ],
      },
    ),
    record(
      makeThread(WORK_THREADS_FIXTURE_IDS.done, 'Review the receipt wording', {
        doneAt: at(23),
        followState: 'done',
        intent: 'review',
        doneReason: 'The wording review is complete.',
      }),
      { sessions: [makeSession('receipt-review', 'Review receipt copy', 21)] },
    ),
    record(
      makeThread(WORK_THREADS_FIXTURE_IDS.longTitle, WORK_THREADS_SYNTHETIC_LONG_TITLE, {
        createdAt: WORK_THREADS_SYNTHETIC_NOW,
        origin: 'pull-request',
        originKey: pullRequestLinkKey({ host, repository, number: 1501 }),
      }),
      {
        pullRequests: [
          pullRequest(1501, {
            createdAt: at(21, '10:15'),
            reviewDecision: 'APPROVED',
            title: WORK_THREADS_SYNTHETIC_LONG_TITLE,
          }),
        ],
        sessions: [
          makeSession('ownership-design', 'Compare delegated review ownership', 21),
          makeSession('ownership-check', 'Check the review handoff', 22, {
            endedAt: at(23, '02:19'),
            startedAt: at(22, '22:06'),
          }),
        ],
      },
    ),
    record(
      makeThread(WORK_THREADS_FIXTURE_IDS.mergedPr, 'Verify the receipt export', {
        createdAt: WORK_THREADS_SYNTHETIC_NOW,
        origin: 'pull-request',
        originKey: pullRequestLinkKey({ host, repository, number: 1502 }),
      }),
      {
        pullRequests: [
          pullRequest(1502, {
            createdAt: at(20, '10:15'),
            mergedAt: at(23, '14:49'),
            reviewDecision: null,
            state: 'MERGED',
            title: 'Verify the receipt export',
            updatedAt: at(23, '14:49'),
          }),
        ],
      },
    ),
    record(
      makeThread(WORK_THREADS_FIXTURE_IDS.unknownDuration, 'Explain the inventory warning', {
        createdAt: at(23, '09:58'),
        intent: 'analysis',
        origin: 'session',
        originKey: sessionLinkKey({ harness: 'claude', machineId, sessionId: 'inventory-explanation' }),
      }),
      {
        sessions: [
          makeSession('inventory-explanation', 'Explain the inventory warning', 23, {
            durationMs: null,
            endedAt: at(23, '09:58'),
          }),
        ],
      },
    ),
    record(
      makeThread(WORK_THREADS_FIXTURE_IDS.draft, 'Draft the notification preferences', {
        createdAt: WORK_THREADS_SYNTHETIC_NOW,
        origin: 'pull-request',
        originKey: pullRequestLinkKey({ host, repository, number: 1504 }),
      }),
      {
        pullRequests: [
          pullRequest(1504, {
            createdAt: at(22, '15:10'),
            draft: true,
            reviewDecision: null,
            title: 'Draft the notification preferences',
          }),
        ],
      },
    ),
    // One ticket followed by two tasks, as discovery left them before ADR 0079: a combination to preview.
    record(
      makeThread(WORK_THREADS_FIXTURE_IDS.webhookTicket, 'Webhook deliveries are lost after a timeout', {
        createdAt: at(17),
        origin: 'jira-issue',
        originKey: ticketLinkKey('SHOP-3100'),
      }),
      { jiraIssues: [jiraIssue('SHOP-3100')] },
    ),
    record(
      makeThread(WORK_THREADS_FIXTURE_IDS.webhookPullRequest, '(SHOP-3100) Retry webhook deliveries with backoff', {
        createdAt: at(18),
        intent: 'change',
        origin: 'pull-request',
        originKey: pullRequestLinkKey({ host, repository, number: 1510 }),
      }),
      {
        jiraIssues: [jiraIssue('SHOP-3100')],
        pullRequests: [pullRequest(1510, { title: '(SHOP-3100) Retry webhook deliveries with backoff' })],
      },
    ),
  ];
  // These identities belong to the existing synthetic served-session client used by /work/sessions.
  // Keeping them here lets the real picker query link that existing session into the same task.
  const campaign = (id: string, title: string, start: string, end: string, seed: SessionSeed = {}) =>
    makeSession(id, title, 19, {
      durationMs: Date.parse(end) - Date.parse(start),
      endedAt: parseCanonicalInstant(end),
      harness: 'codex',
      projectLabel: 'ai-usage',
      startedAt: parseCanonicalInstant(start),
      ...seed,
    });
  served(
    campaign('campaign-root', 'Build report UI', '2026-06-11T08:00:00.000Z', '2026-06-11T09:42:00.000Z'),
    campaign('campaign-child', 'Review analytics model', '2026-06-10T18:15:00.000Z', '2026-06-10T18:44:00.000Z', {
      origin: 'delegated',
    }),
    campaign('opencode-classifier', 'Tune collector fixtures', '2026-05-25T13:05:00.000Z', '2026-05-25T14:18:00.000Z', {
      origin: 'automated-review',
    }),
    campaign('cursor-fixture', 'Explore report sketch', '2026-04-12T09:20:00.000Z', '2026-04-12T10:05:00.000Z', {
      harness: 'cursor',
      machine: 'fixture-machine-secondary',
      origin: null,
    }),
    campaign(
      'claude-history-fallback',
      'Recover Claude history',
      '2026-06-09T18:15:00.000Z',
      '2026-06-09T18:44:00.000Z',
      { harness: 'claude', origin: null },
    ),
  );
  return records;
};

/**
 * A campaign root counts its served members except classifiers and the members the task detached, as the
 * store's evidence read does.
 */
const withShownMembers = (
  sessions: ReadonlyMap<string, ServedSession>,
  vetoed: ReadonlySet<string>,
  session: ServedSession,
): ServedSession => {
  const { campaign } = session;
  if (campaign?.root !== true) {
    return session;
  }
  const shownMembers = [...sessions.values()].filter(
    (candidate) =>
      candidate.campaign?.key === campaign.key &&
      candidate.member.origin !== 'classifier' &&
      !vetoed.has(sessionKeyOf(candidate)),
  ).length;
  return { ...session, campaign: { ...campaign, shownMembers } };
};

/** The sessions a task's active links read, as the store selects them; `truncated` when one is missing. */
const sessionEvidence = (
  sessions: ReadonlyMap<string, ServedSession>,
  branchCheckouts: ReadonlyMap<string, string>,
  links: readonly WorkThreadLink[],
): WorkThreadSessionEvidence => {
  const active = links.filter((link) => link.detachedAt === null);
  const activeKeys = new Set(active.map((link) => link.key));
  // A session detached from the task and not linked again stays out, even as a declared child.
  const vetoed = new Set(
    links
      .filter((link) => link.kind === 'session' && link.detachedAt !== null && !activeKeys.has(link.key))
      .map((link) => link.key),
  );
  const childrenOf = (root: ServedSession): ServedSession[] =>
    [...sessions.values()].filter(
      (candidate) =>
        candidate.member.machineId === root.member.machineId &&
        !vetoed.has(sessionKeyOf(candidate)) &&
        ((candidate.harness === root.harness &&
          candidate.member.parentSourceSessionId === root.member.sourceSessionId) ||
          (root.harness === 'claude' &&
            (root.member.delegatedSessions ?? []).some(
              (delegated) =>
                delegated.harness === candidate.harness &&
                delegated.sourceSessionId === candidate.member.sourceSessionId,
            ))),
    );
  const selected = new Map<string, ServedSession>();
  const branchCheckoutRecords: WorkThreadSessionEvidence['branchCheckouts'][number][] = [];
  let truncated = false;
  for (const link of active) {
    const root = link.kind === 'session' ? sessions.get(link.key) : undefined;
    const checkoutPath = link.kind === 'branch' ? branchCheckouts.get(link.key) : undefined;
    if (checkoutPath !== undefined) {
      branchCheckoutRecords.push({ checkoutPath, key: link.key, machineId });
    }
    if (link.kind !== 'session') {
      continue;
    }
    if (root === undefined) {
      truncated = true;
      continue;
    }
    selected.set(link.key, root);
    const children = childrenOf(root);
    truncated ||= children.length > WORK_THREAD_VIEW_BOUNDS.maxEpisodeChildren;
    for (const child of children.slice(0, WORK_THREAD_VIEW_BOUNDS.maxEpisodeChildren)) {
      selected.set(sessionKeyOf(child), child);
    }
  }
  return {
    branchCheckouts: branchCheckoutRecords,
    branchSessionLinks: [],
    generatedAt: WORK_THREADS_SYNTHETIC_NOW,
    revision: SYNTHETIC_REVISION,
    sessions: [...selected.values()].map((session) => withShownMembers(sessions, vetoed, session)),
    truncated,
  };
};

const fail = (
  failure: Extract<WorkThreadCommandResult, { readonly ok: false }>['failure'],
  currentRevision: number | null,
  message: string,
): WorkThreadCommandResult => ({ currentRevision, failure, message, ok: false });

const result = (thread: WorkThread, applied = true): WorkThreadCommandResult => ({
  applied,
  followRevision: thread.followRevision,
  ok: true,
  threadId: thread.threadId,
});

const emptySources = (): SyntheticSources => ({
  branchCheckouts: new Map(),
  checkouts: new Map(),
  jiraIssues: new Map(),
  pullRequests: new Map(),
  sessions: new Map(),
});
const recordIdentities = () => ({ event: identities('13000000'), link: identities('14000000') });

/**
 * A fresh copy of the records a seeded store starts from, before any command or intake issue: lets a
 * test assemble the rows from the records themselves rather than from what the reads return.
 */
export const syntheticWorkThreadSeed = (): {
  readonly records: readonly FixtureRecord[];
  readonly runStates: WorkThreadRunStates;
  readonly sources: SyntheticSources;
} => {
  const sources = emptySources();
  return { records: seedRecords(sources, recordIdentities()), runStates: syntheticRunStates(), sources };
};

/**
 * A session's native request read as the store returns it for these records: a Codex session has a
 * native observation that declared no request; a Claude session without a Desktop record, like any
 * other harness, has none, so it reads partial and unobserved.
 */
const nativeRequestsRead = (
  session: ServedSession,
): WorkThreadFactRecords['nativeRequests'] extends ReadonlyMap<string, infer Read> ? Read : never =>
  session.harness === 'codex'
    ? { observedAt: WORK_THREADS_SYNTHETIC_NOW, partial: false, requests: [] }
    : { observedAt: null, partial: true, requests: [] };

/** No disk, harness or source API is consulted. Each instance owns its commands and fictional facts. */
export const createSyntheticWorkThreadStore = (
  options: {
    readonly now?: () => Date;
    /** The fact producers' run states; by default every source ran and Jira collection is disabled. */
    readonly runStates?: WorkThreadRunStates;
    readonly seed?: boolean;
  } = {},
): WorkThreadServerPorts => {
  const sources = emptySources();
  const ids = recordIdentities();
  const initial = options.seed === false ? [] : seedRecords(sources, ids);
  const records = new Map(initial.map((record) => [record.thread.threadId, record]));
  const commands = new Map<string, WorkThreadCommandResult | WorkIntakeCommandResult>();
  const intakeIssues = options.seed === false ? [] : syntheticIntakeIssues();
  for (const issue of intakeIssues) {
    if (!sources.jiraIssues.has(ticketLinkKey(issue.key))) {
      sources.jiraIssues.set(ticketLinkKey(issue.key), issue);
    }
  }
  const facts = workThreadRowFacts({
    checkouts: [...sources.checkouts.values()],
    jiraIssues: [...sources.jiraIssues.values()].map((latest) => ({ latest, latestObserved: null })),
    nativeRequests: new Map([...sources.sessions].map(([key, session]) => [key, nativeRequestsRead(session)])),
    pullRequests: [...sources.pullRequests.values()].map((latest) => ({ latest, latestObserved: null })),
    truncated: new Set(),
  });
  const runStates = options.runStates ?? syntheticRunStates();
  const dismissedIntake = new Set<string>();
  const jiraIntake = (): WorkThreadListDataset['jiraIntake'] => {
    const followed = new Set(
      [...records.values()]
        .filter((record) => record.thread.followState !== 'done')
        .flatMap((record) => activeLinks(record).map((link) => link.key)),
    );
    return {
      items: intakeIssues
        .map((issue) => ({ firstSeenAt: at(21), issue, key: ticketLinkKey(issue.key) }))
        .filter((item) => !(followed.has(item.key) || dismissedIntake.has(item.key))),
      truncated: false,
    };
  };
  const now = (): CanonicalInstant => canonicalInstantFromDate(options.now?.() ?? new Date(WORK_THREADS_SYNTHETIC_NOW));

  // Combined tasks (ADR 0080): member id -> kept id. Members keep their records; the kept row reads theirs.
  const keptOf = new Map<string, string>();
  const membersOf = (keptId: string): FixtureRecord[] =>
    [...keptOf].flatMap(([memberId, kept]) => {
      const member = kept === keptId ? records.get(memberId) : undefined;
      return member ? [member] : [];
    });
  const reference = (record: FixtureRecord) => ({ threadId: record.thread.threadId, title: record.thread.title });
  /** The task as the store gathers it: members' links and history merged, its sessions selected. */
  const scopeOf = (record: FixtureRecord): WorkThreadRowScope => {
    const members = membersOf(record.thread.threadId);
    const combinedThreads = members.map(reference);
    const combined = {
      eventsByThread: new Map(members.map((member) => [member.thread.threadId, member.events])),
      linksByThread: new Map(members.map((member) => [member.thread.threadId, member.links])),
    };
    const links = mergeWorkThreadLinks(record.thread.threadId, record.links, combinedThreads, combined);
    return {
      combinedThreads,
      events: mergeWorkThreadEvents(record.events, combinedThreads, combined),
      evidence: sessionEvidence(sources.sessions, sources.branchCheckouts, links),
      links,
      thread: record.thread,
    };
  };
  const activeLinks = (record: FixtureRecord): WorkThreadLink[] =>
    scopeOf(record).links.filter((link) => link.detachedAt === null);
  const ticketsOf = (record: FixtureRecord): string[] => [
    ...new Set(
      record.links.filter((link) => link.kind === 'jira-issue' && link.detachedAt === null).map((link) => link.key),
    ),
  ];
  const openTicketGroups = (): Map<string, FixtureRecord[]> => {
    const groups = new Map<string, FixtureRecord[]>();
    for (const record of records.values()) {
      if (record.thread.followState !== 'done') {
        for (const ticket of ticketsOf(record)) {
          groups.set(ticket, [...(groups.get(ticket) ?? []), record]);
        }
      }
    }
    return groups;
  };
  const blockersOf = (group: readonly FixtureRecord[]): string[] =>
    group.flatMap(({ thread }) => {
      const name = `“${thread.title.slice(0, 60)}”`;
      return [
        ...(thread.followState === 'following' ? [] : [`${name} is Waiting; resume following it first.`]),
        ...(thread.intent === 'review' ? [`${name} is a review; a review stays its own task.`] : []),
        ...(thread.note === null ? [] : [`${name} has a note; move or clear it first.`]),
        ...(keptOf.has(thread.threadId) || membersOf(thread.threadId).length > 0
          ? [`${name} is already part of a combination.`]
          : []),
      ];
    });
  const keptFor = (group: readonly FixtureRecord[], ticket: string): FixtureRecord | undefined =>
    group.find((record) => record.thread.originKey === ticket) ??
    group.toSorted((left, right) => left.thread.createdAt.localeCompare(right.thread.createdAt))[0];
  const combineSuggestions = (): WorkThreadListDataset['combineSuggestions'] => ({
    items: [...openTicketGroups()]
      .filter(
        ([, group]) =>
          new Set(group.map((record) => keptOf.get(record.thread.threadId) ?? record.thread.threadId)).size > 1,
      )
      .flatMap(([ticketKey, group]) => {
        const kept = keptFor(group, ticketKey);
        return kept
          ? [
              {
                blockers: blockersOf(group),
                issue: sources.jiraIssues.get(ticketKey) ?? null,
                keptThreadId: kept.thread.threadId,
                participants: group.map((record) => ({
                  followRevision: record.thread.followRevision,
                  origin: record.thread.origin,
                  pullRequestKeys: record.links
                    .filter((link) => link.kind === 'pull-request' && link.detachedAt === null)
                    .map((link) => link.key),
                  sessionCount: record.links.filter((link) => link.kind === 'session' && link.detachedAt === null)
                    .length,
                  threadId: record.thread.threadId,
                  title: record.thread.title,
                })),
                ticketKey,
              },
            ]
          : [];
      }),
    truncated: false,
  });
  const appendEvent = (
    record: FixtureRecord,
    event: Partial<WorkThreadEvent> & Pick<WorkThreadEvent, 'kind'>,
  ): void => {
    record.events.push({
      acknowledgedRemainders: [],
      at: now(),
      eventId: ids.event(),
      fromState: null,
      linkKey: null,
      reason: null,
      threadId: record.thread.threadId,
      toState: null,
      ...event,
    });
    record.thread = { ...record.thread, updatedAt: now() };
  };
  const addLink = (record: FixtureRecord, input: WorkThreadLinkInput): boolean => {
    if (activeLinks(record).some((link) => link.kind === input.kind && link.key === input.key)) {
      return false;
    }
    // Explicit reattachment creates a new association; the old detached link remains in history.
    record.links.push({
      key: input.key,
      kind: input.kind,
      createdAt: now(),
      detachedAt: null,
      linkId: ids.link(),
      provenance: 'user',
      threadId: record.thread.threadId,
    });
    appendEvent(record, { kind: 'link-added', linkKey: input.key });
    return true;
  };
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
  const apply = (command: WorkThreadCommand): WorkThreadCommandResult | WorkIntakeCommandResult => {
    if (command.op === 'dismiss-intake') {
      const applied = dismissedIntake.has(command.key) !== command.dismissed;
      if (command.dismissed) {
        dismissedIntake.add(command.key);
      } else {
        dismissedIntake.delete(command.key);
      }
      return { applied, followRevision: 1, ok: true, threadId: null };
    }
    const commandThreadId = 'threadId' in command ? command.threadId : null;
    const keptId = commandThreadId === null ? undefined : keptOf.get(commandThreadId);
    if (keptId !== undefined) {
      const kept = records.get(keptId);
      return fail(
        'task-combined',
        records.get(commandThreadId ?? '')?.thread.followRevision ?? null,
        `This task was combined into “${kept?.thread.title ?? keptId}”; act on that task or separate it first.`,
      );
    }
    if (command.op === 'combine') {
      const group = openTicketGroups().get(command.ticketKey) ?? [];
      const expected = new Map(command.participants.map((item) => [item.threadId, item.expectedRevision]));
      const kept = records.get(command.threadId);
      if (!kept) {
        return fail('not-found', null, 'This task could not be found.');
      }
      if (group.length !== expected.size || group.some((candidate) => !expected.has(candidate.thread.threadId))) {
        return fail(
          'stale-preview',
          kept.thread.followRevision,
          'The tasks following this ticket changed since the preview; review the combination again.',
        );
      }
      const changed = group.find(
        (candidate) => candidate.thread.followRevision !== expected.get(candidate.thread.threadId),
      );
      if (changed) {
        return fail(
          'revision-conflict',
          changed.thread.followRevision,
          `“${changed.thread.title}” changed since the preview`,
        );
      }
      const blockers = blockersOf(group);
      if (blockers.length > 0) {
        return fail('invalid-transition', kept.thread.followRevision, blockers.join(' '));
      }
      const members = group.filter((candidate) => candidate !== kept);
      for (const member of members) {
        keptOf.set(member.thread.threadId, kept.thread.threadId);
        member.thread = { ...member.thread, followRevision: member.thread.followRevision + 1 };
        appendEvent(member, {
          kind: 'combined',
          linkKey: command.ticketKey,
          reason: `Combined into “${kept.thread.title}”`,
        });
      }
      kept.thread = { ...kept.thread, followRevision: kept.thread.followRevision + 1 };
      appendEvent(kept, {
        kind: 'combined',
        linkKey: command.ticketKey,
        reason: `Combined ${members.length} ${members.length === 1 ? 'task' : 'tasks'}: ${members.map((member) => `“${member.thread.title}”`).join(', ')}`,
      });
      return result(kept.thread);
    }
    if (command.op === 'separate') {
      const kept = records.get(command.threadId);
      if (!kept) {
        return fail('not-found', null, 'This task could not be found.');
      }
      if (kept.thread.followRevision !== command.expectedRevision) {
        return fail(
          'revision-conflict',
          kept.thread.followRevision,
          'The task changed since this command was prepared',
        );
      }
      const members = membersOf(kept.thread.threadId);
      if (members.length === 0) {
        return fail('invalid-transition', kept.thread.followRevision, 'No task is combined into this one');
      }
      for (const member of members) {
        keptOf.delete(member.thread.threadId);
        member.thread = { ...member.thread, followRevision: member.thread.followRevision + 1 };
        appendEvent(member, { kind: 'separated', reason: `Separated from “${kept.thread.title}”` });
      }
      kept.thread = { ...kept.thread, followRevision: kept.thread.followRevision + 1 };
      appendEvent(kept, {
        kind: 'separated',
        reason: `Separated ${members.length} ${members.length === 1 ? 'task' : 'tasks'}`,
      });
      return result(kept.thread);
    }
    if (command.op === 'create') {
      // Seeded and Done tasks count too. Receipt replay happens before applying a new command.
      if (records.size >= MAX_SYNTHETIC_THREADS) {
        return fail(
          'invalid-transition',
          null,
          `Synthetic demo has reached its limit of ${MAX_SYNTHETIC_THREADS} tasks. Restart the demo to create more.`,
        );
      }
      const thread = makeThread(crypto.randomUUID(), command.title, {
        createdAt: now(),
        updatedAt: now(),
        intent: command.intent,
        objective: command.objective,
        projectLabel: command.projectLabel,
      });
      const record: FixtureRecord = { events: [], links: [], thread };
      appendEvent(record, { kind: 'created', toState: 'following' });
      for (const link of command.links) {
        addLink(record, link);
      }
      records.set(thread.threadId, record);
      return result(record.thread);
    }
    const record = records.get(command.threadId);
    if (!record) {
      return fail('not-found', null, 'This task could not be found.');
    }
    const revision = record.thread.followRevision;
    switch (command.op) {
      case 'set-follow-state': {
        if (command.expectedRevision !== revision) {
          return fail(
            'revision-conflict',
            revision,
            'This task changed in another tab. Reload it before trying again.',
          );
        }
        if (command.to === record.thread.followState) {
          return fail('invalid-transition', revision, 'This task already has that follow state.');
        }
        if (record.thread.followState === 'done' && command.to !== 'following') {
          return fail('invalid-transition', revision, 'Reopen this task before marking it as waiting.');
        }
        if (command.waitingOn !== null) {
          const kind = command.waitingOn.kind === 'pull-request-review' ? 'pull-request' : 'jira-issue';
          if (!activeLinks(record).some((link) => link.kind === kind && link.key === command.waitingOn?.linkKey)) {
            return fail('invalid-link', revision, 'The waiting source must be linked to this task.');
          }
        }
        const fromState = record.thread.followState;
        record.thread = {
          ...record.thread,
          doneAt: command.to === 'done' ? now() : null,
          doneReason: command.to === 'done' ? command.reason : null,
          followRevision: revision + 1,
          followState: command.to,
          waitingFor: command.to === 'waiting' ? command.waitingFor : null,
          waitingOn: command.to === 'waiting' ? command.waitingOn : null,
        };
        appendEvent(record, {
          acknowledgedRemainders: command.acknowledgedRemainders,
          fromState,
          kind: 'follow-state',
          reason: command.reason,
          toState: command.to,
        });
        return result(record.thread);
      }
      case 'link': {
        const existing = activeLinks(record).some((link) => link.kind === command.kind && link.key === command.key);
        if (!existing && activeLinks(record).length >= WORK_THREAD_BOUNDS.maxLinksPerThread) {
          return fail('invalid-link', revision, 'This task has reached its linked source limit.');
        }
        return result(record.thread, addLink(record, command));
      }
      case 'detach-link': {
        const link = record.links.find((candidate) => candidate.linkId === command.linkId);
        if (!link) {
          return fail('invalid-link', revision, 'This source is not linked to the task.');
        }
        if (link.detachedAt !== null) {
          return result(record.thread, false);
        }
        record.links = record.links.map((candidate) =>
          candidate.linkId === link.linkId ? { ...candidate, detachedAt: now() } : candidate,
        );
        appendEvent(record, { kind: 'link-detached', linkKey: link.key });
        return result(record.thread);
      }
      case 'detach-session': {
        const active = record.links.filter(
          (candidate) => candidate.kind === 'session' && candidate.key === command.key && candidate.detachedAt === null,
        );
        if (active.length === 0) {
          return result(record.thread, false);
        }
        record.links = record.links.map((candidate) =>
          active.includes(candidate) ? { ...candidate, detachedAt: now() } : candidate,
        );
        appendEvent(record, { kind: 'link-detached', linkKey: command.key });
        return result(record.thread);
      }
      case 'set-note': {
        const changed = record.thread.note !== command.note;
        if (changed) {
          record.thread = { ...record.thread, note: command.note };
          appendEvent(record, { kind: 'note', reason: command.note });
        }
        return result(record.thread, changed);
      }
      case 'rename': {
        const changed = record.thread.title !== command.title;
        if (changed) {
          record.thread = { ...record.thread, title: command.title };
          appendEvent(record, { kind: 'renamed', reason: command.title });
        }
        return result(record.thread, changed);
      }
      default: {
        const unsupported: never = command;
        throw new TypeError(`Unsupported task command: ${String(unsupported)}`);
      }
    }
  };
  const matches = (record: FixtureRecord, query: WorkThreadListQuery): boolean => {
    if (query.project !== null && record.thread.projectLabel !== query.project) {
      return false;
    }
    const searchable = [
      record.thread.title,
      record.thread.objective,
      ...activeLinks(record).map((link) => link.key),
      ...activeLinks(record).map((link) => sources.sessions.get(link.key)?.member.title),
    ]
      .join(' ')
      .toLocaleLowerCase('en');
    return query.search === null || searchable.includes(query.search.trim().toLocaleLowerCase('en'));
  };
  function executeCommand(input: WorkThreadTaskCommand): Promise<WorkThreadCommandResult>;
  function executeCommand(input: WorkThreadCommand): Promise<WorkThreadCommandResult | WorkIntakeCommandResult>;
  function executeCommand(input: WorkThreadCommand): Promise<WorkThreadCommandResult | WorkIntakeCommandResult> {
    const command = parseWorkThreadCommand(input);
    if (!command) {
      return Promise.reject(new TypeError('The task command is invalid.'));
    }
    const previous = commands.get(command.commandId);
    if (previous) {
      return Promise.resolve(structuredClone(previous.ok ? { ...previous, applied: false } : previous));
    }
    const outcome = apply(command);
    commands.set(command.commandId, structuredClone(outcome));
    if (commands.size > MAX_SYNTHETIC_RECEIPTS) {
      const oldest = commands.keys().next().value;
      if (oldest !== undefined) {
        commands.delete(oldest);
      }
    }
    return Promise.resolve(structuredClone(outcome));
  }
  return {
    executeCommand,
    readDetail: (threadId) => {
      const record = records.get(threadId);
      const kept = record ? records.get(keptOf.get(record.thread.threadId) ?? '') : undefined;
      const data: WorkThreadDetailDataset | null = record
        ? assembleWorkThreadDetail(
            {
              combinedInto: kept ? reference(kept) : null,
              facts,
              runStates,
              scope: scopeOf(record),
              // The synthetic store holds only events it wrote itself: none is unreadable.
              skippedEvents: 0,
            },
            now(),
          )
        : null;
      return Promise.resolve(structuredClone(data));
    },
    readList: (query) => {
      const generatedAt = now();
      const matching = [...records.values()].filter(
        (record) => !keptOf.has(record.thread.threadId) && matches(record, query),
      );
      const counts = {
        done: matching.filter((record) => record.thread.followState === 'done').length,
        open: matching.filter((record) => record.thread.followState !== 'done').length,
      };
      const reads = assembleWorkThreadRows(
        matching
          .filter((record) =>
            query.tab === 'done' ? record.thread.followState === 'done' : record.thread.followState !== 'done',
          )
          .map(scopeOf),
        facts,
        generatedAt,
      ).sort(
        (left, right) =>
          right.row.lastActivityAt.localeCompare(left.row.lastActivityAt) ||
          left.row.thread.threadId.localeCompare(right.row.thread.threadId),
      );
      const fingerprint = JSON.stringify([query.project, query.search, query.tab]);
      let offset = 0;
      if (query.cursor !== null) {
        const [position, scope] = query.cursor.split(':');
        offset = Number(position);
        if (!Number.isSafeInteger(offset) || offset < 0 || scope !== encodeURIComponent(fingerprint)) {
          return Promise.reject(new TypeError('The task list cursor is invalid for these filters.'));
        }
      }
      const limit = Math.max(1, Math.min(query.limit, WORK_THREAD_VIEW_BOUNDS.maxPageSize));
      const next = offset + limit;
      const page = reads.slice(offset, next);
      return Promise.resolve(
        structuredClone({
          combineSuggestions: combineSuggestions(),
          counts,
          generatedAt,
          jiraIntake: jiraIntake(),
          machineId,
          nextCursor: next < reads.length ? `${next}:${encodeURIComponent(fingerprint)}` : null,
          projects: [
            ...new Set(
              [...records.values()].flatMap((record) =>
                record.thread.projectLabel === null ? [] : [record.thread.projectLabel],
              ),
            ),
          ]
            .sort()
            .slice(0, WORK_THREAD_VIEW_BOUNDS.maxProjects),
          rows: page.map((read) => read.row),
          skippedEvents: 0,
          sources: assembleWorkThreadSources(
            runStates,
            page.length === 0
              ? { kind: 'empty-page', evidence: sessionEvidence(sources.sessions, sources.branchCheckouts, []) }
              : { kind: 'rows', reads: page },
            machineId,
          ),
        }),
      );
    },
  };
};

const processStores = new Map<'demo' | 'e2e', WorkThreadServerPorts>();
/** Shared within this server process so browser tabs observe the same revisions; never persisted. */
export const getSyntheticWorkThreadPorts = (mode: 'demo' | 'e2e'): WorkThreadServerPorts => {
  let store = processStores.get(mode);
  if (!store) {
    store = createSyntheticWorkThreadStore();
    processStores.set(mode, store);
  }
  return store;
};
