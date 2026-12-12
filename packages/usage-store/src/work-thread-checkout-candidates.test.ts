import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canonicalInstantFromDate } from '@ai-usage/report-core/canonical-instant';
import type { FocusedReportSupport } from '@ai-usage/report-core/focused-report-query';
import type { SerializedRow } from '@ai-usage/report-core/report-data';
import type { CheckoutStatusOutcome } from '@ai-usage/report-core/work-attention';
import {
  branchLinkKey,
  sessionLinkKey,
  type WorkThreadLinkInput,
  type WorkThreadTaskCommand,
} from '@ai-usage/report-core/work-thread';
import { Effect } from 'effect';
import type { UsageStoreError } from './errors';
import {
  queryWorkThreadById,
  queryWorkThreadCheckoutCandidates,
  queryWorkThreadCombineSuggestions,
  queryWorkThreadLinks,
} from './reader';
import type { QueryWorkThreadCheckoutCandidatesInput } from './work-thread-reads';
import {
  applyWorkThreadCommand,
  importCheckoutStatusObservations,
  initializeUsageStore,
  publishServedReportRevision,
  reconcileWorkBranches,
  updateUsageMachineLabel,
} from './writer';

const roots: string[] = [];
const MACHINE = 'candidate-machine';
const NOW = new Date('2026-11-20T12:00:00.000Z');
const REPO = '/fixture/repo';
const at = (hours: number) => canonicalInstantFromDate(new Date(NOW.getTime() + hours * 3_600_000));
const run = <Value>(effect: Effect.Effect<Value, UsageStoreError>): Promise<Value> => Effect.runPromise(effect);
const branch = (ref: string) => branchLinkKey({ host: 'git.fixture.test', repository: 'owner/repo', ref });

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const createStore = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'usage-store-checkout-candidates-'));
  roots.push(root);
  const dbPath = path.join(root, 'usage.sqlite');
  await run(initializeUsageStore({ dbPath }));
  await run(updateUsageMachineLabel({ dbPath, machine: { id: MACHINE, label: 'Candidate fixture' } }));
  return dbPath;
};

const command = async (dbPath: string, input: WorkThreadTaskCommand, hours = -48) => {
  const result = await run(applyWorkThreadCommand({ command: input, dbPath, machineId: MACHINE, now: at(hours) }));
  if (!result.ok) {
    throw new Error(result.failure);
  }
  return result;
};

const createThread = async (dbPath: string, title: string, links: readonly WorkThreadLinkInput[], hours = -48) =>
  (
    await command(
      dbPath,
      {
        commandId: randomUUID(),
        intent: 'change',
        links,
        objective: `Objective of ${title}`,
        op: 'create',
        projectLabel: 'repo',
        title,
      },
      hours,
    )
  ).threadId;

interface SessionShape {
  readonly branches?: readonly string[];
  readonly harness?: 'claude' | 'codex' | 'opencode';
  readonly hours?: number;
  readonly id: string;
  readonly origin?: SerializedRow['origin'];
  readonly sourcePath?: string;
}

/** A served row whose harness recorded `owner/repo` on a fixture forge and the given branches. */
const sessionRow = ({
  branches = [],
  harness = 'codex',
  hours = -2,
  id,
  origin = 'human',
  sourcePath = REPO,
}: SessionShape): SerializedRow => ({
  activeDate: at(hours + 1),
  calls: 1,
  costActual: null,
  costApprox: 0,
  costKnown: true,
  date: at(hours),
  durationMs: 1,
  endDate: at(hours + 1),
  freshTokens: 0,
  harness,
  lineDelta: null,
  linesAdded: null,
  linesDeleted: null,
  model: 'fixture',
  name: id,
  origin,
  project: 'repo',
  provider: 'fixture',
  sessionLabel: id,
  source: {
    harnessKey: harness,
    machineId: MACHINE,
    rootSourceSessionId: id,
    sourceSessionId: id,
    sourcePath,
    ...(harness === 'codex' ? { launchMode: 'interactive' as const } : {}),
    ...(harness === 'opencode'
      ? {}
      : {
          vcs: {
            branches: branches.map((name) => ({
              firstObservedAt: at(hours),
              lastObservedAt: at(hours),
              name,
              provenance: 'harness-recorded' as const,
              webUrl: null,
            })),
            headCommit: null,
            partial: false,
            pullRequests: [],
            repository: {
              host: 'git.fixture.test',
              ownerPath: 'owner/repo',
              provenance: 'harness-recorded' as const,
              webUrl: null,
            },
          },
        }),
  },
  tokCr: 0,
  tokCw: 0,
  tokIn: 0,
  tokOut: 0,
  tokenTotal: 0,
  tools: 0,
  turns: 1,
});

const support = (sessionCount: number): FocusedReportSupport => ({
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
    sessionCount,
    tools: 0,
    totalCost: 0,
    turns: 0,
    unpricedCount: 0,
  },
  filters: { limit: null, minTokens: 0, project: null, since: null, sort: 'date' },
  generatedAt: at(0),
  machineFreshness: {
    kind: 'available',
    machines: [{ id: MACHINE, label: 'Candidate fixture', lastSeenAt: at(0) }],
    observedAt: at(0),
    omittedMachines: 0,
    skippedRows: 0,
  },
  omittedRows: 0,
  timeZone: 'UTC',
});

/** Publishes the rows as the served revision, then builds the branch index as the engine does. */
const publishAndIndex = async (dbPath: string, sessions: readonly SessionShape[]) => {
  const rows = sessions.map(sessionRow);
  await run(
    publishServedReportRevision({
      assemble: () => ({
        configFingerprint: 'c'.repeat(64),
        generatedAt: at(0),
        projectAliases: [],
        projectGroupConfigs: [],
        rows: rows.map((row) => ({
          ...row,
          source: {
            ...row.source,
            harnessKey: row.source?.harnessKey ?? 'codex',
            machineLabel: 'Candidate fixture',
            sourceSessionId: row.source?.sourceSessionId ?? null,
          },
        })),
        sourceAuthorities: rows.map(() => 'local-observed'),
        support: support(rows.length),
      }),
      dbPath,
      now: NOW.getTime(),
      revision: `candidates-${randomUUID()}`,
      ttlMs: 300_000,
    }),
  );
  await run(reconcileWorkBranches({ dbPath, machineId: MACHINE, now: at(0) }));
};

const observe = async (
  dbPath: string,
  checkoutPath: string,
  observed: { readonly branch: string | null; readonly hours: number; readonly outcome?: CheckoutStatusOutcome },
) => {
  const outcome = observed.outcome ?? 'observed';
  const result = await run(
    importCheckoutStatusObservations({
      dbPath,
      observations: [
        {
          ahead: null,
          behind: null,
          branch: outcome === 'observed' ? observed.branch : null,
          checkoutPath,
          dirty: outcome === 'observed' ? false : null,
          headSha: null,
          lastCommitAt: null,
          machineId: MACHINE,
          modifiedCount: null,
          observedAt: at(observed.hours),
          outcome,
          stagedCount: null,
          untrackedCount: null,
          upstream: null,
        },
      ],
    }),
  );
  if (result.inserted !== 1) {
    throw new Error('the checkout observation fixture must be stored');
  }
};

const candidates = (dbPath: string, overrides: Partial<QueryWorkThreadCheckoutCandidatesInput> = {}) =>
  run(
    queryWorkThreadCheckoutCandidates({
      checkoutPaths: [REPO],
      dbPath,
      machineId: MACHINE,
      maxThreadEvidence: 3,
      maxThreadLinks: 20,
      maxThreads: 5,
      ...overrides,
    }),
  );

const sessionKey = (id: string, harness = 'codex') => sessionLinkKey({ harness, machineId: MACHINE, sessionId: id });

describe('queryWorkThreadCheckoutCandidates', () => {
  test('a Codex and a Claude session on one branch name the one thread holding it', async () => {
    const dbPath = await createStore();
    const threadId = await createThread(dbPath, 'Parser', [{ key: branch('feat/a'), kind: 'branch' }]);
    await publishAndIndex(dbPath, [
      { branches: ['feat/a'], id: 'codex-a', hours: -5 },
      { branches: ['feat/a'], harness: 'claude', id: 'claude-a', hours: -3 },
    ]);
    const result = await candidates(dbPath);
    expect(result.index.state).toBe('built');
    expect(result.index.builtAt).toBe(at(0));
    expect(result.resolutions).toEqual([
      {
        checkoutBranch: null,
        checkoutPath: REPO,
        narrowedByCheckoutBranch: false,
        omitted: 0,
        outcome: 'one-candidate',
        reason: null,
        suppliedBranch: null,
        threadIds: [threadId],
      },
    ]);
    expect(result.threadsOmitted).toBe(0);
    expect(result.threads).toHaveLength(1);
    expect(result.threads[0]?.thread).toMatchObject({
      followState: 'following',
      objective: 'Objective of Parser',
      threadId,
      title: 'Parser',
    });
    expect(result.threads[0]?.links.map((link) => [link.kind, link.key])).toEqual([['branch', branch('feat/a')]]);
    expect(result.threads[0]?.evidence).toEqual([
      { branchKey: branch('feat/a'), checkoutPath: REPO, latestSessionStartedAt: at(-3), sessionCount: 2 },
    ]);
  });

  test('the observed branch narrows to its thread; without it both are listed, open and recent first', async () => {
    const dbPath = await createStore();
    const first = await createThread(dbPath, 'First', [{ key: branch('feat/a'), kind: 'branch' }]);
    const second = await createThread(dbPath, 'Second', [{ key: branch('feat/b'), kind: 'branch' }]);
    await publishAndIndex(dbPath, [
      { branches: ['feat/a'], id: 'on-a', hours: -2 },
      { branches: ['feat/b'], id: 'on-b', hours: -10 },
    ]);
    const unnarrowed = await candidates(dbPath);
    expect(unnarrowed.resolutions[0]).toMatchObject({
      narrowedByCheckoutBranch: false,
      outcome: 'several-candidates',
      threadIds: [first, second],
    });
    expect(unnarrowed.threads.map(({ thread }) => thread.threadId)).toEqual([first, second]);

    await observe(dbPath, REPO, { branch: 'feat/a', hours: -1 });
    const narrowed = await candidates(dbPath);
    expect(narrowed.resolutions[0]).toMatchObject({
      checkoutBranch: { branch: 'feat/a', observedAt: at(-1), outcome: 'observed' },
      narrowedByCheckoutBranch: true,
      outcome: 'one-candidate',
      threadIds: [first],
    });
    expect(narrowed.threads.map(({ thread }) => thread.threadId)).toEqual([first]);

    // A supplied branch is used instead of the observation.
    const supplied = await candidates(dbPath, { branches: new Map([[REPO, 'feat/b']]) });
    expect(supplied.resolutions[0]).toMatchObject({
      checkoutBranch: { branch: 'feat/a' },
      narrowedByCheckoutBranch: true,
      suppliedBranch: 'feat/b',
      threadIds: [second],
    });
  });

  test('a branch no session recorded yields no candidate and never falls back to older branches', async () => {
    const dbPath = await createStore();
    await createThread(dbPath, 'First', [{ key: branch('feat/a'), kind: 'branch' }]);
    await publishAndIndex(dbPath, [{ branches: ['feat/a'], id: 'on-a' }]);
    await observe(dbPath, REPO, { branch: 'feat/c', hours: -1 });
    const observed = await candidates(dbPath);
    expect(observed.resolutions[0]).toMatchObject({
      narrowedByCheckoutBranch: true,
      outcome: 'no-candidate',
      reason: 'observed-branch-not-recorded',
      threadIds: [],
    });
    expect(observed.threads).toEqual([]);
    const supplied = await candidates(dbPath, { branches: new Map([[REPO, 'feat/d']]) });
    expect(supplied.resolutions[0]).toMatchObject({ outcome: 'no-candidate', reason: 'supplied-branch-not-recorded' });
  });

  test('a session inside the checkout counts, a sibling does not, and wildcard characters match only themselves', async () => {
    const dbPath = await createStore();
    const inside = await createThread(dbPath, 'Inside', [{ key: branch('feat/inside'), kind: 'branch' }]);
    const sibling = await createThread(dbPath, 'Sibling', [{ key: branch('feat/sibling'), kind: 'branch' }]);
    const wild = await createThread(dbPath, 'Wild', [{ key: branch('feat/wild'), kind: 'branch' }]);
    await publishAndIndex(dbPath, [
      { branches: ['feat/inside'], id: 'inside', sourcePath: `${REPO}/packages/x` },
      { branches: ['feat/sibling'], hours: -5, id: 'sibling', sourcePath: `${REPO}-other` },
      { branches: ['feat/wild'], id: 'wild', sourcePath: '/fixture/w%l_d' },
    ]);
    expect((await candidates(dbPath)).resolutions[0]?.threadIds).toEqual([inside]);
    expect((await candidates(dbPath, { checkoutPaths: [`${REPO}-other`] })).resolutions[0]?.threadIds).toEqual([
      sibling,
    ]);
    expect((await candidates(dbPath, { checkoutPaths: ['/fixture/w%l_d'] })).resolutions[0]?.threadIds).toEqual([wild]);
    expect((await candidates(dbPath, { checkoutPaths: ['/fixture/wxlyd'] })).resolutions[0]).toMatchObject({
      reason: 'no-branch-evidence',
    });
    // Several paths in one read: one resolution per path, in order.
    const both = await candidates(dbPath, { checkoutPaths: [REPO, `${REPO}-other`] });
    expect(both.resolutions.map(({ checkoutPath, threadIds }) => [checkoutPath, threadIds])).toEqual([
      [REPO, [inside]],
      [`${REPO}-other`, [sibling]],
    ]);
    expect(both.threads.map(({ evidence }) => evidence[0]?.checkoutPath)).toEqual([REPO, `${REPO}-other`]);
  });

  /** A kept task and a member that holds `feat/member`, combined on one ticket; `beforeCombine` runs on the member first. */
  const combinedTasks = async (beforeCombine?: (dbPath: string, member: string) => Promise<void>) => {
    const dbPath = await createStore();
    const ticket = 'jira:default/SHOP-7';
    const kept = await createThread(dbPath, 'Kept', [{ key: ticket, kind: 'jira-issue' }], -72);
    const member = await createThread(
      dbPath,
      'Member',
      [
        { key: ticket, kind: 'jira-issue' },
        { key: branch('feat/member'), kind: 'branch' },
      ],
      -60,
    );
    await beforeCombine?.(dbPath, member);
    const [suggestion] = (await run(queryWorkThreadCombineSuggestions({ dbPath, machineId: MACHINE }))).items;
    if (suggestion?.keptThreadId !== kept) {
      throw new Error('the oldest task must be the one kept');
    }
    await command(
      dbPath,
      {
        commandId: randomUUID(),
        op: 'combine',
        participants: (suggestion?.participants ?? []).map(({ thread }) => ({
          expectedRevision: thread.followRevision,
          threadId: thread.threadId,
        })),
        threadId: kept,
        ticketKey: ticket,
      },
      -24,
    );
    await publishAndIndex(dbPath, [{ branches: ['feat/member'], id: 'member-session' }]);
    return { dbPath, kept, member };
  };

  test('a combined member holding the branch is reported as its kept task, with the members links', async () => {
    const { dbPath, kept, member } = await combinedTasks();
    const result = await candidates(dbPath);
    expect(result.resolutions[0]?.threadIds).toEqual([kept]);
    expect(result.threads.map(({ thread }) => thread.threadId)).toEqual([kept]);
    const links = result.threads[0]?.links ?? [];
    // The shared ticket is listed once, the kept task's own copy winning, as the Work view merges it.
    expect(links.map((link) => [link.threadId, link.kind]).toSorted()).toEqual(
      [
        [kept, 'jira-issue'],
        [member, 'branch'],
      ].toSorted(),
    );
    // A duplicate never counts against the link bound: both distinct links fit a bound of two.
    expect((await candidates(dbPath, { maxThreadLinks: 2 })).threads[0]).toMatchObject({ linksOmitted: 0 });

    // The operator's veto on the kept task holds for the evidence its member's branch brings.
    await command(
      dbPath,
      { commandId: randomUUID(), key: sessionKey('member-session'), op: 'detach-session', threadId: kept },
      -1,
    );
    expect((await candidates(dbPath)).resolutions[0]).toMatchObject({
      outcome: 'no-candidate',
      reason: 'no-thread-holds-branch',
    });
  });

  test('a session veto recorded on a member before the combination applies to the kept task', async () => {
    const { dbPath } = await combinedTasks(async (store, member) => {
      await command(
        store,
        { commandId: randomUUID(), key: sessionKey('member-session'), op: 'detach-session', threadId: member },
        -50,
      );
    });
    expect((await candidates(dbPath)).resolutions[0]).toMatchObject({
      outcome: 'no-candidate',
      reason: 'no-thread-holds-branch',
    });
  });

  test('a detached branch link holds nothing', async () => {
    const dbPath = await createStore();
    const threadId = await createThread(dbPath, 'Detached', [{ key: branch('feat/a'), kind: 'branch' }]);
    const [link] = await run(queryWorkThreadLinks({ dbPath, threadIds: [threadId] }));
    await command(dbPath, { commandId: randomUUID(), linkId: link?.linkId ?? '', op: 'detach-link', threadId }, -30);
    await publishAndIndex(dbPath, [{ branches: ['feat/a'], id: 'on-a', hours: -60 }]);
    expect((await candidates(dbPath)).resolutions[0]).toMatchObject({
      outcome: 'no-candidate',
      reason: 'no-thread-holds-branch',
    });
  });

  test('the operator detaching the only session vetoes the thread until the session is linked again', async () => {
    const dbPath = await createStore();
    const threadId = await createThread(dbPath, 'Vetoed', [{ key: branch('feat/a'), kind: 'branch' }]);
    await publishAndIndex(dbPath, [{ branches: ['feat/a'], id: 'only' }]);
    expect((await candidates(dbPath)).resolutions[0]?.threadIds).toEqual([threadId]);
    await command(dbPath, { commandId: randomUUID(), key: sessionKey('only'), op: 'detach-session', threadId }, -1);
    expect((await candidates(dbPath)).resolutions[0]).toMatchObject({
      outcome: 'no-candidate',
      reason: 'no-thread-holds-branch',
    });
    await command(
      dbPath,
      { commandId: randomUUID(), key: sessionKey('only'), kind: 'session', op: 'link', threadId },
      -0.5,
    );
    expect((await candidates(dbPath)).resolutions[0]?.threadIds).toEqual([threadId]);
  });

  test('a later observation that read no branch does not narrow and is the one reported', async () => {
    const dbPath = await createStore();
    await createThread(dbPath, 'First', [{ key: branch('feat/a'), kind: 'branch' }]);
    await createThread(dbPath, 'Second', [{ key: branch('feat/b'), kind: 'branch' }]);
    await publishAndIndex(dbPath, [
      { branches: ['feat/a'], id: 'on-a' },
      { branches: ['feat/b'], id: 'on-b' },
    ]);
    await observe(dbPath, REPO, { branch: 'feat/b', hours: -3 });
    await observe(dbPath, REPO, { branch: null, hours: -1, outcome: 'missing' });
    expect((await candidates(dbPath)).resolutions[0]).toMatchObject({
      checkoutBranch: { branch: null, observedAt: at(-1), outcome: 'missing' },
      narrowedByCheckoutBranch: false,
      outcome: 'several-candidates',
    });
  });

  test('OpenCode records no branch, and delegated or review sessions are no evidence', async () => {
    const dbPath = await createStore();
    await createThread(dbPath, 'Held', [{ key: branch('feat/a'), kind: 'branch' }]);
    await publishAndIndex(dbPath, [{ harness: 'opencode', id: 'opencode-only' }]);
    expect((await candidates(dbPath)).resolutions[0]).toMatchObject({ reason: 'no-branch-evidence' });

    await publishAndIndex(dbPath, [
      { branches: ['feat/a'], harness: 'claude', id: 'subagent', origin: 'subagent' },
      { branches: ['feat/a'], id: 'review', origin: 'classifier' },
    ]);
    expect((await candidates(dbPath)).resolutions[0]).toMatchObject({
      outcome: 'no-candidate',
      reason: 'no-branch-evidence',
    });
  });

  test('a Done thread holding the branch is listed as Done, after open ones', async () => {
    const dbPath = await createStore();
    const done = await createThread(dbPath, 'Done task', [{ key: branch('feat/done'), kind: 'branch' }]);
    const open = await createThread(dbPath, 'Open task', [{ key: branch('feat/open'), kind: 'branch' }]);
    const thread = await run(queryWorkThreadById({ dbPath, threadId: done }));
    await command(
      dbPath,
      {
        acknowledgedRemainders: [],
        commandId: randomUUID(),
        expectedRevision: thread?.followRevision ?? 0,
        op: 'set-follow-state',
        reason: null,
        threadId: done,
        to: 'done',
        waitingFor: null,
        waitingOn: null,
      },
      -12,
    );
    await publishAndIndex(dbPath, [
      { branches: ['feat/done'], id: 'recent', hours: -1 },
      { branches: ['feat/open'], id: 'older', hours: -20 },
    ]);
    const result = await candidates(dbPath);
    expect(result.resolutions[0]?.threadIds).toEqual([open, done]);
    expect(result.threads[1]?.thread).toMatchObject({ followState: 'done', threadId: done });
    expect(result.threads[1]?.thread.doneAt).not.toBeNull();
  });

  test('without a built branch index no path has a candidate', async () => {
    const dbPath = await createStore();
    await createThread(dbPath, 'Held', [{ key: branch('feat/a'), kind: 'branch' }]);
    const result = await candidates(dbPath, { checkoutPaths: [REPO, '/fixture/other'] });
    expect(result.index).toEqual({ builtAt: null, state: 'not-built' });
    expect(result.resolutions.map(({ outcome, reason }) => [outcome, reason])).toEqual([
      ['no-candidate', 'no-branch-evidence'],
      ['no-candidate', 'no-branch-evidence'],
    ]);
  });

  test('without a published local machine every path says the machine is unknown, not that no branch was recorded', async () => {
    const dbPath = await createStore();
    await createThread(dbPath, 'Held', [{ key: branch('feat/a'), kind: 'branch' }]);
    await publishAndIndex(dbPath, [{ branches: ['feat/a'], id: 'held-session' }]);
    const result = await candidates(dbPath, { checkoutPaths: [REPO, '/fixture/other'], machineId: null });
    expect(result.resolutions.map(({ outcome, reason }) => [outcome, reason])).toEqual([
      ['no-candidate', 'local-machine-unknown'],
      ['no-candidate', 'local-machine-unknown'],
    ]);
    expect(result.threads).toEqual([]);
  });

  test('counts exactly what the thread, link and evidence bounds leave out', async () => {
    const dbPath = await createStore();
    const refs = ['feat/0', 'feat/1', 'feat/2', 'feat/3'];
    const many = await createThread(
      dbPath,
      'Many links',
      refs.map((ref) => ({ key: branch(ref), kind: 'branch' as const })),
    );
    const otherX = await createThread(dbPath, 'Other x', [{ key: branch('other/x'), kind: 'branch' }]);
    await createThread(dbPath, 'Other y', [{ key: branch('other/y'), kind: 'branch' }]);
    await publishAndIndex(dbPath, [
      ...refs.map((ref, index) => ({ branches: [ref], id: `many-${String(index)}`, hours: -1 - index })),
      { branches: ['other/x'], id: 'other-x', hours: -30 },
      { branches: ['other/y'], id: 'other-y', hours: -40 },
    ]);
    const result = await candidates(dbPath, { maxThreadEvidence: 2, maxThreadLinks: 3, maxThreads: 2 });
    expect(result.resolutions[0]).toMatchObject({ omitted: 1, outcome: 'several-candidates' });
    expect(result.resolutions[0]?.threadIds).toEqual([many, otherX]);
    expect(result.threadsOmitted).toBe(1);
    expect(result.threads).toHaveLength(2);
    expect(result.threads[0]).toMatchObject({ evidenceOmitted: 2, linksOmitted: 1 });
    expect(result.threads[0]?.links).toHaveLength(3);
    expect(result.threads[0]?.evidence.map(({ branchKey }) => branchKey)).toEqual([branch('feat/0'), branch('feat/1')]);
  });

  test('refuses an unbounded, relative, repeated or zero-bounded scope and an invalid branch as invalid input', async () => {
    const dbPath = await createStore();
    for (const overrides of [
      { checkoutPaths: Array.from({ length: 11 }, (_value, index) => `/fixture/${String(index)}`) },
      { checkoutPaths: [] },
      { checkoutPaths: ['fixture/relative'] },
      { checkoutPaths: [REPO, REPO] },
      { maxThreads: 0 },
      { maxThreadLinks: 1.5 },
      { maxThreadEvidence: -1 },
      { branches: new Map([[REPO, 'bad..ref']]) },
      { branches: new Map([['/fixture/not-in-scope', 'feat/a']]) },
    ] satisfies Partial<QueryWorkThreadCheckoutCandidatesInput>[]) {
      const result = await Effect.runPromise(
        Effect.result(
          queryWorkThreadCheckoutCandidates({
            checkoutPaths: [REPO],
            dbPath,
            machineId: MACHINE,
            maxThreadEvidence: 3,
            maxThreadLinks: 20,
            maxThreads: 5,
            ...overrides,
          }),
        ),
      );
      expect(result._tag).toBe('Failure');
      if (result._tag === 'Failure') {
        expect(result.failure.reason).toBe('invalid-input');
      }
    }
  });
});
