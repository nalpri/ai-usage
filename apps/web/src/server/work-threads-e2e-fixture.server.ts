// biome-ignore-all lint/style/noExcessiveLinesPerFile: legacy, plan 127
import {
  type CanonicalInstant,
  canonicalInstantFromDate,
  parseCanonicalInstant,
} from '@ai-usage/report-core/canonical-instant';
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
  type WorkThreadEpisode,
  type WorkThreadFactEvent,
  type WorkThreadListDataset,
  type WorkThreadListQuery,
  type WorkThreadMarkers,
  type WorkThreadRow,
  type WorkThreadSourceStatus,
  workThreadFactEventLabel,
} from '@ai-usage/report-core/work-thread-view';
import type { WorkThreadServerPorts } from './work-threads.server';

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
const syntheticSources: readonly WorkThreadSourceStatus[] = (['checkouts', 'github', 'jira', 'sessions'] as const).map(
  (source) =>
    source === 'jira'
      ? {
          lastRunAt: at(23),
          message: 'Synthetic demo: Jira collection is disabled; the last recorded issues remain available.',
          source,
          state: 'disabled',
        }
      : { lastRunAt: WORK_THREADS_SYNTHETIC_NOW, message: WORK_THREADS_SYNTHETIC_LABEL, source, state: 'ok' },
);

interface FixtureRecord {
  events: WorkThreadEvent[];
  links: WorkThreadLink[];
  readonly markers: WorkThreadMarkers;
  thread: WorkThread;
}

const emptyMarkers = (): WorkThreadMarkers => ({ jiraIssues: [], local: [], pullRequests: [] });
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

const makeEpisode = (
  id: string,
  title: string,
  day: number,
  overrides: Partial<WorkThreadEpisode> = {},
): WorkThreadEpisode => ({
  nativeRequests: [],
  activeMs: 24 * 60_000,
  children: [],
  spanMs: 24 * 60_000,
  endedAt: at(day, '09:44'),
  firstPrompt: 'Synthetic demo: investigate the behavior and explain the next decision.',
  harness: 'claude',
  lastInstruction: 'Keep the change focused and describe what remains.',
  launchedBy: null,
  linkKey: sessionLinkKey({ harness: 'claude', machineId, sessionId: id }),
  machineId,
  origin: 'human',
  projectLabel: 'Example shop',
  question: null,
  result: 'Synthetic observation: the session ended; the task remains yours to follow.',
  resume: { kind: 'none', reason: 'Synthetic demo: this session does not exist in a local harness.' },
  running: false,
  sourceSessionId: id,
  startedAt: at(day, '09:20'),
  title,
  ...overrides,
});

const prMarker = (
  number: number,
  overrides: Partial<PullRequestObservation> = {},
): WorkThreadMarkers['pullRequests'][number] => {
  const observation: PullRequestObservation = {
    accountLabel: 'Synthetic demo',
    baseRef: 'main',
    checksRollup: 'success',
    closedAt: null,
    createdAt: at(19, '08:00'),
    draft: false,
    headRef: `fix/SHOP-${number}/follow-up`,
    host,
    machineId,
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
  };
  return {
    key: pullRequestLinkKey(observation),
    latest: observation,
    latestSuccessful: observation,
    mergeable: 'mergeable',
    mergeStateStatus: 'CLEAN',
    role: 'author',
  };
};

const jiraMarker = (key: string, done = false): WorkThreadMarkers['jiraIssues'][number] => {
  const observation: JiraIssueObservation = {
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
    status: done ? 'Done' : 'In Progress',
    statusCategory: done ? 'done' : 'in-progress',
    summary: `Synthetic ticket ${key}`,
    updatedAt: at(23),
  };
  return { key: jiraIssueLinkKey({ key, site: 'synthetic' }), latest: observation, latestSuccessful: observation };
};

/** Assigned issues no seeded task follows, plus one (SHOP-2085) that a task already follows. */
const syntheticIntakeIssues = (): readonly WorkThreadMarkers['jiraIssues'][number][] => {
  const todo = jiraMarker('SHOP-3001');
  const todoIssue = todo.latestSuccessful && {
    ...todo.latestSuccessful,
    status: 'To Do',
    statusCategory: 'todo' as const,
    summary: 'Synthetic: show delivery dates on the cart summary',
  };
  const review = jiraMarker('SHOP-3002');
  const reviewIssue = review.latestSuccessful && {
    ...review.latestSuccessful,
    status: 'To Review',
    summary: 'Synthetic: localise the coupon error messages',
  };
  return [
    { ...todo, latest: todoIssue, latestSuccessful: todoIssue },
    { ...review, latest: reviewIssue, latestSuccessful: reviewIssue },
    jiraMarker('SHOP-2085'),
  ];
};

const PRIMARY_CHECKOUT = '/synthetic/example-shop';
/** Checkouts differ per task where a lens lists them: a linked worktree of the shop, and another repository. */
const localMarker = (
  branch: string,
  modifiedCount = 0,
  checkoutPath = PRIMARY_CHECKOUT,
): WorkThreadMarkers['local'][number] => {
  const observation: CheckoutStatusObservation = {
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
  };
  return {
    checkoutPath: observation.checkoutPath,
    key: branchLinkKey({ host, ref: branch, repository }),
    lastSessionActivityAt: at(23, '09:44'),
    latest: observation,
    latestSuccessful: observation,
    via: 'branch-link',
  };
};

const seedRecords = (): { readonly records: FixtureRecord[]; readonly episodes: WorkThreadEpisode[] } => {
  const child = makeEpisode('payment-tests', 'Check the retry invariant', 22, {
    harness: 'codex',
    launchedBy: { harness: 'claude', title: 'Add the duplicate payment guard' },
    linkKey: sessionLinkKey({ harness: 'codex', machineId, sessionId: 'payment-tests' }),
    origin: 'delegated',
  });
  const paymentEpisodes = [
    makeEpisode('payment-approaches', 'Compare retry approaches', 19, {
      activeMs: 14 * 60_000,
      endedAt: at(22, '13:33'),
      spanMs: (76 * 60 + 13) * 60_000,
    }),
    makeEpisode('payment-logs', 'Confirm the cause in the logs', 20),
    makeEpisode('payment-guard', 'Add the duplicate payment guard', 22, { children: [child] }),
    makeEpisode('payment-review', 'Respond to the review', 24, {
      harness: 'codex',
      linkKey: sessionLinkKey({ harness: 'codex', machineId, sessionId: 'payment-review' }),
      result: 'A proposal is ready. No additional change has been published.',
    }),
  ];
  const episodes: WorkThreadEpisode[] = [...paymentEpisodes, child];
  const record = (
    thread: WorkThread,
    markers = emptyMarkers(),
    linkedEpisodes: readonly WorkThreadEpisode[] = [],
  ): FixtureRecord => {
    const inputs: WorkThreadLinkInput[] = [
      ...markers.local.map(({ key }) => ({ key, kind: 'branch' as const })),
      ...markers.pullRequests.map(({ key }) => ({ key, kind: 'pull-request' as const })),
      ...markers.jiraIssues.map(({ key }) => ({ key, kind: 'jira-issue' as const })),
      ...linkedEpisodes.map(({ linkKey }) => ({ key: linkKey, kind: 'session' as const })),
    ];
    for (const episode of linkedEpisodes) {
      if (!episodes.some((item) => item.linkKey === episode.linkKey)) {
        episodes.push(episode);
      }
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
        linkId: crypto.randomUUID(),
        provenance,
        threadId: thread.threadId,
      };
    });
    const events: WorkThreadEvent[] = [
      {
        acknowledgedRemainders: [],
        at: thread.createdAt,
        eventId: crypto.randomUUID(),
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
          eventId: crypto.randomUUID(),
          fromState: null,
          kind: 'link-added' as const,
          linkKey: link.key,
          reason: 'Synthetic demo: declared source association.',
          threadId: thread.threadId,
          toState: null,
        })),
    ];
    return {
      events,
      links,
      markers,
      thread,
    };
  };
  const records = [
    record(
      makeThread(WORK_THREADS_FIXTURE_IDS.payments, 'Prevent duplicate payments', {
        objective: 'A payment retry must never charge the same order twice.',
      }),
      {
        jiraIssues: [jiraMarker('SHOP-2085')],
        local: [localMarker('fix/SHOP-2085/payment-retry')],
        pullRequests: [prMarker(1487, { reviewDecision: 'CHANGES_REQUESTED', unresolvedReviewThreads: 2 })],
      },
      [...paymentEpisodes, child],
    ),
    record(
      makeThread(WORK_THREADS_FIXTURE_IDS.tests, 'Bring the E2E tests up to date'),
      {
        jiraIssues: [],
        local: [localMarker('fix/SHOP-1740/e2e')],
        pullRequests: [
          { ...prMarker(1478, { checksRollup: 'failure' }), mergeable: 'conflicting', mergeStateStatus: 'DIRTY' },
        ],
      },
      [makeEpisode('refresh-tests', 'Inspect the failing browser tests', 19)],
    ),
    record(
      makeThread(WORK_THREADS_FIXTURE_IDS.badges, 'Clarify promotional badges', {
        followState: 'waiting',
        intent: 'analysis',
        waitingFor: 'A product answer on SHOP-1998',
        waitingOn: {
          kind: 'jira-update',
          linkKey: jiraIssueLinkKey({ key: 'SHOP-1998', site: 'synthetic' }),
          since: at(20),
        },
      }),
      { jiraIssues: [jiraMarker('SHOP-1998')], local: [], pullRequests: [] },
      [makeEpisode('badge-analysis', 'Clarify the promotion rules', 20)],
    ),
    record(
      makeThread(WORK_THREADS_FIXTURE_IDS.analysis, 'Understand a declined payment', {
        intent: 'analysis',
        objective: 'Explain why the payment was declined. No code change is needed.',
      }),
      emptyMarkers(),
      [
        makeEpisode('payment-analysis', 'Explain the payment refusal', 24, {
          result: 'The bank declined this card. The analysis is complete; no code change is needed.',
        }),
      ],
    ),
    record(
      makeThread(WORK_THREADS_FIXTURE_IDS.uploads, 'Fix file uploads'),
      {
        jiraIssues: [jiraMarker('SHOP-2086', true)],
        local: [localMarker('fix/SHOP-2086/uploads', 0, `${PRIMARY_CHECKOUT}/.claude/worktrees/uploads`)],
        pullRequests: [
          prMarker(1479, {
            draft: false,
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
      },
      [
        makeEpisode('upload-fix', 'Repair upload validation', 20),
        makeEpisode('upload-check', 'Check the file upload fix', 21),
      ],
    ),
    record(
      makeThread(WORK_THREADS_FIXTURE_IDS.review, 'Check cart rounding', {
        intent: 'review',
        objective: 'Review the rounding change before the author merges it.',
      }),
      { jiraIssues: [], local: [], pullRequests: [{ ...prMarker(1492), role: 'review-requested' }] },
    ),
    record(
      makeThread(WORK_THREADS_FIXTURE_IDS.sessions, 'Connect sessions to a task', {
        projectLabel: 'ai-usage',
        objective: 'Keep related sessions together without inferring links from timing.',
      }),
      { jiraIssues: [], local: [localMarker('feat/work-threads', 3, '/synthetic/ai-usage')], pullRequests: [] },
      [
        makeEpisode('thread-implementation', 'Implement explicit session links', 24, {
          endedAt: null,
          activeMs: null,
          spanMs: null,
          projectLabel: 'ai-usage',
          running: true,
        }),
      ],
    ),
    record(
      makeThread(WORK_THREADS_FIXTURE_IDS.done, 'Review the receipt wording', {
        doneAt: at(23),
        followState: 'done',
        intent: 'review',
        doneReason: 'The wording review is complete.',
      }),
      emptyMarkers(),
      [makeEpisode('receipt-review', 'Review receipt copy', 21)],
    ),
    record(
      makeThread(WORK_THREADS_FIXTURE_IDS.longTitle, WORK_THREADS_SYNTHETIC_LONG_TITLE, {
        createdAt: WORK_THREADS_SYNTHETIC_NOW,
        origin: 'pull-request',
        originKey: pullRequestLinkKey({ host, repository, number: 1501 }),
      }),
      {
        jiraIssues: [],
        local: [],
        pullRequests: [
          prMarker(1501, {
            createdAt: at(21, '10:15'),
            reviewDecision: 'APPROVED',
            title: WORK_THREADS_SYNTHETIC_LONG_TITLE,
          }),
        ],
      },
      [
        makeEpisode('ownership-design', 'Compare delegated review ownership', 21, {
          children: Array.from({ length: 17 }, (_, index) =>
            makeEpisode(`ownership-child-${index + 1}`, `Review ownership scenario ${index + 1}`, 21, {
              origin: 'delegated',
              launchedBy: { harness: 'claude', title: 'Compare delegated review ownership' },
            }),
          ),
        }),
        makeEpisode('ownership-check', 'Check the review handoff', 22, {
          children: [
            makeEpisode('ownership-handoff-child', 'Review handoff evidence', 22, {
              startedAt: at(22, '22:30'),
              endedAt: at(22, '22:48'),
              activeMs: 18 * 60_000,
              spanMs: 18 * 60_000,
              origin: 'delegated',
              launchedBy: { harness: 'claude', title: 'Check the review handoff' },
            }),
          ],
          startedAt: at(22, '22:06'),
          endedAt: at(23, '02:19'),
          spanMs: (4 * 60 + 13) * 60_000,
        }),
      ],
    ),
    record(
      makeThread(WORK_THREADS_FIXTURE_IDS.mergedPr, 'Verify the receipt export', {
        createdAt: WORK_THREADS_SYNTHETIC_NOW,
        origin: 'pull-request',
        originKey: pullRequestLinkKey({ host, repository, number: 1502 }),
      }),
      {
        jiraIssues: [],
        local: [],
        pullRequests: [
          prMarker(1502, {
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
      emptyMarkers(),
      [
        makeEpisode('inventory-explanation', 'Explain the inventory warning', 23, {
          activeMs: null,
          endedAt: at(23, '09:58'),
          spanMs: 38 * 60_000,
          result: 'Synthetic analysis complete. This harness recorded no turn durations.',
        }),
      ],
    ),
    record(
      makeThread(WORK_THREADS_FIXTURE_IDS.draft, 'Draft the notification preferences', {
        createdAt: WORK_THREADS_SYNTHETIC_NOW,
        origin: 'pull-request',
        originKey: pullRequestLinkKey({ host, repository, number: 1504 }),
      }),
      {
        jiraIssues: [],
        local: [],
        pullRequests: [
          prMarker(1504, {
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
        originKey: jiraIssueLinkKey({ key: 'SHOP-3100', site: 'synthetic' }),
      }),
      { jiraIssues: [jiraMarker('SHOP-3100')], local: [], pullRequests: [] },
    ),
    record(
      makeThread(WORK_THREADS_FIXTURE_IDS.webhookPullRequest, '(SHOP-3100) Retry webhook deliveries with backoff', {
        createdAt: at(18),
        intent: 'change',
        origin: 'pull-request',
        originKey: pullRequestLinkKey({ host, repository, number: 1510 }),
      }),
      {
        jiraIssues: [jiraMarker('SHOP-3100')],
        local: [],
        pullRequests: [prMarker(1510, { title: '(SHOP-3100) Retry webhook deliveries with backoff' })],
      },
    ),
  ];
  // These identities belong to the existing synthetic served-session client used by /work/sessions.
  // Keeping them here lets the real picker query link that existing session into the same task.
  episodes.push(
    makeEpisode('campaign-root', 'Build report UI', 19, {
      harness: 'codex',
      linkKey: sessionLinkKey({ harness: 'codex', machineId, sessionId: 'campaign-root' }),
      projectLabel: 'ai-usage',
      startedAt: parseCanonicalInstant('2026-06-11T08:00:00.000Z'),
      endedAt: parseCanonicalInstant('2026-06-11T09:42:00.000Z'),
      activeMs: 102 * 60_000,
      spanMs: 102 * 60_000,
    }),
    makeEpisode('campaign-child', 'Review analytics model', 19, {
      harness: 'codex',
      linkKey: sessionLinkKey({ harness: 'codex', machineId, sessionId: 'campaign-child' }),
      origin: 'delegated',
      projectLabel: 'ai-usage',
      startedAt: parseCanonicalInstant('2026-06-10T18:15:00.000Z'),
      endedAt: parseCanonicalInstant('2026-06-10T18:44:00.000Z'),
      activeMs: 29 * 60_000,
      spanMs: 29 * 60_000,
    }),
    makeEpisode('opencode-classifier', 'Tune collector fixtures', 19, {
      harness: 'codex',
      linkKey: sessionLinkKey({ harness: 'codex', machineId, sessionId: 'opencode-classifier' }),
      origin: 'automated-review',
      projectLabel: 'ai-usage',
      startedAt: parseCanonicalInstant('2026-05-25T13:05:00.000Z'),
      endedAt: parseCanonicalInstant('2026-05-25T14:18:00.000Z'),
      activeMs: 73 * 60_000,
      spanMs: 73 * 60_000,
    }),
    makeEpisode('cursor-fixture', 'Explore report sketch', 19, {
      harness: 'cursor',
      machineId: 'fixture-machine-secondary',
      linkKey: sessionLinkKey({
        harness: 'cursor',
        machineId: 'fixture-machine-secondary',
        sessionId: 'cursor-fixture',
      }),
      origin: null,
      projectLabel: 'ai-usage',
      startedAt: parseCanonicalInstant('2026-04-12T09:20:00.000Z'),
      endedAt: parseCanonicalInstant('2026-04-12T10:05:00.000Z'),
      activeMs: 45 * 60_000,
      spanMs: 45 * 60_000,
    }),
    makeEpisode('claude-history-fallback', 'Recover Claude history', 19, {
      projectLabel: 'ai-usage',
      origin: null,
      startedAt: parseCanonicalInstant('2026-06-09T18:15:00.000Z'),
      endedAt: parseCanonicalInstant('2026-06-09T18:44:00.000Z'),
      activeMs: 29 * 60_000,
      spanMs: 29 * 60_000,
    }),
  );
  return { episodes, records };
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

const HISTORY_FACT_KINDS = {
  'ready-for-review': 'pull-request-ready',
  'converted-to-draft': 'pull-request-draft',
  approved: 'pull-request-approved',
  'changes-requested': 'pull-request-changes-requested',
  closed: 'pull-request-closed',
  reopened: 'pull-request-reopened',
} as const;

const pullRequestFactEvents = (markers: WorkThreadMarkers['pullRequests']): WorkThreadFactEvent[] =>
  markers
    .flatMap((marker) => {
      const fact = marker.latest?.outcome === 'observed' ? marker.latest : marker.latestSuccessful;
      if (fact?.outcome !== 'observed') {
        return [];
      }
      const evidence = { actor: null, key: marker.key, label: `PR #${fact.number}`, title: fact.title };
      const facts: WorkThreadFactEvent[] = [];
      if (fact.createdAt) {
        facts.push({ ...evidence, at: fact.createdAt, kind: 'pull-request-opened' });
      }
      for (const item of fact.history?.items ?? []) {
        facts.push({ ...evidence, actor: item.actor, at: item.at, kind: HISTORY_FACT_KINDS[item.kind] });
      }
      if (fact.state === 'MERGED' && fact.mergedAt) {
        facts.push({ ...evidence, at: fact.mergedAt, kind: 'pull-request-merged' });
      } else if (fact.state === 'CLOSED' && fact.closedAt && !fact.history) {
        facts.push({ ...evidence, at: fact.closedAt, kind: 'pull-request-closed' });
      }
      return facts;
    })
    .sort((left, right) => left.at.localeCompare(right.at) || left.key.localeCompare(right.key))
    .slice(-WORK_THREAD_VIEW_BOUNDS.maxFactEvents);

const visibleThreadEvent = (record: FixtureRecord, event: WorkThreadEvent): boolean => {
  if (event.kind === 'created') {
    return record.thread.origin !== 'pull-request' && record.thread.origin !== 'jira-issue';
  }
  if (event.kind !== 'link-added' || event.linkKey === null) {
    return true;
  }
  const candidates = record.links.filter((link) => link.key === event.linkKey);
  const exact = candidates.filter((link) => link.createdAt === event.at);
  const linksAtEvent =
    exact.length > 0
      ? exact
      : candidates.filter(
          (link) => link.createdAt <= event.at && (link.detachedAt === null || link.detachedAt >= event.at),
        );
  // Missing provenance does not prove an automatic association; keep that event visible.
  return linksAtEvent.length === 0 || linksAtEvent.some((link) => link.provenance === 'user');
};

const eventMarkLabel = (event: WorkThreadEvent): string => {
  switch (event.kind) {
    case 'created':
      return 'Task created';
    case 'follow-state':
      return { done: 'Follow-up ended', following: 'Follow-up reopened', waiting: 'Marked as waiting' }[
        event.toState ?? 'following'
      ];
    case 'link-added':
      return 'Source linked';
    case 'link-detached':
      return 'Source detached';
    case 'note':
      return 'Resume note updated';
    case 'renamed':
      return 'Task renamed';
    case 'wait-satisfied':
      return 'Waiting source updated';
    case 'combined':
      return 'Tasks combined';
    case 'separated':
      return 'Tasks separated';
    default: {
      const unsupported: never = event.kind;
      throw new TypeError(`Unsupported task event: ${unsupported}`);
    }
  }
};

/** Declared descendants stay under their linked parent unless explicitly detached. */
export const projectSyntheticWorkThreadEpisodes = (
  available: readonly WorkThreadEpisode[],
  links: readonly WorkThreadLink[],
): {
  readonly episodes: WorkThreadEpisode[];
  readonly sessionCount: number;
  readonly delegatedSessionCount: number;
  readonly hasUnresolvedSessionLinks: boolean;
} => {
  const known = new Map<string, WorkThreadEpisode>();
  const index = (episode: WorkThreadEpisode): void => {
    if (known.has(episode.linkKey)) {
      return;
    }
    known.set(episode.linkKey, episode);
    for (const child of episode.children) {
      index(child);
    }
  };
  for (const episode of available) {
    index(episode);
  }
  const active = new Set(
    links.filter((link) => link.kind === 'session' && link.detachedAt === null).map((link) => link.key),
  );
  const detached = new Set(
    links
      .filter((link) => link.kind === 'session' && link.detachedAt !== null && !active.has(link.key))
      .map((link) => link.key),
  );
  const candidates = [...active].flatMap((key) => {
    const episode = known.get(key);
    return episode ? [episode] : [];
  });
  const descendants = new Set<string>();
  const visitChildren = (episode: WorkThreadEpisode, path: ReadonlySet<string>): void => {
    const ancestors = new Set([...path, episode.linkKey]);
    for (const child of episode.children) {
      if (ancestors.has(child.linkKey) || detached.has(child.linkKey)) {
        continue;
      }
      descendants.add(child.linkKey);
      visitChildren(child, ancestors);
    }
  };
  for (const episode of candidates) {
    visitChildren(episode, new Set());
  }
  const rendered = new Set<string>();
  const nest = (episode: WorkThreadEpisode): WorkThreadEpisode[] => {
    if (rendered.has(episode.linkKey) || detached.has(episode.linkKey)) {
      return [];
    }
    rendered.add(episode.linkKey);
    return [{ ...episode, children: episode.children.flatMap(nest) }];
  };
  const projected = candidates.filter((episode) => !descendants.has(episode.linkKey)).flatMap(nest);
  return {
    episodes: projected,
    sessionCount: projected.length,
    delegatedSessionCount: rendered.size - projected.length,
    hasUnresolvedSessionLinks: [...active].some((key) => !rendered.has(key)),
  };
};

/** No disk, harness or source API is consulted. Each instance owns its commands and fictional facts. */
export const createSyntheticWorkThreadStore = (
  options: {
    readonly now?: () => Date;
    readonly seed?: boolean;
    readonly sources?: readonly WorkThreadSourceStatus[];
  } = {},
): WorkThreadServerPorts => {
  const initial = options.seed === false ? { episodes: [], records: [] } : seedRecords();
  const records = new Map(initial.records.map((record) => [record.thread.threadId, record]));
  const episodes = new Map(initial.episodes.map((episode) => [episode.linkKey, episode]));
  const jiraFacts = new Map(
    initial.records.flatMap((record) => record.markers.jiraIssues.map((marker) => [marker.key, marker] as const)),
  );
  const localFacts = new Map(
    initial.records.flatMap((record) => record.markers.local.map((marker) => [marker.key, marker] as const)),
  );
  const pullRequestFacts = new Map(
    initial.records.flatMap((record) => record.markers.pullRequests.map((marker) => [marker.key, marker] as const)),
  );
  const commands = new Map<string, WorkThreadCommandResult | WorkIntakeCommandResult>();
  const intakeIssues = options.seed === false ? [] : syntheticIntakeIssues();
  for (const marker of intakeIssues) {
    if (!jiraFacts.has(marker.key)) {
      jiraFacts.set(marker.key, marker);
    }
  }
  const dismissedIntake = new Set<string>();
  const jiraIntake = (): WorkThreadListDataset['jiraIntake'] => {
    const followed = new Set(
      [...records.values()]
        .filter((record) => record.thread.followState !== 'done')
        .flatMap((record) => activeLinks(record).map((link) => link.key)),
    );
    return {
      items: intakeIssues
        .filter((marker) => !(followed.has(marker.key) || dismissedIntake.has(marker.key)))
        .map((marker) => ({ firstSeenAt: at(21), issue: marker.latestSuccessful, key: marker.key })),
      truncated: false,
    };
  };
  const now = (): CanonicalInstant => canonicalInstantFromDate(options.now?.() ?? new Date(WORK_THREADS_SYNTHETIC_NOW));
  const sources = options.sources ?? syntheticSources;

  // Combined tasks (ADR 0080): member id -> kept id. Members keep their records; the kept row reads theirs.
  const keptOf = new Map<string, string>();
  const membersOf = (keptId: string): FixtureRecord[] =>
    [...keptOf].flatMap(([memberId, kept]) => {
      const member = kept === keptId ? records.get(memberId) : undefined;
      return member ? [member] : [];
    });
  const reference = (record: FixtureRecord) => ({ threadId: record.thread.threadId, title: record.thread.title });
  const groupLinks = (record: FixtureRecord): WorkThreadLink[] => [
    ...record.links,
    ...membersOf(record.thread.threadId).flatMap((member) =>
      member.links.map((link) => ({ ...link, threadId: record.thread.threadId })),
    ),
  ];
  const activeLinks = (record: FixtureRecord): WorkThreadLink[] => {
    const seen = new Set<string>();
    return groupLinks(record).filter((link) => {
      const identity = `${link.kind} ${link.key}`;
      if (link.detachedAt !== null || seen.has(identity)) {
        return false;
      }
      seen.add(identity);
      return true;
    });
  };
  const linkedEpisodes = (record: FixtureRecord) =>
    projectSyntheticWorkThreadEpisodes([...episodes.values()], groupLinks(record));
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
                issue: jiraFacts.get(ticketKey)?.latestSuccessful ?? null,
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
  const sourcesFor = (scope: readonly FixtureRecord[]): readonly WorkThreadSourceStatus[] =>
    scope.some((record) => linkedEpisodes(record).hasUnresolvedSessionLinks)
      ? sources.map((source) =>
          source.source === 'sessions' && source.state === 'ok'
            ? { ...source, state: 'truncated', message: 'Synthetic demo: some linked sessions could not be read.' }
            : source,
        )
      : sources;
  const toRow = (record: FixtureRecord): WorkThreadRow => {
    const links = activeLinks(record);
    const projected = linkedEpisodes(record);
    const sessionEpisodes = links.flatMap((link) => {
      const episode = link.kind === 'session' ? episodes.get(link.key) : undefined;
      return episode ? [episode] : [];
    });
    const markers: WorkThreadMarkers = {
      jiraIssues: links
        .filter((link) => link.kind === 'jira-issue')
        .map(
          ({ key }) =>
            jiraFacts.get(key) ?? {
              key,
              latest: null,
              latestSuccessful: null,
            },
        ),
      local: links
        .filter((link) => link.kind === 'branch')
        .map(
          ({ key }) =>
            localFacts.get(key) ?? {
              // A branch linked during the run: no checkout is known to hold it.
              checkoutPath: null,
              key,
              lastSessionActivityAt: null,
              latest: null,
              latestSuccessful: null,
              via: 'branch-link',
            },
        ),
      pullRequests: links
        .filter((link) => link.kind === 'pull-request')
        .map(
          ({ key }) =>
            pullRequestFacts.get(key) ?? {
              key,
              latest: null,
              latestSuccessful: null,
              mergeable: null,
              mergeStateStatus: null,
              role: null,
            },
        ),
    };
    const factEvents = pullRequestFactEvents(markers.pullRequests);
    const marks = [
      ...projected.episodes.map((episode) => ({
        at: episode.startedAt,
        fact: null,
        harness: episode.harness,
        kind: 'session' as const,
        label: episode.title,
        source: null,
      })),
      ...record.events
        .filter((event) => visibleThreadEvent(record, event))
        .map((event) => ({
          at: event.at,
          fact: null,
          harness: null,
          kind: 'event' as const,
          label: eventMarkLabel(event),
          source: null,
        })),
      ...factEvents.map((fact) => ({
        at: fact.at,
        fact: fact.kind,
        harness: null,
        kind: 'event' as const,
        label: workThreadFactEventLabel(fact),
        source: { key: fact.key, label: fact.label },
      })),
    ]
      .sort((left, right) => left.at.localeCompare(right.at))
      .slice(-WORK_THREAD_VIEW_BOUNDS.maxMarksPerRow);
    const doneAt = record.thread.doneAt;
    const newer =
      doneAt === null
        ? []
        : [
            ...marks.map((mark) => mark.at),
            ...[...markers.jiraIssues, ...markers.local, ...markers.pullRequests].flatMap((marker) =>
              marker.latest === null ? [] : [marker.latest.observedAt],
            ),
          ]
            .filter((instant) => instant > doneAt)
            .sort();
    const latestAt = newer.at(-1);
    return {
      nativeRequests: [],
      nativeRequestCoverage: 'complete',
      afterDone: latestAt ? { count: newer.length, latestAt } : null,
      combinedThreads: membersOf(record.thread.threadId).map(reference),
      firstActivityAt:
        [
          record.thread.createdAt,
          ...sessionEpisodes.map((episode) => episode.startedAt),
          ...factEvents.filter((fact) => fact.kind === 'pull-request-opened').map((fact) => fact.at),
        ].sort()[0] ?? record.thread.createdAt,
      lastActivityAt: marks.at(-1)?.at ?? record.thread.updatedAt,
      links,
      markers,
      marks,
      runningSessions: sessionEpisodes.filter((episode) => episode.running === true).length,
      delegatedSessionCount: projected.delegatedSessionCount,
      sessionCount: projected.sessionCount,
      thread: record.thread,
    };
  };
  const appendEvent = (
    record: FixtureRecord,
    event: Partial<WorkThreadEvent> & Pick<WorkThreadEvent, 'kind'>,
  ): void => {
    record.events.push({
      acknowledgedRemainders: [],
      at: now(),
      eventId: crypto.randomUUID(),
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
      linkId: crypto.randomUUID(),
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
      const record: FixtureRecord = { events: [], links: [], markers: emptyMarkers(), thread };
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
      ...activeLinks(record).map((link) => episodes.get(link.key)?.title),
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
        ? {
            combinedInto: kept ? reference(kept) : null,
            // Keep association history in the store; the wire projection has the frozen link bound.
            detachedLinks: groupLinks(record)
              .filter((link) => link.detachedAt !== null)
              .slice(-WORK_THREAD_BOUNDS.maxLinksPerThread),
            episodes: linkedEpisodes(record).episodes.slice(0, WORK_THREAD_VIEW_BOUNDS.maxEpisodes),
            events: [...record.events, ...membersOf(record.thread.threadId).flatMap((member) => member.events)]
              .sort((left, right) => left.at.localeCompare(right.at))
              .slice(-WORK_THREAD_BOUNDS.maxEventsPerThread),
            factEvents: pullRequestFactEvents(toRow(record).markers.pullRequests),
            generatedAt: now(),
            row: toRow(record),
            // The synthetic store holds only events it wrote itself: none is unreadable.
            skippedEvents: 0,
            sources: sourcesFor([record]),
          }
        : null;
      return Promise.resolve(structuredClone(data));
    },
    readList: (query) => {
      const matching = [...records.values()].filter(
        (record) => !keptOf.has(record.thread.threadId) && matches(record, query),
      );
      const counts = {
        done: matching.filter((record) => record.thread.followState === 'done').length,
        open: matching.filter((record) => record.thread.followState !== 'done').length,
      };
      const rows = matching
        .filter((record) =>
          query.tab === 'done' ? record.thread.followState === 'done' : record.thread.followState !== 'done',
        )
        .sort(
          (left, right) =>
            toRow(right).lastActivityAt.localeCompare(toRow(left).lastActivityAt) ||
            left.thread.threadId.localeCompare(right.thread.threadId),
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
      const page = rows.slice(offset, next);
      return Promise.resolve(
        structuredClone({
          combineSuggestions: combineSuggestions(),
          counts,
          generatedAt: now(),
          jiraIntake: jiraIntake(),
          machineId,
          nextCursor: next < rows.length ? `${next}:${encodeURIComponent(fingerprint)}` : null,
          projects: [
            ...new Set(
              [...records.values()].flatMap((record) =>
                record.thread.projectLabel === null ? [] : [record.thread.projectLabel],
              ),
            ),
          ]
            .sort()
            .slice(0, WORK_THREAD_VIEW_BOUNDS.maxProjects),
          rows: page.map(toRow),
          skippedEvents: 0,
          sources: sourcesFor(page),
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
