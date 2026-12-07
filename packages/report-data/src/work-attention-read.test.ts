import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canonicalInstantFromDate } from '@ai-usage/report-core/canonical-instant';
import type { FocusedReportSupport } from '@ai-usage/report-core/focused-report-query';
import type { SerializedRow } from '@ai-usage/report-core/report-data';
import {
  type CheckoutStatusObservation,
  type ClaudeDesktopSessionObservation,
  type JiraIssueObservation,
  type PullRequestObservation,
  parseClaudeDesktopSessionObservation,
  WORK_ATTENTION_BOUNDS,
} from '@ai-usage/report-core/work-attention';
import { parseClaudeDesktopSessionFile } from '@ai-usage/report-core/work-attention-native';
import {
  MAX_CLAUDE_DESKTOP_SESSION_READ,
  type UsageStoreError,
  usageStoreErrorReasonFrom,
  type WorkFactRunState,
} from '@ai-usage/usage-store/reader';
import {
  importCheckoutStatusObservations,
  importClaudeDesktopSessions,
  importJiraIssueObservations,
  importPullRequestObservations,
  initializeUsageStore,
  publishServedReportRevision,
  recordWorkFactRun,
  setUsageStoreConnectionsForTesting,
  updateUsageMachineLabel,
} from '@ai-usage/usage-store/testing';
import { Effect } from 'effect';
import {
  assembleWorkAttention,
  NO_EXTERNAL_FACTS,
  NO_SERVED_REVISION,
  queryWorkAttention,
  type WorkAttentionExternalFacts,
} from './work-attention-read';

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const MACHINE = 'machine-work';
const NOW = new Date('2026-10-20T12:00:00.000Z');
const hoursAgo = (hours: number) => canonicalInstantFromDate(new Date(NOW.getTime() - hours * 3_600_000));

interface SessionSpec {
  readonly cliSessionId?: string;
  readonly id: string;
  readonly lastActivityHoursAgo: number;
  readonly needsAction?: string;
  readonly openSuggestions?: number;
  readonly pullRequestState?: 'MERGED' | 'OPEN';
  readonly resolvedSuggestions?: Record<string, 'dismissed' | 'started_notified'>;
  readonly spawnedFromId?: string;
  readonly status?: 'blocked' | 'completed' | 'review_ready';
  readonly title: string;
  readonly unsupported?: boolean;
  readonly worktree?: boolean;
  readonly writtenBranches?: readonly string[];
}

/** A review-ready declaration is a request only when it names an action (ADR 0082). */
const REVIEW_ACTION = 'Review the change.';

const session = (spec: SessionSpec): ClaudeDesktopSessionObservation => {
  const lastActivityAt = hoursAgo(spec.lastActivityHoursAgo);
  const parsed = parseClaudeDesktopSessionObservation({
    accountDirectory: 'account',
    archived: false,
    branch: spec.worktree ? 'fixture/worktree' : null,
    cliSessionId: spec.cliSessionId ?? `cli-${spec.id}`,
    completedTurns: 2,
    createdAt: hoursAgo(spec.lastActivityHoursAgo + 2),
    cwd: spec.worktree ? '/home/fixture/work/project/.claude/worktrees/wt-1' : '/home/fixture/work/project',
    declaredPullRequests:
      spec.pullRequestState === undefined
        ? []
        : [
            {
              baseRef: 'main',
              branch: 'fixture/pr',
              host: 'github.com',
              number: 117,
              own: true,
              repository: 'fixture/project',
              state: spec.pullRequestState,
              url: 'https://github.com/fixture/project/pull/117',
            },
          ],
    desktopSessionId: `local_${spec.id}`,
    effort: null,
    fileModifiedAt: lastActivityAt,
    filePath: `.config/Claude/claude-code-sessions/account/org/local_${spec.id}.json`,
    format: spec.unsupported ? 'unsupported' : 'claude-desktop-session-v1',
    lastActivityAt,
    lastTurnReport: spec.status === 'blocked' ? 'Report.' : null,
    machineId: MACHINE,
    model: null,
    observedAt: NOW.toISOString(),
    openSuggestions: Array.from({ length: spec.openSuggestions ?? 0 }, (_value, index) => ({
      createdAt: null,
      expiresAt: null,
      id: `task_${spec.id}_${index}`,
      title: `Proposal ${index}`,
      tldr: null,
    })),
    organizationDirectory: 'org',
    originCwd: '/home/fixture/work/project',
    priorCliSessionIds: [],
    resolvedSuggestions: spec.resolvedSuggestions ?? {},
    sideSessionNotes: [],
    sourceBranch: null,
    spawnedFrom:
      spec.spawnedFromId === undefined
        ? null
        : { sessionId: spec.spawnedFromId, sideSession: true, taskId: null, title: 'spawn' },
    title: spec.title,
    titleSource: 'auto',
    turnSummary:
      spec.unsupported || spec.status === undefined
        ? null
        : {
            detail: `Declared ${spec.status}.`,
            needsAction: spec.needsAction ?? null,
            status: spec.status,
            summarizesUuid: null,
          },
    unsupportedReason: spec.unsupported ? 'Unsupported field shape: prs.' : null,
    worktreePath: spec.worktree ? '/home/fixture/work/project/.claude/worktrees/wt-1' : null,
    wrapUpDescription: spec.status === 'blocked' ? 'Wrap-up.' : null,
    writtenBranches: spec.writtenBranches ?? (spec.pullRequestState === undefined ? [] : ['fixture/pr']),
  });
  if (parsed === null) {
    throw new Error(`fixture session ${spec.id} must satisfy the contract`);
  }
  return parsed;
};

const sessions: readonly ClaudeDesktopSessionObservation[] = [
  session({
    id: 'a',
    lastActivityHoursAgo: 5,
    needsAction: 'Open the pull request for the collector branch.',
    status: 'blocked',
    title: 'Fixture: A asks for a pull request',
    worktree: true,
  }),
  session({
    id: 'a1',
    lastActivityHoursAgo: 3,
    pullRequestState: 'OPEN',
    spawnedFromId: 'local_a',
    status: 'completed',
    title: 'Fixture: A child opened it',
  }),
  session({ id: 'a2', lastActivityHoursAgo: 4, spawnedFromId: 'local_a', status: 'review_ready', title: 'Enquête' }),
  // A grandchild: spawned from a child, folded under the same root.
  session({
    id: 'a3',
    lastActivityHoursAgo: 2.5,
    spawnedFromId: 'local_a1',
    status: 'completed',
    title: 'Fixture: A grandchild',
  }),
  session({
    cliSessionId: 'cli-served',
    id: 'b',
    lastActivityHoursAgo: 2,
    needsAction: 'Decide the layout.',
    status: 'blocked',
    title: 'Fixture: B asks a question',
  }),
  session({
    id: 'c',
    lastActivityHoursAgo: 6,
    openSuggestions: 1,
    resolvedSuggestions: { task_old: 'dismissed' },
    status: 'completed',
    title: 'Fixture: C has a proposal',
  }),
  session({ id: 'd', lastActivityHoursAgo: 7, title: 'Fixture: D unsupported', unsupported: true }),
  session({
    id: 'e',
    lastActivityHoursAgo: 8,
    needsAction: REVIEW_ACTION,
    spawnedFromId: 'local_missing-parent',
    status: 'review_ready',
    title: 'Fixture: E orphan',
  }),
  session({ id: 'f', lastActivityHoursAgo: 45 * 24, status: 'completed', title: 'Fixture: F outside the window' }),
  session({
    id: 'g',
    lastActivityHoursAgo: 1,
    needsAction: REVIEW_ACTION,
    status: 'review_ready',
    title: 'Fixture: G review ready',
  }),
];

const createStore = async (observations: readonly ClaudeDesktopSessionObservation[] = sessions): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'work-attention-read-'));
  temporaryRoots.push(root);
  const dbPath = path.join(root, 'usage-store.sqlite');
  await Effect.runPromise(initializeUsageStore({ dbPath }));
  await Effect.runPromise(
    importClaudeDesktopSessions({
      collectedAt: new Date('2026-10-20T11:59:00.000Z'),
      completeness: { filesParsed: 9, filesSeen: 10, rejected: 0, truncated: false, unsupported: 1 },
      dbPath,
      machineId: MACHINE,
      observations,
    }),
  );
  return dbPath;
};

const publishServedSession = async (dbPath: string, projectLabel = 'Served project'): Promise<void> => {
  const machine = { id: MACHINE, label: 'Work Machine' };
  await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine }));
  const row: SerializedRow = {
    activeDate: '2026-10-20T10:01:00.000Z',
    calls: 1,
    costActual: 0.1,
    costApprox: 0.1,
    costKnown: true,
    costQuota: 0,
    date: '2026-10-20T10:00:00.000Z',
    durationMs: 1000,
    endDate: '2026-10-20T10:01:00.000Z',
    freshTokens: 30,
    harness: 'Claude Code',
    lineDelta: 0,
    linesAdded: 0,
    linesDeleted: 0,
    model: 'claude-fixture',
    name: 'Served session',
    project: projectLabel,
    provider: 'Claude sub',
    sessionLabel: 'Served session',
    source: {
      harnessKey: 'claude',
      machineId: MACHINE,
      machineLabel: machine.label,
      rootSourceSessionId: 'cli-served',
      sourceSessionId: 'cli-served',
    },
    tokCr: 0,
    tokCw: 0,
    tokIn: 10,
    tokOut: 20,
    tokenTotal: 30,
    tools: 0,
    turns: 1,
  };
  const support: FocusedReportSupport = {
    analytics: {
      averageDurationMs: null,
      byHarness: [],
      byModel: [],
      byProvider: [],
      costPer100Lines: null,
      durationMs: 0,
      durationRows: 0,
      lineCount: 0,
      linesA: 0,
      linesD: 0,
      meanCost: 0,
      medianCost: 0,
      pricedCount: 0,
      recentSessions: 0,
      sessionCount: 1,
      tools: 0,
      totalCost: 0,
      turns: 0,
      unpricedCount: 0,
    },
    filters: { limit: null, minTokens: 0, project: null, since: null, sort: 'date' },
    generatedAt: '2026-10-20T11:00:00.000Z',
    machineFreshness: {
      kind: 'available',
      machines: [{ id: MACHINE, label: machine.label, lastSeenAt: '2026-10-20T11:00:00.000Z' }],
      observedAt: '2026-10-20T11:00:00.000Z',
      omittedMachines: 0,
      skippedRows: 0,
    },
    omittedRows: 0,
    timeZone: 'UTC',
  };
  await Effect.runPromise(
    publishServedReportRevision({
      assemble: () => ({
        configFingerprint: 'c'.repeat(64),
        generatedAt: support.generatedAt,
        projectAliases: [],
        projectGroupConfigs: [],
        rows: [row],
        sourceAuthorities: ['local-observed'],
        support,
      }),
      dbPath,
      now: 1000,
      revision: 'revision-work',
      ttlMs: 300_000,
    }),
  );
};

const failureReason = async (effect: Effect.Effect<unknown, UsageStoreError>): Promise<string | undefined> => {
  const result = await Effect.runPromise(Effect.result(effect));
  return result._tag === 'Failure' ? usageStoreErrorReasonFrom(result.failure) : undefined;
};

describe('queryWorkAttention', () => {
  test('folds children, joins the served Session, interprets and ranks the roots', async () => {
    const dbPath = await createStore();
    await publishServedSession(dbPath);

    const dataset = await Effect.runPromise(queryWorkAttention({ dbPath, machineId: MACHINE, now: NOW }));

    expect(dataset.generatedAt).toBe(canonicalInstantFromDate(NOW));
    expect(dataset.machineId).toBe(MACHINE);
    // Seven roots exist; the 45-day-old completed one is hidden by the window and counted.
    expect(dataset.totalRoots).toBe(7);
    expect(dataset.roots).toHaveLength(6);
    expect(dataset.truncated).toBe(false);
    // Ranking: human requests by declaration recency with the reconsidered one last, then the
    // optional lead, then the rest by activity.
    expect(dataset.roots.map((root) => [root.desktopSessionId, root.attention, root.reconsidered])).toEqual([
      ['local_g', 'human-request', false],
      ['local_b', 'human-request', false],
      ['local_e', 'human-request', false],
      ['local_a', 'human-request', true],
      ['local_c', 'optional-lead', false],
      ['local_d', 'none', false],
    ]);
    const byId = new Map(dataset.roots.map((root) => [root.desktopSessionId, root]));

    const a = byId.get('local_a');
    expect(a?.children).toEqual({
      blocked: 0,
      completed: 2,
      count: 3,
      reviewReady: 1,
      // Most recently active first, the order the family was read in.
      titles: ['Fixture: A grandchild', 'Fixture: A child opened it', 'Enquête'],
    });
    expect(a?.declared).toEqual({
      at: hoursAgo(5),
      detail: 'Declared blocked.',
      needsAction: 'Open the pull request for the collector branch.',
      status: 'blocked',
    });
    // The child's later pull request reconsiders the request without closing it; the revision is
    // published and carries no row for A's transcript: that gap is named, not hidden.
    expect(a?.interpretations.map(({ kind }) => kind)).toEqual([
      'request-open',
      'request-satisfied-elsewhere',
      'coverage-gap',
    ]);
    expect(a?.interpretations[1]?.evidence).toEqual(['local_a1:pr:github.com/fixture/project#117']);
    expect(a?.interpretations[1]?.text).toBe(
      `Possibly answered elsewhere: fixture/project#117 (OPEN) listed by a child session (last active at ${hoursAgo(3)}), after the question.`,
    );
    expect(a?.facts.map(({ kind }) => kind)).toEqual([
      'declared-turn',
      'wrap-up',
      'turn-report',
      'declared-pull-request',
    ]);
    expect(a?.facts[3]).toMatchObject({ declaredBy: 'child', kind: 'declared-pull-request', number: 117 });
    // A worktree session is labelled by its origin project, with the worktree named apart.
    expect(a?.project).toEqual({
      branch: 'fixture/worktree',
      checkoutPath: '/home/fixture/work/project/.claude/worktrees/wt-1',
      label: 'project',
      servedLabel: null,
      worktreeName: 'wt-1',
    });
    expect(a?.session).toBeNull();
    expect(a?.key).toEqual({ harness: 'claude', machineId: MACHINE, sourceSessionId: 'cli-a' });
    expect(a?.age).toEqual({
      createdAt: hoursAgo(7),
      declaredAt: hoursAgo(5),
      lastActivityAt: hoursAgo(5),
      lastObservedAt: hoursAgo(5),
    });

    const b = byId.get('local_b');
    expect(b?.session?.rowId).toEqual(expect.any(String));
    // The join never renames the project; the report's own label travels apart.
    expect(b?.project).toMatchObject({ label: 'project', servedLabel: 'Served project', worktreeName: null });
    expect(b?.interpretations.map(({ kind }) => kind)).toEqual(['request-open']);

    const c = byId.get('local_c');
    expect(c?.interpretations.map(({ kind }) => kind)).toEqual(['proposal-open', 'proposal-resolved', 'coverage-gap']);
    expect(
      c?.facts.filter(({ kind }) => kind === 'proposal').map((fact) => fact.kind === 'proposal' && fact.resolution),
    ).toEqual(['open', 'dismissed']);

    const d = byId.get('local_d');
    expect(d?.declared).toBeNull();
    expect(d?.interpretations.map(({ kind, text }) => [kind, text.slice(0, 24)])).toEqual([
      ['coverage-gap', 'The Desktop registry fil'],
      ['coverage-gap', 'No collected Session mat'],
    ]);

    const e = byId.get('local_e');
    expect(e?.facts.some(({ kind }) => kind === 'spawned-from')).toBe(true);
    expect(e?.interpretations.map(({ kind }) => kind)).toEqual(['review-ready', 'coverage-gap', 'coverage-gap']);

    expect(byId.has('local_f')).toBe(false);
    expect(dataset.coverage).toEqual({
      checkouts: { failed: 0, lastRunAt: null, observed: 0 },
      codexSessions: { campaignsInWindow: 0, campaignsRead: 0 },
      desktopSessions: {
        collectedAt: canonicalInstantFromDate(new Date('2026-10-20T11:59:00.000Z')),
        filesParsed: 9,
        filesSeen: 10,
        refusedRows: 0,
        sessionsRead: sessions.length,
        sessionsStored: sessions.length,
        truncated: false,
        unsupported: 1,
      },
      // No producer has run: no date, zero counts, and not disabled (only a run can say so).
      jira: { disabled: false, failed: 0, lastRunAt: null, observed: 0, reason: null },
      pullRequests: { disabled: false, failed: 0, lastRunAt: null, observed: 0 },
      sessions: { joined: 1, revision: 'revision-work', unmatched: 5 },
      window: { excludedRoots: 1, sinceDays: 30 },
    });
  });

  test('the window never hides a pending request, only older roots with nothing pending', async () => {
    const dbPath = await createStore();
    const dataset = await Effect.runPromise(queryWorkAttention({ dbPath, machineId: MACHINE, now: NOW }));
    expect(dataset.roots.some((root) => root.desktopSessionId === 'local_f')).toBe(false);
    expect(dataset.coverage.window).toEqual({ excludedRoots: 1, sinceDays: 30 });

    const older = [
      session({
        id: 'oldq',
        lastActivityHoursAgo: 40 * 24,
        needsAction: 'Decide the layout.',
        status: 'blocked',
        title: 'Old question',
      }),
      session({
        id: 'oldr',
        lastActivityHoursAgo: 35 * 24,
        needsAction: REVIEW_ACTION,
        status: 'review_ready',
        title: 'Old review',
      }),
      session({ id: 'olddone', lastActivityHoursAgo: 45 * 24, status: 'completed', title: 'Old completed' }),
      session({ id: 'recent', lastActivityHoursAgo: 1, status: 'completed', title: 'Recent completed' }),
    ];
    const assembled = assemble(NO_EXTERNAL_FACTS, older);
    expect(assembled.roots.map((root) => [root.desktopSessionId, root.attention])).toEqual([
      ['local_oldr', 'human-request'],
      ['local_oldq', 'human-request'],
      ['local_recent', 'none'],
    ]);
    // Untouched for more than a week: older declarations to reconsider, never hidden by the window.
    expect(rootOf(assembled, 'local_oldq').interpretations.map(({ kind }) => kind)).toEqual([
      'request-open',
      'request-dormant',
      'declared-status-stale',
    ]);
    expect(assembled.roots.filter((root) => root.reconsidered).map((root) => root.desktopSessionId)).toEqual([
      'local_oldr',
      'local_oldq',
    ]);
    expect(assembled.totalRoots).toBe(4);
    expect(assembled.truncated).toBe(false);
    expect(assembled.coverage.window).toEqual({ excludedRoots: 1, sinceDays: 30 });
    // A wider window keeps the completed root too, and says so.
    const wide = assembleWorkAttention({
      collectionStates: [],
      externalFacts: NO_EXTERNAL_FACTS,
      machineId: MACHINE,
      now: NOW,
      observations: older,
      sessions: NO_SERVED_REVISION,
      sinceDays: 60,
    });
    expect(wide.roots).toHaveLength(4);
    expect(wide.coverage.window).toEqual({ excludedRoots: 0, sinceDays: 60 });
  });

  test('reads the facts the family declared from the store, with the producers’ run states', async () => {
    const dbPath = await createStore();
    await Effect.runPromise(
      importPullRequestObservations({
        dbPath,
        observations: [
          pullRequestObservation({ observedAt: hoursAgo(2), reviewDecision: null }),
          // Declared by nobody in the registry: never looked up, never attached.
          pullRequestObservation({ number: 555, observedAt: hoursAgo(1), url: null }),
        ],
      }),
    );
    await Effect.runPromise(
      importCheckoutStatusObservations({
        dbPath,
        observations: [checkoutObservation({ checkoutPath: WORKTREE_PATH, observedAt: hoursAgo(0.5) })],
      }),
    );
    await Effect.runPromise(
      recordWorkFactRun({ ...runInput('github.pull-requests', { failed: 1, observed: 2 }), dbPath }),
    );
    await Effect.runPromise(recordWorkFactRun({ ...runInput('checkouts.status', { failed: 0, observed: 1 }), dbPath }));

    const dataset = await Effect.runPromise(queryWorkAttention({ dbPath, machineId: MACHINE, now: NOW }));
    const a = dataset.roots.find((root) => root.desktopSessionId === 'local_a');
    // The question stays a human request; the external wait is named beside it, never above it.
    expect(a?.attention).toBe('human-request');
    expect(a?.reconsidered).toBe(true);
    expect(a?.facts.map(({ kind }) => kind)).toEqual([
      'declared-turn',
      'wrap-up',
      'turn-report',
      'declared-pull-request',
      'pull-request',
      'checkout-status',
    ]);
    expect(a?.interpretations.map(({ kind }) => kind)).toEqual([
      'request-open',
      'request-satisfied-elsewhere',
      'external-review-pending',
      'local-changes-unvalidated',
    ]);
    const others = dataset.roots.filter((root) => root.desktopSessionId !== 'local_a');
    expect(others.flatMap((root) => root.facts).some(({ kind }) => kind === 'pull-request')).toBe(false);
    expect(JSON.stringify(dataset)).not.toContain('#555');
    expect(dataset.coverage.pullRequests).toEqual({
      disabled: false,
      failed: 1,
      lastRunAt: hoursAgo(0.25),
      observed: 2,
    });
    expect(dataset.coverage.checkouts).toEqual({ failed: 0, lastRunAt: hoursAgo(0.25), observed: 1 });
  });

  test('a joined worktree root keeps its origin project as label; the served worktree label is carried apart', async () => {
    const worktreeRoot = session({
      cliSessionId: 'cli-served',
      id: 'w',
      lastActivityHoursAgo: 1,
      status: 'completed',
      title: 'Fixture: W in a worktree',
      worktree: true,
    });
    const dbPath = await createStore([worktreeRoot, session({ id: 'x', lastActivityHoursAgo: 2, title: 'X' })]);
    // The report labels the transcript by the directory it ran in: the worktree, not the project.
    await publishServedSession(dbPath, 'wt-1');

    const dataset = await Effect.runPromise(queryWorkAttention({ dbPath, machineId: MACHINE, now: NOW }));
    const w = dataset.roots.find((root) => root.desktopSessionId === 'local_w');
    expect(w?.session?.rowId).toEqual(expect.any(String));
    expect(w?.project).toEqual({
      branch: 'fixture/worktree',
      checkoutPath: '/home/fixture/work/project/.claude/worktrees/wt-1',
      label: 'project',
      servedLabel: 'wt-1',
      worktreeName: 'wt-1',
    });
    const x = dataset.roots.find((root) => root.desktopSessionId === 'local_x');
    expect(x?.session).toBeNull();
    expect(x?.project).toMatchObject({ label: 'project', servedLabel: null, worktreeName: null });
  });

  test('without a served revision the join is reported as unavailable, not as a gap per root', async () => {
    const dbPath = await createStore();
    const dataset = await Effect.runPromise(queryWorkAttention({ dbPath, now: NOW, sinceDays: 60 }));

    expect(dataset.machineId).toBeNull();
    expect(dataset.totalRoots).toBe(7);
    expect(dataset.coverage.sessions).toEqual({ joined: 0, revision: null, unmatched: 0 });
    expect(dataset.roots.every((root) => root.session === null)).toBe(true);
    expect(dataset.roots.find((root) => root.desktopSessionId === 'local_b')?.project.label).toBe('project');
    expect(
      dataset.roots.flatMap((root) => root.interpretations).some(({ text }) => text.includes('No collected Session')),
    ).toBe(false);
    const f = dataset.roots.find((root) => root.desktopSessionId === 'local_f');
    expect(f?.interpretations.map(({ kind }) => kind)).toEqual(['declared-status-stale']);
  });

  test('truncates to the limit and reports the total, and refuses invalid bounds', async () => {
    const dbPath = await createStore();
    const page = await Effect.runPromise(queryWorkAttention({ dbPath, limit: 2, machineId: MACHINE, now: NOW }));
    expect(page.roots.map((root) => root.desktopSessionId)).toEqual(['local_g', 'local_b']);
    expect(page.totalRoots).toBe(7);
    expect(page.coverage.window).toEqual({ excludedRoots: 1, sinceDays: 30 });
    expect(page.truncated).toBe(true);

    expect(await failureReason(queryWorkAttention({ dbPath, limit: 0 }))).toBe('invalid-input');
    expect(await failureReason(queryWorkAttention({ dbPath, limit: 201 }))).toBe('invalid-input');
    expect(await failureReason(queryWorkAttention({ dbPath, sinceDays: 0 }))).toBe('invalid-input');
  });
});

const PROJECT_PATH = '/home/fixture/work/project';
const WORKTREE_PATH = '/home/fixture/work/project/.claude/worktrees/wt-1';

const pullRequestObservation = (overrides: Partial<PullRequestObservation> = {}): PullRequestObservation => ({
  accountLabel: null,
  baseRef: 'main',
  checksRollup: 'success',
  draft: false,
  headRef: 'fixture/pr',
  host: 'github.com',
  machineId: MACHINE,
  mergedAt: null,
  number: 117,
  observedAt: hoursAgo(1),
  outcome: 'observed',
  outcomeMessage: null,
  repository: 'fixture/project',
  reviewDecision: null,
  state: 'OPEN',
  title: 'Fixture pull request',
  updatedAt: hoursAgo(2.5),
  url: 'https://github.com/fixture/project/pull/117',
  ...overrides,
});

const failedPullRequestObservation = (overrides: Partial<PullRequestObservation> = {}): PullRequestObservation =>
  pullRequestObservation({
    baseRef: null,
    checksRollup: null,
    draft: null,
    headRef: null,
    outcome: 'unauthenticated',
    outcomeMessage: 'gh exited 4',
    reviewDecision: null,
    state: null,
    title: null,
    updatedAt: null,
    url: null,
    ...overrides,
  });

const checkoutObservation = (overrides: Partial<CheckoutStatusObservation> = {}): CheckoutStatusObservation => ({
  ahead: 1,
  behind: 0,
  branch: 'fixture/worktree',
  checkoutPath: PROJECT_PATH,
  dirty: true,
  headSha: 'a'.repeat(40),
  lastCommitAt: hoursAgo(20),
  machineId: MACHINE,
  modifiedCount: 2,
  observedAt: hoursAgo(0.5),
  outcome: 'observed',
  stagedCount: 0,
  untrackedCount: 1,
  upstream: null,
  ...overrides,
});

const runState = (
  sourceId: WorkFactRunState['sourceId'],
  overrides: Partial<Omit<WorkFactRunState, 'sourceId'>> = {},
): WorkFactRunState => ({
  disabled: false,
  failed: 0,
  machineId: MACHINE,
  message: null,
  observed: 1,
  outcomeCode: null,
  ranAt: hoursAgo(0.25),
  sourceId,
  ...overrides,
});

const runInput = (sourceId: WorkFactRunState['sourceId'], counts: { failed: number; observed: number }) => ({
  disabled: false,
  machineId: MACHINE,
  message: null,
  ranAt: hoursAgo(0.25),
  sourceId,
  ...counts,
});

const assemble = (externalFacts: WorkAttentionExternalFacts, observations = sessions, sinceDays?: number) =>
  assembleWorkAttention({
    collectionStates: [],
    externalFacts,
    machineId: MACHINE,
    now: NOW,
    observations,
    sessions: NO_SERVED_REVISION,
    ...(sinceDays === undefined ? {} : { sinceDays }),
  });

const rootOf = (dataset: ReturnType<typeof assemble>, desktopSessionId: string) => {
  const root = dataset.roots.find((candidate) => candidate.desktopSessionId === desktopSessionId);
  if (root === undefined) {
    throw new Error(`expected root ${desktopSessionId}`);
  }
  return root;
};

// Operator decision 1 (a) of plan 137: the ADR 0082 reading of a request on the Session intake board.
describe('assembleWorkAttention: a review-ready root is a request only when it names an action', () => {
  test('without an action it is a report; with one it is a human request', () => {
    const roots = [
      session({ id: 'report', lastActivityHoursAgo: 1, status: 'review_ready', title: 'Fixture: CI running' }),
      session({
        id: 'asks',
        lastActivityHoursAgo: 2,
        needsAction: REVIEW_ACTION,
        status: 'review_ready',
        title: 'Fixture: review asked',
      }),
    ];
    const dataset = assemble(NO_EXTERNAL_FACTS, roots);
    expect(rootOf(dataset, 'local_report').attention).toBe('none');
    expect(rootOf(dataset, 'local_report').interpretations).toEqual([]);
    expect(rootOf(dataset, 'local_asks').attention).toBe('human-request');
    expect(rootOf(dataset, 'local_asks').interpretations.map(({ kind }) => kind)).toEqual(['review-ready']);
  });

  test('past the window a report leaves the board like any resting root; a review request stays', () => {
    // Before decision 1 a review-ready root without an action was pending and stayed at any age.
    const old = (id: string, needsAction?: string) =>
      session({
        id,
        lastActivityHoursAgo: 40 * 24,
        status: 'review_ready',
        title: `Fixture: old ${id}`,
        ...(needsAction === undefined ? {} : { needsAction }),
      });
    const dataset = assemble(NO_EXTERNAL_FACTS, [old('report'), old('asks', REVIEW_ACTION)]);
    expect(dataset.roots.map((root) => [root.desktopSessionId, root.attention])).toEqual([
      ['local_asks', 'human-request'],
    ]);
    expect(dataset.coverage.window).toEqual({ excludedRoots: 1, sinceDays: 30 });
  });

  test('a replaced report never takes the slot of an earlier request in the bounded earlier declarations', () => {
    const replaced = (hours: number, status: 'blocked' | 'review_ready', needsAction: string | null) => ({
      declarationKey: `key-${hours}`,
      declaredAt: hoursAgo(hours),
      desktopSessionId: 'local_many',
      detail: `Declared ${status}.`,
      firstObservedAt: hoursAgo(hours),
      machineId: MACHINE,
      needsAction,
      repliedAt: null,
      status,
      supersededAt: hoursAgo(hours - 0.5),
      supersededByKey: `key-${hours - 1}`,
    });
    // Three replaced questions, then a replaced report, the latest of the four.
    const declarations = [
      replaced(6, 'blocked', 'Q1: keep checkout 3?'),
      replaced(5, 'blocked', 'Q2: delete branch b?'),
      replaced(4, 'blocked', 'Q3: rebase now?'),
      replaced(3, 'review_ready', null),
    ];
    const dataset = assembleWorkAttention({
      collectionStates: [],
      declarations,
      externalFacts: NO_EXTERNAL_FACTS,
      machineId: MACHINE,
      now: NOW,
      observations: [
        session({ id: 'many', lastActivityHoursAgo: 1, needsAction: 'Q4: ship it?', status: 'blocked', title: 'Many' }),
      ],
      sessions: NO_SERVED_REVISION,
    });
    const root = rootOf(dataset, 'local_many');
    const earlier = root.facts.flatMap((fact) =>
      fact.kind === 'declared-turn' && fact.declaredAt !== root.declared?.at ? [fact.needsAction] : [],
    );
    expect(earlier).toEqual(['Q1: keep checkout 3?', 'Q2: delete branch b?', 'Q3: rebase now?']);
  });
});

describe('assembleWorkAttention with external facts', () => {
  test('attaches a pull request only to the roots whose family declared it, never by branch', () => {
    const observed = pullRequestObservation();
    const dataset = assemble({
      ...NO_EXTERNAL_FACTS,
      pullRequests: [
        { latest: observed, latestObserved: observed },
        // Same head branch as the declared pull request, another number: declared by nobody.
        { latest: pullRequestObservation({ number: 118 }), latestObserved: pullRequestObservation({ number: 118 }) },
        // The declared number on another repository: not the same pull request.
        {
          latest: pullRequestObservation({ repository: 'other/project' }),
          latestObserved: pullRequestObservation({ repository: 'other/project' }),
        },
        // The declared pull request as another machine observed it: another observer, not attached.
        {
          latest: pullRequestObservation({ machineId: 'machine-elsewhere' }),
          latestObserved: pullRequestObservation({ machineId: 'machine-elsewhere' }),
        },
      ],
    });
    const a = rootOf(dataset, 'local_a');
    const pullRequests = a.facts.filter((fact) => fact.kind === 'pull-request');
    expect(pullRequests).toEqual([
      {
        accountLabel: null,
        checksRollup: 'success',
        draft: false,
        host: 'github.com',
        id: `local_a:gh:github.com/fixture/project#117@${hoursAgo(1)}`,
        kind: 'pull-request',
        mergedAt: null,
        number: 117,
        outcome: 'observed',
        provenance: { coverage: 'complete', machineId: MACHINE, observedAt: hoursAgo(1), source: 'github' },
        repository: 'fixture/project',
        reviewDecision: null,
        state: 'OPEN',
        updatedAt: hoursAgo(2.5),
        url: 'https://github.com/fixture/project/pull/117',
      },
    ]);
    // The child's declaration reconsiders the request; GitHub shows the pull request awaiting
    // review, which is named but does not outrank the question.
    expect(a.attention).toBe('human-request');
    expect(a.reconsidered).toBe(true);
    expect(a.interpretations.map(({ kind }) => kind)).toEqual([
      'request-open',
      'request-satisfied-elsewhere',
      'external-review-pending',
    ]);
    for (const root of dataset.roots.filter((candidate) => candidate.desktopSessionId !== 'local_a')) {
      expect(root.facts.some((fact) => fact.kind === 'pull-request')).toBe(false);
    }
  });

  test('a child listing that mirrors the root’s checkout never answers; a child in another checkout can', () => {
    const asks = {
      lastActivityHoursAgo: 5,
      needsAction: 'Open the pull request for the collector branch.',
      status: 'blocked',
    } as const;
    const sideSession = session({
      id: 'r1',
      lastActivityHoursAgo: 3,
      pullRequestState: 'OPEN',
      spawnedFromId: 'local_r',
      status: 'completed',
      title: 'R side session',
      worktree: true,
    });
    // The root sits in the worktree and lists #117 itself; a side session in the same worktree
    // lists the same #117: both are the checkout's own standing.
    const mirrored = assemble(NO_EXTERNAL_FACTS, [
      session({ ...asks, id: 'r', pullRequestState: 'OPEN', title: 'R', worktree: true }),
      sideSession,
    ]);
    const r = rootOf(mirrored, 'local_r');
    expect(r.attention).toBe('human-request');
    expect(r.reconsidered).toBe(false);
    expect(r.interpretations.map(({ kind }) => kind)).toEqual(['request-open']);
    expect(r.facts.filter((fact) => fact.kind === 'declared-pull-request').map((fact) => fact.declaredBy)).toEqual([
      'root',
    ]);
    // The same side session with the root listing nothing: still the checkout's mirror.
    const sameCheckout = rootOf(
      assemble(NO_EXTERNAL_FACTS, [session({ ...asks, id: 'r', title: 'R', worktree: true }), sideSession]),
      'local_r',
    );
    expect(sameCheckout.reconsidered).toBe(false);
    expect(sameCheckout.facts.some((fact) => fact.kind === 'declared-pull-request')).toBe(false);
    // A child in another checkout listing a pull request the root does not list: a possible answer.
    const elsewhere = rootOf(
      assemble(NO_EXTERNAL_FACTS, [
        session({ ...asks, id: 'r', title: 'R', worktree: true }),
        session({
          id: 'r2',
          lastActivityHoursAgo: 3,
          pullRequestState: 'OPEN',
          spawnedFromId: 'local_r',
          status: 'completed',
          title: 'R child elsewhere',
        }),
      ]),
      'local_r',
    );
    expect(elsewhere.reconsidered).toBe(true);
    expect(elsewhere.interpretations.map(({ kind }) => kind)).toEqual(['request-open', 'request-satisfied-elsewhere']);
  });

  test('a draft pull request, or an approved one, is not an external wait', () => {
    // Root P declared nothing pending; its external wait depends on the observation alone.
    const completed = session({
      id: 'p',
      lastActivityHoursAgo: 1,
      pullRequestState: 'OPEN',
      status: 'completed',
      title: 'P',
    });
    const draft = pullRequestObservation({ draft: true });
    expect(
      rootOf(
        assemble({ ...NO_EXTERNAL_FACTS, pullRequests: [{ latest: draft, latestObserved: draft }] }, [completed]),
        'local_p',
      ),
    ).toMatchObject({ attention: 'none', interpretations: [] });
    const approved = pullRequestObservation({ reviewDecision: 'APPROVED' });
    const p = rootOf(
      assemble({ ...NO_EXTERNAL_FACTS, pullRequests: [{ latest: approved, latestObserved: approved }] }, [completed]),
      'local_p',
    );
    expect(p.attention).toBe('none');
    expect(p.interpretations).toEqual([]);
  });

  test('a human request outranks an external wait; an external wait outranks an optional lead', () => {
    // B asked a question and has no pull request; C has a proposal and declares no pull request.
    const withPullRequest = (id: string) =>
      session({
        id,
        lastActivityHoursAgo: 1,
        ...(id === 'q' ? { needsAction: 'Decide the layout.' } : {}),
        openSuggestions: id === 'p' ? 1 : 0,
        pullRequestState: 'OPEN',
        status: id === 'q' ? 'blocked' : 'completed',
        title: `Fixture: ${id}`,
      });
    const observed = pullRequestObservation();
    const dataset = assemble({ ...NO_EXTERNAL_FACTS, pullRequests: [{ latest: observed, latestObserved: observed }] }, [
      withPullRequest('q'),
      withPullRequest('p'),
    ]);
    expect(dataset.roots.map((root) => [root.desktopSessionId, root.attention])).toEqual([
      ['local_q', 'human-request'],
      ['local_p', 'external-wait'],
    ]);
    expect(rootOf(dataset, 'local_q').interpretations.map(({ kind }) => kind)).toEqual([
      'request-open',
      'external-review-pending',
    ]);
    expect(rootOf(dataset, 'local_p').interpretations.map(({ kind }) => kind)).toEqual([
      'external-review-pending',
      'proposal-open',
    ]);
  });

  test('a checkout shared by several roots reaches each of them, and says so', () => {
    const shared = checkoutObservation();
    const own = checkoutObservation({ branch: 'fixture/worktree', checkoutPath: WORKTREE_PATH, modifiedCount: 5 });
    const dataset = assemble({
      ...NO_EXTERNAL_FACTS,
      checkouts: [
        { latest: shared, latestObserved: shared },
        { latest: own, latestObserved: own },
        // Same path, another machine: another checkout.
        {
          latest: checkoutObservation({ machineId: 'machine-elsewhere', modifiedCount: 99 }),
          latestObserved: checkoutObservation({ machineId: 'machine-elsewhere', modifiedCount: 99 }),
        },
      ],
    });
    // Seven roots exist; the sharing count names the six the window kept.
    expect(dataset.totalRoots).toBe(7);
    expect(dataset.roots).toHaveLength(6);
    // Root A works in its worktree and its children in the project: both checkouts are its family's.
    const a = rootOf(dataset, 'local_a');
    expect(a.facts.filter((fact) => fact.kind === 'checkout-status').map((fact) => fact.checkoutPath)).toEqual([
      WORKTREE_PATH,
      PROJECT_PATH,
    ]);
    const aChanges = a.interpretations.filter(({ kind }) => kind === 'local-changes-unvalidated');
    expect(aChanges.map(({ text }) => text)).toEqual([
      `5 modified · 1 untracked · 1 ahead, observed at ${hoursAgo(0.5)} on fixture/worktree in wt-1; since when is unknown; validation and delivery unobserved.`,
      `2 modified · 1 untracked · 1 ahead, observed at ${hoursAgo(0.5)} on fixture/worktree in project; since when is unknown; validation and delivery unobserved. Checkout shared by 6 roots.`,
    ]);
    for (const root of dataset.roots) {
      const projectFacts = root.facts.filter(
        (fact) => fact.kind === 'checkout-status' && fact.checkoutPath === PROJECT_PATH,
      );
      expect(projectFacts).toHaveLength(1);
      expect(projectFacts[0]?.kind === 'checkout-status' && projectFacts[0].modifiedCount).toBe(2);
    }
    expect(JSON.stringify(dataset)).not.toContain('machine-elsewhere');
  });

  test('a failed latest read keeps the last successful one beside it', () => {
    const dataset = assemble({
      ...NO_EXTERNAL_FACTS,
      pullRequests: [
        {
          latest: failedPullRequestObservation({ observedAt: hoursAgo(0.25) }),
          latestObserved: pullRequestObservation({ observedAt: hoursAgo(3) }),
        },
      ],
    });
    const a = rootOf(dataset, 'local_a');
    expect(
      a.facts.filter((fact) => fact.kind === 'pull-request').map((fact) => [fact.outcome, fact.provenance.observedAt]),
    ).toEqual([
      ['observed', hoursAgo(3)],
      ['unauthenticated', hoursAgo(0.25)],
    ]);
    expect(a.interpretations.map(({ kind }) => kind)).toEqual([
      'request-open',
      'request-satisfied-elsewhere',
      'external-review-pending',
      'coverage-gap',
    ]);
    expect(a.interpretations[3]?.text).toContain('unauthenticated');
    expect(a.attention).toBe('human-request');
  });

  test('keeps the declaration and the external facts first when the fact bound cuts', () => {
    const crowded: ClaudeDesktopSessionObservation = {
      ...session({
        id: 'z',
        lastActivityHoursAgo: 1,
        needsAction: 'Open the pull request.',
        openSuggestions: 60,
        pullRequestState: 'OPEN',
        status: 'blocked',
        title: 'Fixture: Z is crowded',
      }),
      writtenBranches: Array.from({ length: 30 }, (_value, index) => `fixture/branch-${String(index)}`),
    };
    const observed = pullRequestObservation();
    const checkout = checkoutObservation();
    const dataset = assemble(
      {
        ...NO_EXTERNAL_FACTS,
        checkouts: [{ latest: checkout, latestObserved: checkout }],
        pullRequests: [{ latest: observed, latestObserved: observed }],
      },
      [crowded],
    );
    const z = rootOf(dataset, 'local_z');
    expect(z.facts).toHaveLength(WORK_ATTENTION_BOUNDS.maxFacts);
    expect(z.facts.map(({ kind }) => kind).slice(0, 7)).toEqual([
      'declared-turn',
      'wrap-up',
      'turn-report',
      'declared-pull-request',
      'pull-request',
      'checkout-status',
      'proposal',
    ]);
    expect(z.facts.some(({ kind }) => kind === 'written-branch')).toBe(false);
    // 1 + 2 + 1 + 1 + 1 + 60 + 30 = 96 facts, 32 of them cut. Z's own declared pull request and
    // an observation changed before the question reconsider nothing.
    expect(z.reconsidered).toBe(false);
    expect(z.interpretations.map(({ kind }) => kind)).toEqual([
      'request-open',
      'coverage-gap',
      'external-review-pending',
      'local-changes-unvalidated',
      'proposal-open',
    ]);
    expect(z.interpretations[1]?.text).toBe(
      '32 facts beyond the bound of 64 are not listed; the declaration and the external observations were kept first.',
    );
  });

  test('coverage comes from the producers’ run states for the dataset’s machine', () => {
    const runs = [
      runState('github.pull-requests', { disabled: true, failed: 0, message: 'github.enabled is false', observed: 0 }),
      runState('checkouts.status', { failed: 2, observed: 7, ranAt: hoursAgo(0.1) }),
    ];
    const dataset = assemble({ ...NO_EXTERNAL_FACTS, runStates: runs });
    expect(dataset.coverage.pullRequests).toEqual({
      disabled: true,
      failed: 0,
      lastRunAt: hoursAgo(0.25),
      observed: 0,
    });
    expect(dataset.coverage.checkouts).toEqual({ failed: 2, lastRunAt: hoursAgo(0.1), observed: 7 });
    // Another machine's runs say nothing about this one.
    const elsewhere = assemble({
      ...NO_EXTERNAL_FACTS,
      runStates: runs.map((run) => ({ ...run, machineId: 'machine-elsewhere' })),
    });
    expect(elsewhere.coverage.pullRequests).toEqual({ disabled: false, failed: 0, lastRunAt: null, observed: 0 });
    expect(elsewhere.coverage.checkouts).toEqual({ failed: 0, lastRunAt: null, observed: 0 });
  });
});

const jiraObservation = (overrides: Partial<JiraIssueObservation> = {}): JiraIssueObservation => ({
  assigneeLabel: 'Alex',
  commentCount: 1,
  comments: [{ authorLabel: 'Sam', createdAt: hoursAgo(2), excerpt: 'Reply from Jira.', id: '1' }],
  key: 'XYZ-2090',
  machineId: MACHINE,
  observedAt: hoursAgo(1),
  outcome: 'observed',
  outcomeMessage: null,
  parentKey: null,
  sprint: null,
  status: 'In Progress',
  statusCategory: 'in-progress',
  summary: 'Fixture ticket',
  updatedAt: hoursAgo(2),
  ...overrides,
});

const failedJiraObservation = (overrides: Partial<JiraIssueObservation> = {}): JiraIssueObservation =>
  jiraObservation({
    assigneeLabel: null,
    commentCount: null,
    comments: [],
    observedAt: hoursAgo(0.5),
    outcome: 'unauthenticated',
    outcomeMessage: 'Jira rejected the credentials (HTTP 401); sign in to Jira (acli jira auth login)',
    status: null,
    statusCategory: null,
    summary: null,
    updatedAt: null,
    ...overrides,
  });

/**
 * A family whose root wrote XYZ-2090 and whose child wrote XYZ-2091 (last activity 5 h ago), a
 * root on the same number in another project, and a root on XYZ-2092 with a merged pull request.
 */
const jiraSessions: readonly ClaudeDesktopSessionObservation[] = [
  session({
    id: 'j1',
    lastActivityHoursAgo: 6,
    status: 'completed',
    title: 'Fixture: J1 works on XYZ-2090',
    writtenBranches: ['feat/XYZ-2090/slug', 'chore/XYZ-0/agent-setup'],
  }),
  session({
    id: 'j1c',
    lastActivityHoursAgo: 5,
    spawnedFromId: 'local_j1',
    status: 'completed',
    title: 'Fixture: J1 child on XYZ-2091',
    writtenBranches: ['fix/XYZ-2091/child'],
  }),
  session({
    id: 'j2',
    lastActivityHoursAgo: 3,
    status: 'completed',
    title: 'Fixture: J2 on OTH-2090',
    writtenBranches: ['feat/OTH-2090/other-project'],
  }),
  session({
    id: 'j3',
    lastActivityHoursAgo: 4,
    pullRequestState: 'MERGED',
    status: 'completed',
    title: 'Fixture: J3 merged XYZ-2092',
    writtenBranches: ['feat/XYZ-2092/merged'],
  }),
];

const assembleJira = (
  jiraIssues: WorkAttentionExternalFacts['jiraIssues'],
  extra: Partial<WorkAttentionExternalFacts> = {},
) => assemble({ ...NO_EXTERNAL_FACTS, jiraIssues, ...extra }, jiraSessions);

describe('assembleWorkAttention with Jira facts', () => {
  test('a reply after the family’s last activity is a human request; the same number elsewhere is not attached', () => {
    const replied = jiraObservation();
    const other = jiraObservation({ key: 'OTH-2090', comments: [], commentCount: 0 });
    const dataset = assembleJira([
      { latest: replied, latestObserved: replied },
      { latest: other, latestObserved: other },
      // The declared key as another machine observed it: another observer, not attached.
      { latest: jiraObservation({ machineId: 'machine-elsewhere' }), latestObserved: null },
    ]);
    const j1 = rootOf(dataset, 'local_j1');
    expect(j1.attention).toBe('human-request');
    expect(j1.facts.filter((fact) => fact.kind === 'jira-issue')).toEqual([
      {
        commentCount: 1,
        id: `local_j1:jira:XYZ-2090@${hoursAgo(1)}`,
        key: 'XYZ-2090',
        kind: 'jira-issue',
        newCommentsSince: 1,
        newestCommentAt: hoursAgo(2),
        outcome: 'observed',
        provenance: { coverage: 'complete', machineId: MACHINE, observedAt: hoursAgo(1), source: 'jira' },
        status: 'In Progress',
        statusCategory: 'in-progress',
        updatedAt: hoursAgo(2),
        url: null,
      },
    ]);
    expect(j1.interpretations.map(({ kind }) => kind)).toEqual(['jira-reply-arrived']);
    expect(j1.interpretations[0]?.text).toBe(
      `1 comment arrived on XYZ-2090 after this session family's last activity (${hoursAgo(5)}); no resumption observed.`,
    );
    expect(j1.interpretations[0]?.uncertainty).toContain('You may have read them in Jira; this view cannot tell.');
    const j2 = rootOf(dataset, 'local_j2');
    expect(j2.facts.filter((fact) => fact.kind === 'jira-issue').map((fact) => fact.key)).toEqual(['OTH-2090']);
    expect(j2.attention).toBe('none');
    expect(JSON.stringify(j2)).not.toContain('XYZ-2090');
  });

  test('a reply before the family resumed leaves the root alone; a key written only by a child still attaches to the root', () => {
    const earlier = jiraObservation({
      comments: [{ authorLabel: 'Sam', createdAt: hoursAgo(8), excerpt: 'Early.', id: '1' }],
    });
    const childKey = jiraObservation({ key: 'XYZ-2091' });
    const dataset = assembleJira([
      { latest: earlier, latestObserved: earlier },
      { latest: childKey, latestObserved: childKey },
    ]);
    const j1 = rootOf(dataset, 'local_j1');
    const jira = j1.facts.filter((fact) => fact.kind === 'jira-issue');
    expect(jira.map((fact) => [fact.key, fact.newCommentsSince])).toEqual([
      ['XYZ-2090', 0],
      ['XYZ-2091', 1],
    ]);
    expect(j1.interpretations.map(({ kind }) => kind)).toEqual(['jira-reply-arrived']);
    expect(j1.interpretations[0]?.text).toContain('XYZ-2091');
    const quiet = assembleJira([{ latest: earlier, latestObserved: earlier }]);
    expect(rootOf(quiet, 'local_j1').attention).toBe('none');
    expect(rootOf(quiet, 'local_j1').interpretations).toEqual([]);
    expect(
      dataset.roots
        .filter((root) => root.desktopSessionId !== 'local_j1')
        .every((root) => !root.facts.some((fact) => fact.kind === 'jira-issue')),
    ).toBe(true);
  });

  test('a key relayed by a later family: a reply is new only after the latest activity on the key, and asked of that family alone', () => {
    // KA wrote XYZ-3000 sixty days ago and completed; KB relayed the key two days ago.
    const relay = [
      session({
        id: 'ka',
        lastActivityHoursAgo: 60 * 24,
        status: 'completed',
        title: 'Fixture: KA first on XYZ-3000',
        writtenBranches: ['feat/XYZ-3000/first'],
      }),
      session({
        id: 'kb',
        lastActivityHoursAgo: 2 * 24,
        status: 'completed',
        title: 'Fixture: KB relayed XYZ-3000',
        writtenBranches: ['fix/XYZ-3000/relay'],
      }),
    ];
    const commented = (hours: number) =>
      jiraObservation({
        comments: [{ authorLabel: 'Sam', createdAt: hoursAgo(hours), excerpt: 'Reply.', id: '1' }],
        key: 'XYZ-3000',
        updatedAt: hoursAgo(hours),
      });
    const relayed = (observation: JiraIssueObservation, sinceDays?: number) =>
      assemble(
        { ...NO_EXTERNAL_FACTS, jiraIssues: [{ latest: observation, latestObserved: observation }] },
        relay,
        sinceDays,
      );

    // A comment ten days ago came before KB relayed the key: nothing is new for anyone. KA's only
    // statement is the age of its declaration.
    const beforeRelay = relayed(commented(10 * 24), 90);
    for (const [id, kinds] of [
      ['local_ka', ['declared-status-stale']],
      ['local_kb', []],
    ] as const) {
      const root = rootOf(beforeRelay, id);
      expect(root.attention).toBe('none');
      expect(root.interpretations.map(({ kind }) => kind)).toEqual([...kinds]);
      expect(root.facts.filter((fact) => fact.kind === 'jira-issue').map((fact) => fact.newCommentsSince)).toEqual([0]);
    }

    // A comment yesterday is new for the key: KB, last active on it, is asked; KA is only told.
    const afterRelay = relayed(commented(24), 90);
    const kb = rootOf(afterRelay, 'local_kb');
    expect(kb.attention).toBe('human-request');
    expect(kb.interpretations.map(({ kind }) => kind)).toEqual(['jira-reply-arrived']);
    expect(kb.interpretations[0]?.text).toContain(`after this session family's last activity (${hoursAgo(2 * 24)})`);
    const ka = rootOf(afterRelay, 'local_ka');
    expect(ka.attention).toBe('none');
    expect(ka.interpretations.map(({ kind }) => kind)).toEqual(['jira-reply-elsewhere', 'declared-status-stale']);
    expect(ka.interpretations[0]?.text).toBe(
      `1 comment arrived on XYZ-3000 after the latest activity on this key (${hoursAgo(2 * 24)}); the most recent family on this key is “Fixture: KB relayed XYZ-3000”, which carries the request.`,
    );
    expect(afterRelay.roots.map((root) => root.desktopSessionId)).toEqual(['local_kb', 'local_ka']);
    // Under the default window KA, with nothing pending, is hidden like any other old root.
    const windowed = relayed(commented(24));
    expect(windowed.roots.map((root) => root.desktopSessionId)).toEqual(['local_kb']);
    expect(windowed.coverage.window.excludedRoots).toBe(1);
  });

  test('a To Do ticket beside a merged pull request is a difference; an unauthenticated read keeps the dated success', () => {
    const merged = pullRequestObservation({
      mergedAt: hoursAgo(3),
      reviewDecision: 'APPROVED',
      state: 'MERGED',
      updatedAt: hoursAgo(3),
    });
    const todo = jiraObservation({
      comments: [],
      commentCount: 0,
      key: 'XYZ-2092',
      status: 'To Do',
      statusCategory: 'todo',
    });
    const differs = assembleJira([{ latest: todo, latestObserved: todo }], {
      pullRequests: [{ latest: merged, latestObserved: merged }],
    });
    const j3 = rootOf(differs, 'local_j3');
    expect(j3.attention).toBe('none');
    expect(j3.interpretations.map(({ kind }) => kind)).toEqual(['pull-request-merged', 'jira-status-differs']);
    expect(j3.interpretations[1]?.text).toContain('XYZ-2092 is still To Do');
    expect(j3.interpretations[1]?.text).toContain('fixture/project#117 is MERGED');

    const lastSuccess = jiraObservation({ comments: [], commentCount: 0, key: 'XYZ-2092', observedAt: hoursAgo(26) });
    const unreadable = assembleJira([
      { latest: failedJiraObservation({ key: 'XYZ-2092' }), latestObserved: lastSuccess },
    ]);
    const kept = rootOf(unreadable, 'local_j3');
    expect(
      kept.facts
        .filter((fact) => fact.kind === 'jira-issue')
        .map((fact) => [fact.outcome, fact.status, fact.provenance.observedAt]),
    ).toEqual([
      ['observed', 'In Progress', hoursAgo(26)],
      ['unauthenticated', null, hoursAgo(0.5)],
    ]);
    expect(kept.interpretations.map(({ kind }) => kind)).toEqual(['coverage-gap', 'coverage-gap']);
    expect(kept.interpretations[0]?.text).toContain(`was In Progress when last observed at ${hoursAgo(26)}`);
    expect(kept.interpretations[1]?.uncertainty).toContain('sign in to Jira (acli jira auth login)');
  });

  test('coverage.jira comes from the jira.issues run state, with the reason when the run was disabled', () => {
    expect(assembleJira([]).coverage.jira).toEqual({
      disabled: false,
      failed: 0,
      lastRunAt: null,
      observed: 0,
      reason: null,
    });
    const disabled = assembleJira([], {
      runStates: [runState('jira.issues', { disabled: true, message: 'acli not installed', observed: 0 })],
    });
    expect(disabled.coverage.jira).toEqual({
      disabled: true,
      failed: 0,
      lastRunAt: hoursAgo(0.25),
      observed: 0,
      reason: 'acli not installed',
    });
    const ran = assembleJira([], {
      runStates: [runState('jira.issues', { failed: 1, message: 'ignored', observed: 2 })],
    });
    expect(ran.coverage.jira).toEqual({
      disabled: false,
      failed: 1,
      lastRunAt: hoursAgo(0.25),
      observed: 2,
      reason: null,
    });
  });

  test('queryWorkAttention reads only the keys the registry wrote and attaches them by family', async () => {
    const dbPath = await createStore(jiraSessions);
    await Effect.runPromise(
      importJiraIssueObservations({
        dbPath,
        observations: [jiraObservation(), jiraObservation({ key: 'XYZ-5555', summary: 'Linked by nobody' })],
      }),
    );
    await Effect.runPromise(recordWorkFactRun({ ...runInput('jira.issues', { failed: 0, observed: 2 }), dbPath }));
    const dataset = await Effect.runPromise(queryWorkAttention({ dbPath, machineId: MACHINE, now: NOW }));
    const j1 = dataset.roots.find((root) => root.desktopSessionId === 'local_j1');
    expect(j1?.attention).toBe('human-request');
    expect(j1?.facts.filter((fact) => fact.kind === 'jira-issue').map((fact) => fact.key)).toEqual(['XYZ-2090']);
    expect(JSON.stringify(dataset)).not.toContain('XYZ-5555');
    expect(dataset.coverage.jira).toEqual({
      disabled: false,
      failed: 0,
      lastRunAt: hoursAgo(0.25),
      observed: 2,
      reason: null,
    });
  });
});

describe('queryWorkAttention against what Claude Desktop recorded after a request (ADR 0056)', () => {
  const ms = (hours: number) => NOW.getTime() - hours * 3_600_000;
  /** One registry file as Claude Desktop writes it (millisecond epochs), every value synthetic. */
  const nativeDocument = (spec: {
    readonly activityHoursAgo: number;
    readonly createdHoursAgo?: number;
    readonly frameHoursAgo?: number;
    readonly id: string;
    readonly needsAction?: string;
    readonly parent?: string;
    readonly pullRequest?: number;
    readonly proposals?: readonly {
      readonly createdHoursAgo: number;
      readonly expiresHoursAgo?: number;
      readonly id: string;
    }[];
    readonly status: 'blocked' | 'completed' | 'review_ready';
    readonly summarizes: string;
    readonly title: string;
  }): Record<string, unknown> => ({
    cliSessionId: `cli-${spec.id}`,
    createdAt: ms(spec.createdHoursAgo ?? spec.activityHoursAgo + 2),
    cwd: '/home/fixture/work/project',
    isArchived: false,
    lastActivityAt: ms(spec.activityHoursAgo),
    lastAssistantUuid: spec.summarizes,
    ...(spec.frameHoursAgo === undefined ? {} : { latestUserFrameAt: ms(spec.frameHoursAgo) }),
    postTurnSummary: {
      needs_action: spec.needsAction ?? '',
      status_category: spec.status,
      status_detail: `Declared ${spec.status}.`,
      summarizes_uuid: spec.summarizes,
    },
    sessionId: `local_${spec.id}`,
    title: spec.title,
    titleSource: 'auto',
    ...(spec.parent === undefined
      ? {}
      : { spawnedFrom: { sessionId: `local_${spec.parent}`, taskId: null, title: null } }),
    ...(spec.pullRequest === undefined
      ? {}
      : {
          prs: [
            {
              host: 'github.com',
              prNumber: spec.pullRequest,
              repo: 'fixture/project',
              state: 'OPEN',
              url: `https://github.com/fixture/project/pull/${spec.pullRequest}`,
            },
          ],
        }),
    ...(spec.proposals === undefined
      ? {}
      : {
          backgroundTaskSuggestions: spec.proposals.map((proposal) => ({
            createdAt: ms(proposal.createdHoursAgo),
            ...(proposal.expiresHoursAgo === undefined ? {} : { expiresAt: ms(proposal.expiresHoursAgo) }),
            id: proposal.id,
            prompt: 'PRIVATE_PROMPT_NEVER_READ',
            title: `Offer ${proposal.id}`,
            tldr: 'Synopsis.',
          })),
        }),
  });
  const parse = (document: Record<string, unknown>, sweepHoursAgo: number): ClaudeDesktopSessionObservation => {
    const result = parseClaudeDesktopSessionFile(document, {
      accountDirectory: 'account',
      fileModifiedAt: new Date(ms(sweepHoursAgo)).toISOString(),
      machineId: MACHINE,
      observedAt: new Date(ms(sweepHoursAgo)).toISOString(),
      organizationDirectory: 'org',
      relativeFilePath: `.config/Claude/claude-code-sessions/account/org/${String(document.sessionId)}.json`,
    });
    if (result.kind !== 'observation') {
      throw new Error(`the native fixture must parse: ${result.kind}`);
    }
    return result.observation;
  };
  const sweep = (dbPath: string, documents: readonly Record<string, unknown>[], sweepHoursAgo: number) =>
    Effect.runPromise(
      importClaudeDesktopSessions({
        collectedAt: new Date(ms(sweepHoursAgo)),
        completeness: {
          filesParsed: documents.length,
          filesSeen: documents.length,
          rejected: 0,
          truncated: false,
          unsupported: 0,
        },
        dbPath,
        machineId: MACHINE,
        observations: documents.map((document) => parse(document, sweepHoursAgo)),
      }),
    );
  const emptyStore = async (): Promise<string> => {
    const root = await mkdtemp(path.join(tmpdir(), 'work-attention-history-'));
    temporaryRoots.push(root);
    const dbPath = path.join(root, 'usage-store.sqlite');
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    return dbPath;
  };
  const read = async (dbPath: string) =>
    await Effect.runPromise(queryWorkAttention({ dbPath, machineId: MACHINE, now: NOW }));
  const factIds = (root: { readonly facts: readonly { readonly id: string }[] }) =>
    new Set(root.facts.map(({ id }) => id));

  test('Q1, then a message in the harness, then Q2: Q1 is superseded without answer attribution, Q2 stays current', async () => {
    const dbPath = await emptyStore();
    const asked = { id: 'q', status: 'blocked' as const, title: 'Fixture: two questions' };
    await sweep(
      dbPath,
      [
        nativeDocument({
          ...asked,
          activityHoursAgo: 6,
          frameHoursAgo: 6.5,
          needsAction: 'Q1: keep checkout 3?',
          summarizes: 'u1',
        }),
      ],
      5.9,
    );
    await sweep(
      dbPath,
      [
        nativeDocument({
          ...asked,
          activityHoursAgo: 5,
          frameHoursAgo: 5.5,
          needsAction: 'Q1: keep checkout 3?',
          summarizes: 'u1',
        }),
      ],
      4.9,
    );
    await sweep(
      dbPath,
      [
        nativeDocument({
          ...asked,
          activityHoursAgo: 4,
          frameHoursAgo: 5.5,
          needsAction: 'Q2: delete branch b?',
          summarizes: 'u2',
        }),
      ],
      3.9,
    );

    const root = (await read(dbPath)).roots.find((candidate) => candidate.desktopSessionId === 'local_q');
    expect(root?.attention).toBe('human-request');
    expect(root?.reconsidered).toBe(false);
    expect(root?.declared).toMatchObject({ at: hoursAgo(4), needsAction: 'Q2: delete branch b?' });
    expect(root?.interpretations.map(({ kind }) => kind)).toEqual(['request-open', 'earlier-request-superseded']);
    const answered = root?.interpretations[1];
    expect(answered?.text).toBe(
      `Declaration replaced: the question “Q1: keep checkout 3?” (asked ${hoursAgo(6)}) was replaced by the session’s declaration at ${hoursAgo(4)}.`,
    );
    // Every piece of evidence resolves to a fact of the root, each dated by the session.
    const ids = factIds(root ?? { facts: [] });
    expect(answered?.evidence.every((id) => ids.has(id))).toBe(true);
    const earlierFact = root?.facts.find((fact) => fact.id === answered?.evidence[0]);
    expect(earlierFact).toMatchObject({
      declaredAt: hoursAgo(6),
      kind: 'declared-turn',
      needsAction: 'Q1: keep checkout 3?',
    });
  });

  test('a message recorded after the current question leaves attention open without an attributed answer', async () => {
    const dbPath = await emptyStore();
    const asked = {
      id: 'r',
      needsAction: 'Which layout?',
      status: 'blocked' as const,
      summarizes: 'u1',
      title: 'Fixture: replied',
    };
    await sweep(dbPath, [nativeDocument({ ...asked, activityHoursAgo: 3, frameHoursAgo: 3.5 })], 2.9);
    // A message arrived; its date cannot distinguish an answer from “je reviens demain”.
    await sweep(dbPath, [nativeDocument({ ...asked, activityHoursAgo: 2, frameHoursAgo: 2.5 })], 1.9);
    const root = (await read(dbPath)).roots.find((candidate) => candidate.desktopSessionId === 'local_r');
    expect(root?.attention).toBe('human-request');
    expect(root?.declared?.at).toBe(hoursAgo(3));
    expect(root?.interpretations.map(({ kind }) => kind)).toEqual(['request-open', 'request-message-observed']);
    expect(root?.interpretations[1]?.text).toContain(`Message observed in Claude Desktop at ${hoursAgo(2.5)}`);
  });

  test('a single sweep cannot date a reply it did not see: the question stays open', async () => {
    const dbPath = await emptyStore();
    await sweep(
      dbPath,
      [
        nativeDocument({
          activityHoursAgo: 2,
          frameHoursAgo: 2.5,
          id: 's',
          needsAction: 'Which?',
          status: 'blocked',
          summarizes: 'u1',
          title: 'Fixture: one sweep',
        }),
      ],
      1.9,
    );
    const root = (await read(dbPath)).roots.find((candidate) => candidate.desktopSessionId === 'local_s');
    expect(root?.attention).toBe('human-request');
  });

  test('a session started from the root after its question is linked activity, whether completed or still running', async () => {
    const dbPath = await emptyStore();
    await sweep(
      dbPath,
      [
        nativeDocument({
          activityHoursAgo: 8,
          id: 'h',
          needsAction: 'Fix the flaky test?',
          status: 'blocked',
          summarizes: 'h1',
          title: 'Fixture: handled',
        }),
        nativeDocument({
          activityHoursAgo: 6,
          createdHoursAgo: 7.5,
          id: 'h-child',
          parent: 'h',
          status: 'completed',
          summarizes: 'h2',
          title: 'Fixture: fix it',
        }),
        nativeDocument({
          activityHoursAgo: 8,
          id: 'k',
          needsAction: 'Pick a name?',
          status: 'blocked',
          summarizes: 'k1',
          title: 'Fixture: continued',
        }),
        nativeDocument({
          activityHoursAgo: 6,
          createdHoursAgo: 7.5,
          id: 'k-child',
          parent: 'k',
          status: 'review_ready',
          summarizes: 'k2',
          title: 'Fixture: naming',
        }),
        nativeDocument({
          activityHoursAgo: 8,
          id: 'm',
          needsAction: 'Ship it?',
          status: 'blocked',
          summarizes: 'm1',
          title: 'Fixture: older child',
        }),
        nativeDocument({
          activityHoursAgo: 6,
          createdHoursAgo: 9,
          id: 'm-child',
          parent: 'm',
          status: 'completed',
          summarizes: 'm2',
          title: 'Fixture: earlier work',
        }),
      ],
      5.9,
    );
    const dataset = await read(dbPath);
    const byId = new Map(dataset.roots.map((root) => [root.desktopSessionId, root]));
    const handled = byId.get('local_h');
    expect(handled?.attention).toBe('human-request');
    expect(handled?.interpretations.map(({ kind }) => kind)).toEqual(['request-open', 'request-continued-elsewhere']);
    expect(handled?.interpretations[1]?.text).toContain('“Fixture: fix it” (started from this session at');
    expect(handled?.interpretations[1]?.evidence.every((id) => factIds(handled).has(id))).toBe(true);
    const continued = byId.get('local_k');
    expect(continued?.attention).toBe('human-request');
    expect(continued?.reconsidered).toBe(true);
    expect(continued?.interpretations.map(({ kind }) => kind)).toEqual(['request-open', 'request-continued-elsewhere']);
    // A child that existed before the question proves nothing about it: a current confirmed block.
    const older = byId.get('local_m');
    expect(older?.attention).toBe('human-request');
    expect(older?.reconsidered).toBe(false);
    // Ranking: the current confirmed block before the older declaration to reconsider.
    expect(dataset.roots.map((root) => root.desktopSessionId).indexOf('local_m')).toBeLessThan(
      dataset.roots.map((root) => root.desktopSessionId).indexOf('local_k'),
    );
  });

  test('proposals offered before a later message remain open; only native expiry removes the offer', async () => {
    const dbPath = await emptyStore();
    await sweep(
      dbPath,
      [
        nativeDocument({
          activityHoursAgo: 2,
          frameHoursAgo: 3,
          id: 'p',
          proposals: [
            { createdHoursAgo: 4, expiresHoursAgo: -160, id: 'task_before' },
            { createdHoursAgo: 2.1, expiresHoursAgo: -166, id: 'task_last' },
            { createdHoursAgo: 200, expiresHoursAgo: 32, id: 'task_expired' },
          ],
          status: 'completed',
          summarizes: 'p1',
          title: 'Fixture: offers',
        }),
        nativeDocument({
          activityHoursAgo: 2,
          frameHoursAgo: 2.5,
          id: 'p2',
          proposals: [{ createdHoursAgo: 3, expiresHoursAgo: -160, id: 'task_old' }],
          status: 'completed',
          summarizes: 'p2',
          title: 'Fixture: superseded offer',
        }),
      ],
      1.9,
    );
    const byId = new Map((await read(dbPath)).roots.map((root) => [root.desktopSessionId, root]));
    const offers = byId.get('local_p');
    expect(offers?.attention).toBe('optional-lead');
    const kinds = new Map(offers?.interpretations.map((entry) => [entry.kind, entry.evidence]));
    expect(kinds.get('proposal-open')).toEqual(['local_p:proposal:task_before', 'local_p:proposal:task_last']);
    expect(kinds.has('proposal-superseded')).toBe(false);
    expect(kinds.get('proposal-expired')).toEqual(['local_p:proposal:task_expired']);
    expect(byId.get('local_p2')?.attention).toBe('optional-lead');
    expect(JSON.stringify([...byId.values()])).not.toContain('PRIVATE_PROMPT_NEVER_READ');
  });

  test('beyond the recency bound, a pending session and the old parent of a recent child are still read', async () => {
    const dbPath = await emptyStore();
    const recent = Array.from({ length: MAX_CLAUDE_DESKTOP_SESSION_READ }, (_value, index) =>
      nativeDocument({
        activityHoursAgo: 1 + index / 100,
        id: `recent-${index}`,
        status: 'completed',
        summarizes: `r${index}`,
        title: `Fixture: recent ${index}`,
      }),
    );
    await sweep(
      dbPath,
      [
        ...recent,
        // Older than every recent session and still asking: beyond the page, never beyond the read.
        nativeDocument({
          activityHoursAgo: 90 * 24,
          id: 'ancient',
          needsAction: 'Still wanted?',
          status: 'blocked',
          summarizes: 'a1',
          title: 'Fixture: ancient question',
        }),
        // Older still, completed, with a pull request GitHub shows awaiting review: an external wait.
        nativeDocument({
          activityHoursAgo: 100 * 24,
          id: 'ancient-pr',
          pullRequest: 731,
          status: 'completed',
          summarizes: 'p1',
          title: 'Fixture: ancient pull request',
        }),
        // A recent child of an old root that asks nothing: the root is fetched, the child folds.
        nativeDocument({
          activityHoursAgo: 80 * 24,
          id: 'old-root',
          status: 'completed',
          summarizes: 'o1',
          title: 'Fixture: old root',
        }),
        nativeDocument({
          activityHoursAgo: 0.5,
          id: 'fresh-child',
          parent: 'old-root',
          status: 'completed',
          summarizes: 'f1',
          title: 'Fixture: fresh child',
        }),
      ],
      0.4,
    );
    await Effect.runPromise(
      importPullRequestObservations({
        dbPath,
        observations: [
          pullRequestObservation({
            number: 731,
            observedAt: hoursAgo(1),
            url: 'https://github.com/fixture/project/pull/731',
          }),
        ],
      }),
    );
    const dataset = await Effect.runPromise(queryWorkAttention({ dbPath, limit: 200, machineId: MACHINE, now: NOW }));
    expect(dataset.roots.find((root) => root.desktopSessionId === 'local_ancient-pr')?.attention).toBe('external-wait');
    const ancient = dataset.roots.find((root) => root.desktopSessionId === 'local_ancient');
    expect(ancient?.attention).toBe('human-request');
    // The fresh child folds under its fetched root; as an orphan it would rank first among the rest.
    expect(dataset.roots.some((root) => root.desktopSessionId === 'local_fresh-child')).toBe(false);
    expect(
      dataset.roots.some((root) =>
        root.interpretations.some((entry) => entry.text.includes('registry does not contain')),
      ),
    ).toBe(false);
    // The page holds the fresh child and 499 recent roots; the oldest recent root, asking nothing, is
    // beyond it. The two waiting roots and the fetched parent come on top.
    expect(dataset.totalRoots).toBe(MAX_CLAUDE_DESKTOP_SESSION_READ - 1 + 3);
    expect(dataset.roots.some((root) => root.desktopSessionId === 'local_recent-499')).toBe(false);
    // Older sessions with nothing pending were not read: the dataset says it is a selection.
    expect(dataset.coverage.desktopSessions).toMatchObject({
      sessionsRead: MAX_CLAUDE_DESKTOP_SESSION_READ + 3,
      sessionsStored: MAX_CLAUDE_DESKTOP_SESSION_READ + 4,
    });
    expect(dataset.coverage.desktopSessions.truncated).toBe(true);
    expect(dataset.truncated).toBe(true);
  });
});

describe('assembleWorkAttention: requests nothing touched for more than a week (ADR 0056, age tier)', () => {
  test('rank after the current blocks, stay requests, and a family active within the week stays current', () => {
    const days = (count: number) => count * 24;
    const observations = [
      session({
        id: 'fresh',
        lastActivityHoursAgo: days(2),
        needsAction: 'Fresh question?',
        status: 'blocked',
        title: 'Fresh',
      }),
      session({
        id: 'quiet',
        lastActivityHoursAgo: days(10),
        needsAction: 'Quiet question?',
        status: 'blocked',
        title: 'Quiet',
      }),
      session({
        id: 'six',
        lastActivityHoursAgo: days(6),
        needsAction: REVIEW_ACTION,
        status: 'review_ready',
        title: 'Six days',
      }),
      session({
        id: 'eight',
        lastActivityHoursAgo: days(8),
        needsAction: REVIEW_ACTION,
        status: 'review_ready',
        title: 'Eight days',
      }),
      session({
        id: 'busy',
        lastActivityHoursAgo: days(12),
        needsAction: 'Busy question?',
        status: 'blocked',
        title: 'Busy',
      }),
      // Started before the question, so not a link that answers it; active yesterday.
      {
        ...session({ id: 'busy-child', lastActivityHoursAgo: 24, spawnedFromId: 'local_busy', title: 'Busy child' }),
        createdAt: hoursAgo(days(13)),
      },
    ];
    const dataset = assemble(NO_EXTERNAL_FACTS, observations);
    const needsYou = dataset.roots.filter((root) => root.attention === 'human-request');
    expect(needsYou.map((root) => [root.desktopSessionId, root.reconsidered])).toEqual([
      ['local_fresh', false],
      ['local_six', false],
      ['local_busy', false],
      ['local_eight', true],
      ['local_quiet', true],
    ]);
    expect(rootOf(dataset, 'local_quiet').interpretations.map(({ kind }) => kind)).toEqual([
      'request-open',
      'request-dormant',
      'declared-status-stale',
    ]);
    expect(rootOf(dataset, 'local_busy').interpretations.map(({ kind }) => kind)).not.toContain('request-dormant');
  });
});

describe('queryWorkAttention on one read snapshot', () => {
  test('opens exactly one reader and reads what separate readers read', async () => {
    const dbPath = await createStore();
    await publishServedSession(dbPath);
    const expected = await Effect.runPromise(queryWorkAttention({ dbPath, machineId: MACHINE, now: NOW }));
    let opens = 0;
    // A real reader per call: a read-only `query_only` connection to the test store, closed after use.
    const dispose = setUsageStoreConnectionsForTesting(dbPath, {
      withUsageStoreReader: (storePath, use) =>
        Effect.acquireUseRelease(
          Effect.sync(() => {
            opens += 1;
            const db = new Database(storePath, { readonly: true });
            db.exec('PRAGMA query_only = ON');
            return db;
          }),
          (db) => use(db as unknown as Parameters<typeof use>[0]),
          (db) => Effect.sync(() => db.close(true)),
        ),
    });
    try {
      expect(await Effect.runPromise(queryWorkAttention({ dbPath, machineId: MACHINE, now: NOW }))).toEqual(expected);
      expect(opens).toBe(1);
    } finally {
      dispose();
    }
  });
});
