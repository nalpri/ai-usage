import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canonicalInstantFromDate } from '@ai-usage/report-core/canonical-instant';
import type { FocusedReportSupport } from '@ai-usage/report-core/focused-report-query';
import type { SerializedRow } from '@ai-usage/report-core/report-data';
import type { SessionVcsPullRequest } from '@ai-usage/report-core/session-vcs';
import {
  type ClaudeDesktopDeclaredPullRequest,
  type ClaudeDesktopSessionObservation,
  type PullRequestObservation,
  parseClaudeDesktopSessionObservation,
  parsePullRequestObservation,
} from '@ai-usage/report-core/work-attention';
import { WORK_JOURNAL_SESSION_BOUNDS } from '@ai-usage/report-core/work-journal-session';
import { type UsageStoreError, usageStoreErrorReasonFrom } from '@ai-usage/usage-store/reader';
import {
  importClaudeDesktopSessions,
  importPullRequestObservations,
  initializeUsageStore,
  publishServedReportRevision,
  reconcileWorkBranches,
  updateUsageMachineLabel,
} from '@ai-usage/usage-store/testing';
import { Effect } from 'effect';
import {
  assembleWorkJournalSessionCard,
  queryWorkJournalSessionCard,
  type WorkJournalSessionCardSources,
} from './work-journal-session-read';

const roots: string[] = [];
const MACHINE = 'journal-card-machine';
const NOW = new Date('2026-12-10T12:00:00.000Z');
const OWN = '6f2c1d4e-1111-4222-8333-944455556666';
const HOST = 'github-perso.com';
const at = (hours: number) => canonicalInstantFromDate(new Date(NOW.getTime() + hours * 3_600_000));
const run = Effect.runPromise;

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const failureReason = async (effect: Effect.Effect<unknown, UsageStoreError>): Promise<string | undefined> => {
  const result = await run(Effect.result(effect));
  return result._tag === 'Failure' ? usageStoreErrorReasonFrom(result.failure) : undefined;
};

interface BranchSpec {
  readonly first: number;
  readonly last: number;
  readonly name: string;
}

interface RowSpec {
  readonly branches?: readonly BranchSpec[];
  readonly harnessKey?: 'claude' | 'codex';
  readonly hours?: number;
  readonly id: string;
  readonly parent?: string;
  readonly pullRequests?: readonly SessionVcsPullRequest[];
  readonly tokIn?: number;
}

const servedRow = (spec: RowSpec): SerializedRow => {
  const harnessKey = spec.harnessKey ?? 'claude';
  const date = at(spec.hours ?? -2);
  const tokIn = spec.tokIn ?? 10;
  return {
    activeDate: at((spec.hours ?? -2) + 1),
    calls: 2,
    costActual: null,
    costApprox: 0.5,
    costKnown: true,
    date,
    durationMs: 1,
    endDate: at((spec.hours ?? -2) + 1),
    freshTokens: tokIn + 5 + 1,
    harness: harnessKey === 'claude' ? 'Claude Code' : 'Codex',
    lineDelta: null,
    linesAdded: null,
    linesDeleted: null,
    model: 'claude-fixture',
    name: spec.id,
    origin: spec.parent === undefined ? 'human' : 'subagent',
    project: 'project',
    provider: 'fixture',
    sessionLabel: spec.id,
    source: {
      harnessKey,
      launchMode: 'interactive',
      machineId: MACHINE,
      machineLabel: 'Journal fixture',
      ...(spec.parent === undefined ? {} : { parentSourceSessionId: spec.parent }),
      rootSourceSessionId: spec.parent ?? spec.id,
      sourcePath: '/fixture/repo',
      sourceSessionId: spec.id,
      ...(spec.branches === undefined
        ? {}
        : {
            vcs: {
              branches: spec.branches.map((branch) => ({
                firstObservedAt: at(branch.first),
                lastObservedAt: at(branch.last),
                name: branch.name,
                provenance: 'harness-recorded' as const,
                webUrl: null,
              })),
              headCommit: null,
              partial: false,
              pullRequests: [...(spec.pullRequests ?? [])],
              repository: {
                host: HOST,
                ownerPath: 'Fixture/Repo',
                provenance: 'harness-recorded' as const,
                webUrl: null,
              },
            },
          }),
    },
    tokCr: 3,
    tokCw: 1,
    tokIn,
    tokOut: 5,
    tokenTotal: tokIn + 5 + 3 + 1,
    tools: 0,
    turns: 4,
  };
};

const support = (rows: number): FocusedReportSupport => ({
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
    sessionCount: rows,
    tools: 0,
    totalCost: 0,
    turns: 0,
    unpricedCount: 0,
  },
  filters: { limit: null, minTokens: 0, project: null, since: null, sort: 'date' },
  generatedAt: at(0),
  machineFreshness: {
    kind: 'available',
    machines: [{ id: MACHINE, label: 'Journal fixture', lastSeenAt: at(0) }],
    observedAt: at(0),
    omittedMachines: 0,
    skippedRows: 0,
  },
  omittedRows: 0,
  timeZone: 'UTC',
});

const createStore = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'work-journal-session-read-'));
  roots.push(root);
  const dbPath = path.join(root, 'usage.sqlite');
  await run(initializeUsageStore({ dbPath }));
  await run(updateUsageMachineLabel({ dbPath, machine: { id: MACHINE, label: 'Journal fixture' } }));
  return dbPath;
};

const publish = (dbPath: string, rows: readonly SerializedRow[], revision: string) =>
  run(
    publishServedReportRevision({
      assemble: () => ({
        configFingerprint: 'c'.repeat(64),
        generatedAt: at(0),
        projectAliases: [],
        projectGroupConfigs: [],
        rows: [...rows],
        sourceAuthorities: rows.map(() => 'local-observed' as const),
        support: support(rows.length),
      }),
      dbPath,
      now: NOW.getTime(),
      revision,
      ttlMs: 300_000,
    }),
  );

const reconcile = (dbPath: string) =>
  run(reconcileWorkBranches({ dbPath, hostAliases: { [HOST]: 'github.com' }, machineId: MACHINE, now: at(0) }));

interface DesktopSpec {
  readonly cli: string;
  readonly createdHours: number;
  readonly declaredPullRequests?: readonly ClaudeDesktopDeclaredPullRequest[];
  readonly id: string;
  readonly spawnedFrom?: string;
  readonly writtenBranches?: readonly string[];
}

const desktop = (spec: DesktopSpec): ClaudeDesktopSessionObservation => {
  const parsed = parseClaudeDesktopSessionObservation({
    accountDirectory: 'account',
    archived: false,
    branch: null,
    cliSessionId: spec.cli,
    completedTurns: 1,
    createdAt: at(spec.createdHours),
    cwd: '/fixture/repo',
    declaredPullRequests: [...(spec.declaredPullRequests ?? [])],
    desktopSessionId: spec.id,
    effort: null,
    fileModifiedAt: at(spec.createdHours + 1),
    filePath: `.config/Claude/claude-code-sessions/account/org/${spec.id}.json`,
    format: 'claude-desktop-session-v1',
    lastActivityAt: at(spec.createdHours + 1),
    lastTurnReport: null,
    latestUserFrameAt: null,
    machineId: MACHINE,
    model: null,
    observedAt: at(0),
    openSuggestions: [],
    organizationDirectory: 'org',
    originCwd: null,
    priorCliSessionIds: [],
    resolvedSuggestions: {},
    sideSessionNotes: [],
    sourceBranch: null,
    spawnedFrom:
      spec.spawnedFrom === undefined
        ? null
        : { sessionId: spec.spawnedFrom, sideSession: null, taskId: null, title: 'Origin as the spawn recorded it' },
    title: `Desktop ${spec.id}`,
    titleSource: 'auto',
    turnSummary: null,
    unsupportedReason: null,
    worktreePath: null,
    wrapUpDescription: null,
    writtenBranches: [...(spec.writtenBranches ?? [])],
  });
  if (parsed === null) {
    throw new Error(`fixture desktop session ${spec.id} must satisfy the contract`);
  }
  return parsed;
};

const importDesktop = (dbPath: string, observations: readonly ClaudeDesktopSessionObservation[]) =>
  run(
    importClaudeDesktopSessions({
      collectedAt: NOW,
      completeness: {
        filesParsed: observations.length,
        filesSeen: observations.length,
        rejected: 0,
        truncated: false,
        unsupported: 0,
      },
      dbPath,
      machineId: MACHINE,
      observations,
    }),
  );

interface PullRequestSpec {
  readonly checks?: 'failure' | 'success';
  readonly draft?: boolean;
  readonly headRef: string;
  readonly hours: number;
  readonly number: number;
  readonly outcome?: 'network' | 'observed';
  readonly reviewDecision?: string;
  readonly state?: 'MERGED' | 'OPEN';
  readonly unresolvedReviewThreads?: number;
}

const pullRequest = (spec: PullRequestSpec): PullRequestObservation => {
  const observed = (spec.outcome ?? 'observed') === 'observed';
  const parsed = parsePullRequestObservation({
    baseRef: 'main',
    checksRollup: observed ? (spec.checks ?? 'success') : null,
    crossRepository: false,
    draft: observed ? (spec.draft ?? false) : null,
    headRef: observed ? spec.headRef : null,
    host: 'github.com',
    machineId: MACHINE,
    number: spec.number,
    observedAt: at(spec.hours),
    outcome: spec.outcome ?? 'observed',
    repository: 'fixture/repo',
    reviewDecision: observed ? (spec.reviewDecision ?? null) : null,
    state: observed ? (spec.state ?? 'OPEN') : null,
    title: observed ? `PR ${spec.number}` : null,
    unresolvedReviewThreads: observed ? (spec.unresolvedReviewThreads ?? null) : null,
    url: observed ? `https://github.com/fixture/repo/pull/${spec.number}` : null,
  });
  if (parsed === null) {
    throw new Error(`fixture pull request ${spec.number} must satisfy the contract`);
  }
  return parsed;
};

const OWN_BRANCHES: readonly BranchSpec[] = [
  { first: -10, last: -6, name: 'feat/a' },
  { first: -9, last: -1, name: 'main' },
  { first: -8, last: -3, name: 'feat/b' },
];

/** The full card: own row, two sub-agents, three branches, peers, both pull request ties and Desktop launches. */
const seedFullCard = async (): Promise<string> => {
  const dbPath = await createStore();
  const own = servedRow({
    branches: OWN_BRANCHES,
    hours: -10,
    id: OWN,
    pullRequests: [
      {
        number: 20,
        observedAt: at(-5),
        provenance: 'session-pr-link',
        repository: 'fixture/repo',
        url: 'https://github.com/fixture/repo/pull/20',
      },
    ],
    tokIn: 100,
  });
  const subAgents = [
    servedRow({ hours: -9, id: 'agent-a', parent: OWN, tokIn: 7 }),
    servedRow({ hours: -8, id: 'agent-b', parent: OWN, tokIn: 9 }),
  ];
  const peerWithRow = servedRow({
    branches: [{ first: -4, last: -4, name: 'feat/a' }],
    harnessKey: 'codex',
    hours: -4,
    id: 'peer-with-row',
  });
  const peerGone = servedRow({ branches: [{ first: -5, last: -5, name: 'feat/a' }], hours: -5, id: 'peer-gone' });
  // A session elsewhere on `main`: a shared branch lists no peers.
  const mainPeer = servedRow({ branches: [{ first: -2, last: -2, name: 'main' }], hours: -2, id: 'main-peer' });
  await publish(dbPath, [own, ...subAgents, peerWithRow, peerGone, mainPeer], 'journal-revision-1');
  await reconcile(dbPath);
  // The current revision no longer serves `peer-gone`; the branch index still records it.
  await publish(dbPath, [own, ...subAgents, peerWithRow, mainPeer], 'journal-revision-2');
  await run(
    importPullRequestObservations({
      dbPath,
      observations: [
        pullRequest({
          checks: 'failure',
          draft: true,
          headRef: 'feat/a',
          hours: -2,
          number: 20,
          reviewDecision: 'CHANGES_REQUESTED',
          unresolvedReviewThreads: 2,
        }),
        // A later failed read keeps the state of the latest successful one.
        pullRequest({ headRef: 'feat/a', hours: -1, number: 20, outcome: 'network' }),
        pullRequest({ headRef: 'feat/b', hours: -3, number: 21, reviewDecision: 'APPROVED', state: 'MERGED' }),
      ],
    }),
  );
  await importDesktop(dbPath, [
    desktop({ cli: 'cli-parent', createdHours: -20, id: 'local_parent' }),
    desktop({
      cli: OWN,
      createdHours: -11,
      declaredPullRequests: [
        {
          baseRef: 'main',
          branch: 'feat/elsewhere',
          host: 'github.com',
          number: 22,
          own: true,
          repository: 'fixture/repo',
          state: 'OPEN',
          url: 'https://github.com/fixture/repo/pull/22',
        },
      ],
      id: 'local_own',
      spawnedFrom: 'local_parent',
      writtenBranches: ['/fixture/worktrees/a\u0000feat/a'],
    }),
    desktop({ cli: 'cli-c1', createdHours: -7, id: 'local_c1', spawnedFrom: 'local_own' }),
    desktop({ cli: 'cli-c2', createdHours: -6, id: 'local_c2', spawnedFrom: 'local_own' }),
  ]);
  return dbPath;
};

describe('queryWorkJournalSessionCard', () => {
  test('joins the served row, its sub-agents, branches, peers, pull requests and Desktop launches', async () => {
    const dbPath = await seedFullCard();

    const card = await run(queryWorkJournalSessionCard({ cliSessionId: OWN, dbPath }));

    expect(card.cliSessionId).toBe(OWN);
    expect(card.reportGeneratedAt).toBe(at(0));
    expect(card.repository).toBe('Fixture/Repo');
    expect(card.branchesPartial).toBe(false);
    expect(card.omittedBranches).toBe(0);
    expect(card.report).toMatchObject({
      endedAt: at(-9),
      own: { calls: 2, tokens: { cacheRead: 3, cacheWrite: 1, input: 100, output: 5 } },
      startedAt: at(-10),
      subAgents: {
        count: 2,
        measured: 2,
        volume: { calls: 4, tokens: { cacheRead: 6, cacheWrite: 2, input: 16, output: 10 } },
      },
      turns: 4,
    });
    expect(card.report?.own.apiValue.knownCost).toBeGreaterThan(0);
    expect(card.report?.subAgents.volume.apiValue.knownCost).toBeCloseTo(
      2 * (card.report?.own.apiValue.knownCost ?? 0),
    );
    expect(typeof card.report?.rowId).toBe('string');

    // Most recently seen first; `main` is shared and lists no peers.
    expect(card.branches.map((branch) => [branch.name, branch.shared, branch.peerCount])).toEqual([
      ['main', true, 0],
      ['feat/b', false, 0],
      ['feat/a', false, 2],
    ]);
    const [main, featB, featA] = card.branches;
    expect(main?.peers).toEqual([]);
    expect(featA?.directory).toBe('/fixture/worktrees/a');
    expect(featA?.firstSeenAt).toBe(at(-10));
    expect(featA?.lastSeenAt).toBe(at(-6));
    expect(featB?.directory).toBeNull();
    expect(featA?.peers).toEqual([
      { harness: 'Codex', rowId: expect.any(String), startedAt: at(-4), title: 'peer-with-row' },
      { harness: 'Claude Code', rowId: null, startedAt: at(-5), title: 'peer-gone' },
    ]);

    expect(featA?.pullRequests).toEqual([
      {
        checks: 'failure',
        draft: true,
        number: 20,
        observedAt: at(-2),
        repository: 'fixture/repo',
        reviewDecision: 'changes-requested',
        state: 'open',
        tie: 'session',
        title: 'PR 20',
        unresolvedReviewThreads: 2,
        url: 'https://github.com/fixture/repo/pull/20',
      },
    ]);
    expect(featB?.pullRequests).toEqual([
      {
        checks: 'success',
        draft: false,
        number: 21,
        observedAt: at(-3),
        repository: 'fixture/repo',
        reviewDecision: 'approved',
        state: 'merged',
        tie: 'branch',
        title: 'PR 21',
        unresolvedReviewThreads: null,
        url: 'https://github.com/fixture/repo/pull/21',
      },
    ]);
    expect(card.pullRequests).toEqual([
      {
        checks: null,
        draft: null,
        number: 22,
        observedAt: null,
        repository: 'fixture/repo',
        reviewDecision: null,
        state: null,
        tie: 'session',
        title: null,
        unresolvedReviewThreads: null,
        url: 'https://github.com/fixture/repo/pull/22',
      },
    ]);

    expect(card.launchedFrom).toEqual({
      cliSessionId: 'cli-parent',
      createdAt: at(-20),
      lastActivityAt: at(-19),
      title: 'Desktop local_parent',
    });
    expect(card.launched).toEqual([
      { cliSessionId: 'cli-c2', createdAt: at(-6), lastActivityAt: at(-5), title: 'Desktop local_c2' },
      { cliSessionId: 'cli-c1', createdAt: at(-7), lastActivityAt: at(-6), title: 'Desktop local_c1' },
    ]);
    expect(card.launchedCount).toBe(2);
  });

  test('a session the Desktop registry knows but the served report does not yet', async () => {
    const dbPath = await createStore();
    await publish(dbPath, [servedRow({ id: 'someone-else' })], 'journal-revision');
    await importDesktop(dbPath, [
      desktop({ cli: OWN, createdHours: -3, id: 'local_own', spawnedFrom: 'local_not_stored' }),
    ]);

    const card = await run(queryWorkJournalSessionCard({ cliSessionId: OWN, dbPath, machineId: MACHINE }));

    expect(card).toEqual({
      branches: [],
      branchesPartial: false,
      cliSessionId: OWN,
      desktopRefused: 0,
      launched: [],
      launchedCount: 0,
      launchedFrom: {
        cliSessionId: null,
        createdAt: null,
        lastActivityAt: null,
        title: 'Origin as the spawn recorded it',
      },
      omittedBranches: 0,
      pullRequests: [],
      repository: null,
      report: null,
      reportGeneratedAt: at(0),
    });
  });

  test('a session the store does not know anywhere is an empty card, not a failure', async () => {
    const dbPath = await createStore();

    const card = await run(queryWorkJournalSessionCard({ cliSessionId: OWN, dbPath }));

    expect(card).toEqual({
      branches: [],
      branchesPartial: false,
      cliSessionId: OWN,
      desktopRefused: 0,
      launched: [],
      launchedCount: 0,
      launchedFrom: null,
      omittedBranches: 0,
      pullRequests: [],
      repository: null,
      report: null,
      reportGeneratedAt: null,
    });
  });

  test('lists at most the peer bound per branch and counts every peer', async () => {
    const dbPath = await createStore();
    const peers = Array.from({ length: WORK_JOURNAL_SESSION_BOUNDS.maxPeersPerBranch + 3 }, (_value, index) =>
      servedRow({
        branches: [{ first: -20 + index, last: -20 + index, name: 'feat/crowded' }],
        harnessKey: 'codex',
        hours: -20 + index,
        id: `peer-${index}`,
      }),
    );
    await publish(
      dbPath,
      [servedRow({ branches: [{ first: -30, last: -30, name: 'feat/crowded' }], hours: -30, id: OWN }), ...peers],
      'journal-revision',
    );
    await reconcile(dbPath);

    const card = await run(queryWorkJournalSessionCard({ cliSessionId: OWN, dbPath }));

    const [crowded] = card.branches;
    expect(crowded?.peerCount).toBe(WORK_JOURNAL_SESSION_BOUNDS.maxPeersPerBranch + 3);
    expect(crowded?.peers).toHaveLength(WORK_JOURNAL_SESSION_BOUNDS.maxPeersPerBranch);
    // The most recently started first.
    expect(crowded?.peers[0]?.title).toBe(`peer-${WORK_JOURNAL_SESSION_BOUNDS.maxPeersPerBranch + 2}`);
  });

  test.each([
    '',
    'x'.repeat(WORK_JOURNAL_SESSION_BOUNDS.maxCliSessionId + 1),
    '../escape',
    '-leading-dash',
    'with space',
  ])('refuses the CLI session id %p before opening the store', async (cliSessionId) => {
    // The path does not exist: a store open would answer `store-missing`, not `invalid-input`.
    const dbPath = path.join(tmpdir(), 'work-journal-session-read-never-created', 'usage.sqlite');
    expect(await failureReason(queryWorkJournalSessionCard({ cliSessionId, dbPath }))).toBe('invalid-input');
  });

  test('a missing store is the typed store failure', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'work-journal-session-read-missing-'));
    roots.push(root);
    expect(
      await failureReason(queryWorkJournalSessionCard({ cliSessionId: OWN, dbPath: path.join(root, 'usage.sqlite') })),
    ).toBe('store-missing');
  });
});

describe('assembleWorkJournalSessionCard', () => {
  const emptySources = (row: SerializedRow): WorkJournalSessionCardSources => ({
    cliSessionId: OWN,
    desktop: { launched: [], launchedCount: 0, launchedFrom: null, session: null, sessionRefused: false, skipped: 0 },
    peers: [],
    pullRequests: [],
    served: {
      generatedAt: at(0),
      own: { row, rowId: 'row-own' },
      revision: 'revision',
      subAgentCount: 0,
      subAgentRows: [],
    },
  });

  test('lists a pull request once when two host spellings name the same repository and number', () => {
    const link = (url: string) => ({
      number: 5,
      observedAt: at(-5),
      provenance: 'session-pr-link' as const,
      repository: 'fixture/repo',
      url,
    });
    const card = assembleWorkJournalSessionCard(
      emptySources(
        servedRow({
          branches: [{ first: -3, last: -2, name: 'feat/one' }],
          id: OWN,
          pullRequests: [
            link('https://github.com/Fixture/Repo/pull/5'),
            link('https://ghe.example/fixture/repo/pull/5'),
          ],
        }),
      ),
    );
    expect(card.pullRequests.map((item) => [item.repository, item.number])).toEqual([['Fixture/Repo', 5]]);
  });

  test('a refused Desktop record is counted on the card and the rest is still read', () => {
    const sources = emptySources(servedRow({ branches: [{ first: -3, last: -2, name: 'feat/one' }], id: OWN }));
    const card = assembleWorkJournalSessionCard({
      ...sources,
      desktop: { ...sources.desktop, launchedCount: 3, sessionRefused: true, skipped: 2 },
    });
    expect(card.desktopRefused).toBe(2);
    expect(card.launchedCount).toBe(3);
    expect(card.launched).toEqual([]);
    expect(card.branches.map((branch) => branch.name)).toEqual(['feat/one']);
    expect(card.report?.rowId).toBe('row-own');
  });

  test('keeps the most recently seen branches within the bound and counts the rest', () => {
    const total = WORK_JOURNAL_SESSION_BOUNDS.maxBranches + 5;
    const branches = Array.from({ length: total }, (_value, index) => ({
      first: -100 + index,
      last: -100 + index,
      name: `feat/branch-${index}`,
    }));
    const card = assembleWorkJournalSessionCard(emptySources(servedRow({ branches, id: OWN })));

    expect(card.branches).toHaveLength(WORK_JOURNAL_SESSION_BOUNDS.maxBranches);
    expect(card.omittedBranches).toBe(5);
    expect(card.branches[0]?.name).toBe(`feat/branch-${total - 1}`);
    expect(card.branches.at(-1)?.name).toBe('feat/branch-5');
  });
});
