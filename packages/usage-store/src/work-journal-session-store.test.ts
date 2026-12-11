import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canonicalInstantFromDate } from '@ai-usage/report-core/canonical-instant';
import type { FocusedReportSupport } from '@ai-usage/report-core/focused-report-query';
import type { SerializedRow } from '@ai-usage/report-core/report-data';
import {
  type ClaudeDesktopSessionObservation,
  type PullRequestObservation,
  parseClaudeDesktopSessionObservation,
  parsePullRequestObservation,
} from '@ai-usage/report-core/work-attention';
import { Effect } from 'effect';
import { type UsageStoreError, usageStoreErrorReasonFrom } from './reader';
import {
  queryWorkJournalBranchPeers,
  queryWorkJournalBranchPullRequests,
  queryWorkJournalDesktopSessions,
  queryWorkJournalServedSession,
} from './work-journal-session-store';
import {
  importClaudeDesktopSessions,
  importPullRequestObservations,
  initializeUsageStore,
  publishServedReportRevision,
  reconcileWorkBranches,
  updateUsageMachineLabel,
} from './writer';

const roots: string[] = [];
const MACHINE = 'journal-machine';
const NOW = new Date('2026-12-10T12:00:00.000Z');
const OWN = '0a1b2c3d-0000-4000-8000-000000000001';
const at = (hours: number) => canonicalInstantFromDate(new Date(NOW.getTime() + hours * 3_600_000));
const run = Effect.runPromise;

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const failureReason = async (effect: Effect.Effect<unknown, UsageStoreError>): Promise<string | undefined> => {
  const result = await run(Effect.result(effect));
  return result._tag === 'Failure' ? usageStoreErrorReasonFrom(result.failure) : undefined;
};

interface RowSpec {
  readonly branches?: readonly string[];
  readonly harnessKey?: 'claude' | 'codex';
  readonly host?: string;
  readonly hours?: number;
  readonly id: string;
  readonly parent?: string;
  readonly root?: string;
  readonly tokIn?: number;
}

const servedRow = (spec: RowSpec): SerializedRow => {
  const harnessKey = spec.harnessKey ?? 'claude';
  const date = at(spec.hours ?? -2);
  const tokIn = spec.tokIn ?? 10;
  return {
    activeDate: date,
    calls: 2,
    costActual: null,
    costApprox: 0.5,
    costKnown: true,
    date,
    durationMs: 1,
    endDate: date,
    freshTokens: tokIn + 5,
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
      rootSourceSessionId: spec.root ?? spec.parent ?? spec.id,
      sourcePath: '/fixture/repo',
      sourceSessionId: spec.id,
      ...(spec.branches === undefined
        ? {}
        : {
            vcs: {
              branches: spec.branches.map((name) => ({
                firstObservedAt: date,
                lastObservedAt: date,
                name,
                provenance: 'harness-recorded' as const,
                webUrl: null,
              })),
              headCommit: null,
              partial: false,
              pullRequests: [],
              repository: {
                host: spec.host ?? 'github-perso.com',
                ownerPath: 'Fixture/Repo',
                provenance: 'harness-recorded' as const,
                webUrl: null,
              },
            },
          }),
    },
    tokCr: 0,
    tokCw: 0,
    tokIn,
    tokOut: 5,
    tokenTotal: tokIn + 5,
    tools: 0,
    turns: 1,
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
  const root = await mkdtemp(path.join(tmpdir(), 'usage-store-work-journal-'));
  roots.push(root);
  const dbPath = path.join(root, 'usage.sqlite');
  await run(initializeUsageStore({ dbPath }));
  await run(updateUsageMachineLabel({ dbPath, machine: { id: MACHINE, label: 'Journal fixture' } }));
  return dbPath;
};

const publish = (dbPath: string, rows: readonly SerializedRow[]) =>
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
      revision: 'journal-revision',
      ttlMs: 300_000,
    }),
  );

const desktop = (spec: {
  readonly cli: string;
  readonly createdHours: number;
  readonly id: string;
  readonly prior?: readonly string[];
  readonly spawnedFrom?: string;
}): ClaudeDesktopSessionObservation => {
  const parsed = parseClaudeDesktopSessionObservation({
    accountDirectory: 'account',
    archived: false,
    branch: null,
    cliSessionId: spec.cli,
    completedTurns: 1,
    createdAt: at(spec.createdHours),
    cwd: '/fixture/repo',
    declaredPullRequests: [],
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
    priorCliSessionIds: [...(spec.prior ?? [])],
    resolvedSuggestions: {},
    sideSessionNotes: [],
    sourceBranch: null,
    spawnedFrom:
      spec.spawnedFrom === undefined
        ? null
        : { sessionId: spec.spawnedFrom, sideSession: null, taskId: null, title: 'Spawn title' },
    title: `Desktop ${spec.id}`,
    titleSource: 'auto',
    turnSummary: null,
    unsupportedReason: null,
    worktreePath: null,
    wrapUpDescription: null,
    writtenBranches: [],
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

const pullRequest = (spec: {
  readonly crossRepository?: boolean;
  readonly headRef: string;
  readonly hours: number;
  readonly number: number;
  readonly repository?: string;
}): PullRequestObservation => {
  const parsed = parsePullRequestObservation({
    baseRef: 'main',
    crossRepository: spec.crossRepository ?? false,
    headRef: spec.headRef,
    host: 'github.com',
    machineId: MACHINE,
    number: spec.number,
    observedAt: at(spec.hours),
    outcome: 'observed',
    repository: spec.repository ?? 'fixture/repo',
    state: 'OPEN',
    title: `PR ${spec.number}`,
  });
  if (parsed === null) {
    throw new Error(`fixture pull request ${spec.number} must satisfy the contract`);
  }
  return parsed;
};

describe('queryWorkJournalServedSession', () => {
  test('reads the own row and only the rows whose declared parent is the session', async () => {
    const dbPath = await createStore();
    await publish(dbPath, [
      servedRow({ id: OWN, tokIn: 100 }),
      servedRow({ id: 'agent-a', parent: OWN, tokIn: 7 }),
      servedRow({ id: 'agent-b', parent: OWN, tokIn: 9 }),
      // A grandchild belongs to the same campaign but is not a direct sub-agent.
      servedRow({ id: 'agent-c', parent: 'agent-a', root: OWN }),
      servedRow({ id: 'other-session' }),
    ]);

    const read = await run(
      queryWorkJournalServedSession({ cliSessionId: OWN, dbPath, machineId: MACHINE, subAgentLimit: 100 }),
    );

    expect(read.revision).toBe('journal-revision');
    expect(read.generatedAt).toBe(at(0));
    expect(read.own?.row.source?.sourceSessionId).toBe(OWN);
    expect(read.own?.row.tokIn).toBe(100);
    expect(typeof read.own?.rowId).toBe('string');
    expect(read.subAgentRows.map((row) => row.source?.sourceSessionId).sort()).toEqual(['agent-a', 'agent-b']);
    expect(read.subAgentCount).toBe(2);
    // Past the limit the rows are cut, never the count: a long session keeps its card.
    const cut = await run(
      queryWorkJournalServedSession({ cliSessionId: OWN, dbPath, machineId: MACHINE, subAgentLimit: 1 }),
    );
    expect(cut.subAgentRows).toHaveLength(1);
    expect(cut.subAgentCount).toBe(2);
    for (const subAgentLimit of [0, 1.5, 5001]) {
      expect(
        await failureReason(
          queryWorkJournalServedSession({ cliSessionId: OWN, dbPath, machineId: MACHINE, subAgentLimit }),
        ),
      ).toBe('invalid-input');
    }
  });

  test('answers an absent session and an absent revision without failing', async () => {
    const dbPath = await createStore();
    expect(
      await run(queryWorkJournalServedSession({ cliSessionId: OWN, dbPath, machineId: MACHINE, subAgentLimit: 100 })),
    ).toEqual({
      generatedAt: null,
      own: null,
      revision: null,
      subAgentCount: 0,
      subAgentRows: [],
    });
    await publish(dbPath, [servedRow({ id: 'other-session' })]);
    const read = await run(
      queryWorkJournalServedSession({ cliSessionId: OWN, dbPath, machineId: MACHINE, subAgentLimit: 100 }),
    );
    expect(read).toEqual({
      generatedAt: at(0),
      own: null,
      revision: 'journal-revision',
      subAgentCount: 0,
      subAgentRows: [],
    });
  });

  test('refuses an empty identity before reading', async () => {
    expect(
      await failureReason(
        queryWorkJournalServedSession({
          cliSessionId: ' ',
          dbPath: '/nonexistent',
          machineId: MACHINE,
          subAgentLimit: 100,
        }),
      ),
    ).toBe('invalid-input');
  });
});

describe('queryWorkJournalBranchPeers', () => {
  const seedPeers = async () => {
    const dbPath = await createStore();
    await publish(dbPath, [
      // The session itself records the branch through an SSH alias host.
      servedRow({ branches: ['feat/a', 'feat/b'], host: 'github-perso.com', id: OWN }),
      servedRow({ branches: ['feat/a'], harnessKey: 'codex', hours: -5, id: 'peer-1' }),
      servedRow({ branches: ['feat/a'], harnessKey: 'codex', hours: -4, id: 'peer-2' }),
      servedRow({ branches: ['feat/a'], hours: -3, id: 'peer-3' }),
      // A sub-agent of a peer records the branch too; it is no peer of its own.
      servedRow({ branches: ['feat/a'], hours: -3, id: 'agent-of-peer', parent: 'peer-3' }),
    ]);
    await run(
      reconcileWorkBranches({
        dbPath,
        hostAliases: { 'github-perso.com': 'github.com' },
        machineId: MACHINE,
        now: at(0),
      }),
    );
    return dbPath;
  };

  test('counts every other root session per branch and lists the most recent within the cap', async () => {
    const dbPath = await seedPeers();

    const peers = await run(
      queryWorkJournalBranchPeers({
        branchNames: ['feat/a', 'feat/b', 'feat/none'],
        cliSessionId: OWN,
        dbPath,
        machineId: MACHINE,
        perBranch: 2,
        repository: { host: 'github-perso.com', ownerPath: 'Fixture/Repo' },
      }),
    );

    expect(peers).toEqual([
      {
        name: 'feat/a',
        peerCount: 3,
        peers: [
          { harnessKey: 'claude', sessionId: 'peer-3', startedAt: at(-3), title: 'peer-3' },
          { harnessKey: 'codex', sessionId: 'peer-2', startedAt: at(-4), title: 'peer-2' },
        ],
      },
      { name: 'feat/b', peerCount: 0, peers: [] },
      { name: 'feat/none', peerCount: 0, peers: [] },
    ]);
  });

  test('reads nothing for no branch and refuses an out-of-bounds request', async () => {
    const dbPath = await seedPeers();
    const base = {
      cliSessionId: OWN,
      dbPath,
      machineId: MACHINE,
      repository: { host: 'github.com', ownerPath: 'Fixture/Repo' },
    };
    expect(await run(queryWorkJournalBranchPeers({ ...base, branchNames: [], perBranch: 2 }))).toEqual([]);
    expect(await failureReason(queryWorkJournalBranchPeers({ ...base, branchNames: ['feat/a'], perBranch: 0 }))).toBe(
      'invalid-input',
    );
  });
});

describe('queryWorkJournalBranchPullRequests', () => {
  test('finds same-repository pull requests by head branch, newest first, without forks', async () => {
    const dbPath = await createStore();
    await run(
      importPullRequestObservations({
        dbPath,
        observations: [
          pullRequest({ headRef: 'feat/a', hours: -5, number: 10 }),
          pullRequest({ headRef: 'feat/a', hours: -1, number: 10 }),
          pullRequest({ headRef: 'feat/b', hours: -2, number: 11, repository: 'Fixture/Repo' }),
          pullRequest({ headRef: 'feat/a', hours: -1, number: 12, repository: 'other/repo' }),
          pullRequest({ crossRepository: true, headRef: 'feat/a', hours: -1, number: 13 }),
          pullRequest({ headRef: 'feat/c', hours: -1, number: 14 }),
        ],
      }),
    );

    const found = await run(
      queryWorkJournalBranchPullRequests({
        dbPath,
        headRefs: ['feat/a', 'feat/b'],
        limit: 10,
        machineId: MACHINE,
        repository: 'fixture/REPO',
      }),
    );

    expect(found).toEqual([
      { host: 'github.com', number: 10, repository: 'fixture/repo' },
      { host: 'github.com', number: 11, repository: 'Fixture/Repo' },
    ]);
  });
});

describe('queryWorkJournalDesktopSessions', () => {
  test('finds the session by a prior CLI id, its origin and the sessions launched from it', async () => {
    const dbPath = await createStore();
    await importDesktop(dbPath, [
      desktop({ cli: 'cli-parent', createdHours: -10, id: 'local_parent' }),
      desktop({ cli: 'cli-current', createdHours: -8, id: 'local_own', prior: [OWN], spawnedFrom: 'local_parent' }),
      desktop({ cli: 'cli-c1', createdHours: -6, id: 'local_c1', spawnedFrom: 'local_own' }),
      desktop({ cli: 'cli-c2', createdHours: -4, id: 'local_c2', spawnedFrom: 'local_own' }),
      desktop({ cli: 'cli-c3', createdHours: -2, id: 'local_c3', spawnedFrom: 'local_own' }),
    ]);

    const read = await run(
      queryWorkJournalDesktopSessions({ cliSessionId: OWN, dbPath, launchedLimit: 2, machineId: MACHINE }),
    );

    expect(read.session?.desktopSessionId).toBe('local_own');
    expect(read.launchedFrom?.desktopSessionId).toBe('local_parent');
    expect(read.launched.map((session) => session.desktopSessionId)).toEqual(['local_c3', 'local_c2']);
    expect(read.launchedCount).toBe(3);
    expect(read.skipped).toBe(0);
    expect(read.sessionRefused).toBe(false);
  });

  test('prefers the current CLI id and answers an unknown session with nothing', async () => {
    const dbPath = await createStore();
    await importDesktop(dbPath, [
      desktop({ cli: 'cli-other', createdHours: -1, id: 'local_newer', prior: [OWN] }),
      desktop({ cli: OWN, createdHours: -9, id: 'local_current' }),
    ]);
    const read = await run(
      queryWorkJournalDesktopSessions({ cliSessionId: OWN, dbPath, launchedLimit: 2, machineId: MACHINE }),
    );
    expect(read.session?.desktopSessionId).toBe('local_current');
    expect(read.launchedFrom).toBeNull();

    const unknown = await run(
      queryWorkJournalDesktopSessions({ cliSessionId: 'cli-unknown', dbPath, launchedLimit: 2, machineId: MACHINE }),
    );
    expect(unknown).toEqual({
      launched: [],
      launchedCount: 0,
      launchedFrom: null,
      session: null,
      sessionRefused: false,
      skipped: 0,
    });
  });
});
