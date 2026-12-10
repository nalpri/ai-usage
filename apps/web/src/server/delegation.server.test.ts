import { beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { LocalRoutingDeclarations } from '@ai-usage/local-machine/routing-config';
import type { DelegationJob } from '@ai-usage/report-core/delegation-contracts';
import { DEFAULT_DELEGATION_CONFIG } from '@ai-usage/report-core/delegation-policy';
import { DELEGATION_BOUNDS } from '@ai-usage/report-core/delegation-vocabulary';
import type { UsageEngineCommandCompletion, UsageEngineCommandId } from '@ai-usage/usage-engine-control';
import { UsageStoreError } from '@ai-usage/usage-store/reader';
import { DELEGATION_WEB_BOUNDS, parseDelegationJobView } from '@ai-usage/web-contract/delegation';
import {
  cancelDelegationForServer,
  createDelegationServerReaders,
  type DelegationDeclarationsRead,
  type DelegationServerReaders,
  declarationsFromRouting,
  type ExecuteDelegationCommand,
  getDelegationJobForServer,
  getDelegationSettingsForServer,
  listDelegationJobsForServer,
  recordDelegationAcceptanceForServer,
  STORE_NOT_UPGRADED_MESSAGE,
  saveDelegationSettingsForServer,
  simulateDelegationForServer,
} from './delegation.server';
import {
  E2E_DELEGATION_JOB_IDS,
  E2E_DELEGATION_SESSION_ROW_ID,
  resetE2EDelegationFixture,
} from './delegation-e2e-fixture.server';

const NOW = new Date('2026-10-25T10:00:00.000Z');
const JOB_ID = '0f2c2b0e-6b1a-4c3e-9f1d-2a7b8c9d0e1f';
const MACHINE = 'machine-a';
const CLAUDE_ROUTE = 'declared:["machine-a","claude-code","personal"]';

const declared: DelegationDeclarationsRead = {
  configPath: '/home/operator/.config/ai-usage/config.json',
  delegation: {
    config: {
      ...DEFAULT_DELEGATION_CONFIG,
      models: [
        {
          alias: 'opus',
          declaredAt: '2026-10-20T08:00:00.000Z',
          discouragedFor: [],
          harnesses: ['claude-code'],
          id: 'claude-opus',
          nativeId: 'claude-opus-4-1',
          note: null,
          provider: 'anthropic',
          recommendedFor: ['correctness'],
          resolvedVersion: null,
        },
      ],
      routes: [{ accountScope: 'personal', context: 'personal', harness: 'claude-code', label: 'Claude personal' }],
    },
    issues: [{ path: 'delegation.rules[0]', reason: 'must be an object' }],
  },
  executors: {
    declarations: [
      {
        accountScope: 'personal',
        authorization: 'allowed',
        capabilities: ['read-only-review'],
        declaredAt: '2026-10-20T08:00:00.000Z',
        effort: 'high',
        harness: 'claude-code',
        machineId: MACHINE,
        model: 'claude-opus-4-1',
        quality: 'review-capable',
        subscription: 'verified',
        targets: [{ kind: 'any-local-session' }],
      },
    ],
    issues: [],
  },
  githubAccounts: [{ ghUser: 'operator', owner: 'acme' }],
  machineId: MACHINE,
  reviewTargets: { issues: [], targets: [{ checkoutPath: '/home/operator/src', label: null }] },
  revisions: { catalogRevision: 'c'.repeat(16), policyRevision: 'p'.repeat(16) },
};

const job: DelegationJob = {
  accountScope: 'personal',
  action: 'read-only-review',
  attemptNumber: 1,
  cancelRequestedAt: null,
  checkoutPath: '/home/operator/src/ai-usage',
  context: 'personal',
  effort: 'high',
  endedAt: '2026-10-25T09:05:00.000Z',
  executedScope: null,
  executorHarness: 'claude-code',
  exitCode: 0,
  failureReason: null,
  guarantee: null,
  harnessVersion: '2.1.306',
  idempotencyKey: 'k'.repeat(16),
  jobId: JOB_ID,
  launchMarker: null,
  machineId: MACHINE,
  modelRequested: 'claude-opus-4-1',
  modelResolved: 'claude-opus-4-1-20260901',
  nativeSessionId: null,
  pid: null,
  poolId: CLAUDE_ROUTE,
  qualification: null,
  qualificationId: null,
  refusalReason: null,
  releasedAt: null,
  releaseEvidence: null,
  request: {
    action: 'read-only-review',
    checkout: { path: '/home/operator/src/ai-usage' },
    constraints: [],
    criteria: [],
    objective: 'Review it.',
    schemaVersion: 1,
    scope: { commit: 'HEAD', kind: 'commit' },
    taskCategory: 'correctness',
  },
  requestDigest: 'a'.repeat(64),
  requestedAt: '2026-10-25T09:00:00.000Z',
  result: { excerpt: 'Looks fine.', kind: 'unstructured', review: null },
  retryOf: null,
  routeId: CLAUDE_ROUTE,
  scope: null,
  selection: null,
  startedAt: '2026-10-25T09:00:02.000Z',
  state: 'finished',
  taskCategory: 'correctness',
  traceVersion: 1,
  updatedAt: '2026-10-25T09:05:00.000Z',
  usage: null,
};

/** The tally of the one fixture job, as the store would count it. */
const observedRow = {
  harness: 'claude-code',
  jobs: 1,
  lastSeenAt: '2026-10-25T09:00:00.000Z',
  modelRequested: 'claude-opus-4-1',
  modelResolved: 'claude-opus-4-1-20260901',
} as const;

const readers = (overrides: Partial<DelegationServerReaders> = {}): DelegationServerReaders => ({
  now: () => NOW,
  readCatalogTally: (entries) =>
    Promise.resolve(
      entries.map((entry) =>
        entry.nativeId === observedRow.modelRequested
          ? { jobs: 1, lastSeenAt: observedRow.lastSeenAt, modelResolved: observedRow.modelResolved }
          : null,
      ),
    ),
  readDeclarations: () => Promise.resolve(declared),
  readJob: () => Promise.resolve({ evaluations: [], job, kind: 'ok', skipped: 0 }),
  readJobs: () => Promise.resolve({ evaluations: [], jobs: [job], kind: 'ok', skipped: 1, truncated: false }),
  readModelTally: () => Promise.resolve({ omitted: 0, rows: [observedRow], skipped: 0 }),
  readObservations: () =>
    Promise.resolve([
      {
        authEvidence: 'claude auth status exit 0 loggedIn=true',
        authMethod: 'claude.ai',
        authState: 'logged-in',
        binaryPath: '/usr/bin/claude',
        harness: 'claude-code',
        machineId: MACHINE,
        observedAt: '2026-10-25T09:58:00.000Z',
        outcome: 'observed',
        version: '2.1.306',
      },
    ]),
  readQuota: () => Promise.resolve([]),
  resolveSessionRows: () => Promise.resolve(new Map()),
  ...overrides,
});

/** A job whose view only fits the byte bound once its findings are cut: the near-limit case. */
const heavyJob = (jobId: string): DelegationJob => ({
  ...job,
  jobId,
  result: {
    excerpt: null,
    kind: 'review',
    review: {
      checks: [],
      coverage: { notReviewed: [], reviewed: 'x' },
      findings: Array.from({ length: 50 }, (_entry, finding) => ({
        detail: `${finding} ${'d'.repeat(1990)}`,
        evidence: Array.from({ length: 8 }, (_line, line) => ({ line: line + 1, path: `src/${'p'.repeat(400)}` })),
        severity: 'minor' as const,
        title: `Finding ${finding}`,
      })),
      limits: [],
      summary: 'Heavy.',
    },
  },
});

const completion = (command: UsageEngineCommandCompletion['command'], output: unknown): UsageEngineCommandCompletion =>
  ({
    command,
    commandId: 'c'.repeat(36) as UsageEngineCommandId,
    completedAt: NOW.toISOString(),
    output,
    state: 'succeeded',
  }) as UsageEngineCommandCompletion;

const recording = (answer: UsageEngineCommandCompletion) => {
  const commands: unknown[] = [];
  const execute: ExecuteDelegationCommand = (command) => {
    commands.push(command);
    return Promise.resolve(answer);
  };
  return { commands, execute };
};

describe('delegation server: modes', () => {
  beforeEach(() => resetE2EDelegationFixture());

  test('demo exposes nothing', async () => {
    const demo = { mode: 'demo' } as const;
    const never: ExecuteDelegationCommand = () => Promise.reject(new Error('must not run'));
    for (const outcome of await Promise.all([
      getDelegationSettingsForServer(demo),
      listDelegationJobsForServer({}, demo),
      getDelegationJobForServer({ jobId: JOB_ID }, demo),
      saveDelegationSettingsForServer({ delegation: {}, expectedRevision: 'x' }, never, demo),
      simulateDelegationForServer(
        { checkoutPath: '/x', scope: { commit: 'HEAD', kind: 'commit' }, taskCategory: 'tests' },
        never,
        demo,
      ),
      cancelDelegationForServer({ jobId: JOB_ID }, never, demo),
      recordDelegationAcceptanceForServer({ jobId: JOB_ID, verdict: 'accepted' }, never, demo),
    ])) {
      expect(outcome).toEqual({ kind: 'forbidden-demo', message: 'Delegation is not available in the demo.' });
    }
  });

  test('an aborted request is thrown before the demo refusal, in every operation', async () => {
    const controller = new AbortController();
    controller.abort();
    const aborted = { mode: 'demo', signal: controller.signal } as const;
    const never: ExecuteDelegationCommand = () => Promise.reject(new Error('must not run'));
    const operations: readonly (() => Promise<unknown>)[] = [
      () => getDelegationSettingsForServer(aborted),
      () => listDelegationJobsForServer({}, aborted),
      () => getDelegationJobForServer({ jobId: JOB_ID }, aborted),
      () => saveDelegationSettingsForServer({ delegation: {}, expectedRevision: 'x' }, never, aborted),
      () =>
        simulateDelegationForServer(
          { checkoutPath: '/x', scope: { commit: 'HEAD', kind: 'commit' }, taskCategory: 'tests' },
          never,
          aborted,
        ),
      () => cancelDelegationForServer({ jobId: JOB_ID }, never, aborted),
      () => recordDelegationAcceptanceForServer({ jobId: JOB_ID, verdict: 'accepted' }, never, aborted),
    ];
    for (const operation of operations) {
      await expect(operation()).rejects.toMatchObject({ name: 'AbortError' });
    }
  });

  test('e2e answers the fixture for reads, save and simulation, and refuses commands', async () => {
    const e2e = { mode: 'e2e' } as const;
    const settings = await getDelegationSettingsForServer(e2e);
    if (settings.kind !== 'ok') {
      throw new Error(`settings: ${settings.kind}`);
    }
    expect(settings.data.routes.map((route) => [route.harness, route.label, route.context])).toEqual([
      ['claude-code', 'Claude · personal', 'personal'],
      ['codex', 'Codex · work', 'professional'],
    ]);
    expect(settings.data.harnesses.map((entry) => [entry.harness, entry.executor])).toEqual([
      ['claude-code', 'supported'],
      ['codex', 'supported'],
      ['opencode', 'not-supported'],
      ['cursor', 'not-supported'],
    ]);
    expect(settings.data.observedModels).toEqual([
      {
        harness: 'claude-code',
        jobs: 1,
        lastSeenAt: '2026-10-25T09:20:00.000Z',
        modelRequested: 'claude-opus-4-1',
        modelResolved: 'claude-opus-4-1-20260901',
      },
      {
        harness: 'claude-code',
        jobs: 1,
        lastSeenAt: '2026-10-25T09:35:00.000Z',
        modelRequested: 'claude-opus-4-1',
        modelResolved: null,
      },
    ]);
    expect(settings.data.omittedObservedModels).toBe(0);

    const jobs = await listDelegationJobsForServer({}, e2e);
    if (jobs.kind !== 'ok') {
      throw new Error(`jobs: ${jobs.kind}`);
    }
    expect(jobs.data.jobs.map((view) => [view.state, view.status.executed, view.status.verified])).toEqual([
      ['finished', 'succeeded', 'not-verified'],
      ['refused', 'not-run', 'not-verified'],
      ['lost', 'unknown', 'not-verified'],
    ]);
    // The finished job's worker session is served; the lost job's worker session is not in the report.
    expect(jobs.data.jobs.map((view) => [view.nativeSessionId, view.nativeSessionRowId])).toEqual([
      ['fixture-native-session-1', E2E_DELEGATION_SESSION_ROW_ID],
      [null, null],
      ['fixture-native-session-2', null],
    ]);
    const finished = jobs.data.jobs[0];
    expect(finished?.result?.findings).toHaveLength(2);
    expect(finished?.evaluations.automatedChecks).toHaveLength(1);
    expect(finished?.qualification?.excludedRoutes.map((route) => route.blockers)).toEqual([['forbidden-by-rule']]);
    expect(jobs.data.jobs[2]?.reservation.held).toBe(true);
    const live = await listDelegationJobsForServer({ liveOnly: true }, e2e);
    expect(live).toEqual({ data: { jobs: [], omitted: 0, skipped: 0 }, kind: 'ok' });

    const one = await getDelegationJobForServer({ jobId: E2E_DELEGATION_JOB_IDS.refused }, e2e);
    expect(one.kind === 'ok' && one.data.refusal?.reason).toBe('no-admissible-route');
    expect(await getDelegationJobForServer({ jobId: JOB_ID }, e2e)).toEqual({
      kind: 'not-found',
      message: 'No delegation job has this id.',
    });

    const never: ExecuteDelegationCommand = () => Promise.reject(new Error('must not run'));
    const simulation = await simulateDelegationForServer(
      {
        checkoutPath: '/fixture/src/fixture-app',
        scope: { commit: 'HEAD', kind: 'commit' },
        taskCategory: 'security',
      },
      never,
      e2e,
    );
    if (simulation.kind !== 'ok') {
      throw new Error(`simulation: ${simulation.kind}`);
    }
    expect(simulation.data.purpose).toBe('simulation');
    expect(simulation.data.outcome).toBe('routes-available');
    expect(simulation.data.routes.map((route) => [route.harness, route.admissible, route.blockers])).toEqual([
      ['claude-code', true, []],
      ['codex', false, ['forbidden-by-rule']],
    ]);

    const conflict = await saveDelegationSettingsForServer({ delegation: {}, expectedRevision: 'stale' }, never, e2e);
    expect(conflict).toMatchObject({ kind: 'conflict', revision: settings.data.revision });
    const invalid = await saveDelegationSettingsForServer(
      {
        delegation: { rules: [{ effect: 'forbid', id: 'Not A Slug', match: {} }] },
        expectedRevision: settings.data.revision,
      },
      never,
      e2e,
    );
    expect(invalid).toMatchObject({ kind: 'invalid-input', reason: 'invalid-configuration' });
    expect(invalid.kind === 'invalid-input' && invalid.issues.length).toBeGreaterThan(0);
    const written = await saveDelegationSettingsForServer(
      { delegation: { defaults: { reservePercent: 30 } }, expectedRevision: settings.data.revision },
      never,
      e2e,
    );
    expect(written).toMatchObject({ data: { issues: [], result: 'written' }, kind: 'ok' });
    expect(written.kind === 'ok' && written.data.revision).not.toBe(settings.data.revision);
    const after = await getDelegationSettingsForServer(e2e);
    expect(after.kind === 'ok' && after.data.delegation.config.defaults.reservePercent).toBe(30);
    expect(after.kind === 'ok' && after.data.revision).toBe(written.kind === 'ok' ? written.data.revision : '');

    expect(await cancelDelegationForServer({ jobId: JOB_ID }, never, e2e)).toMatchObject({
      kind: 'unavailable',
      reason: 'not-available-in-runtime',
    });
    expect(await recordDelegationAcceptanceForServer({ jobId: JOB_ID, verdict: 'accepted' }, never, e2e)).toMatchObject(
      { kind: 'unavailable', reason: 'not-available-in-runtime' },
    );
  });
});

describe('delegation server: live reads', () => {
  test('assembles the settings from the declarations, observations, quota and jobs', async () => {
    const outcome = await getDelegationSettingsForServer({ mode: 'live', readers: readers() });
    if (outcome.kind !== 'ok') {
      throw new Error(`settings: ${outcome.kind}`);
    }
    const view = outcome.data;
    expect(view.configPath).toBe('/home/operator/.config/ai-usage/config.json');
    expect(view.revision).toBe('p'.repeat(16));
    expect(view.catalogRevision).toBe('c'.repeat(16));
    expect(view.delegation.issues).toEqual([{ path: 'delegation.rules[0]', reason: 'must be an object' }]);
    expect(view.githubAccounts).toEqual([{ ghUser: 'operator', owner: 'acme' }]);
    expect(view.routes).toHaveLength(1);
    expect(view.routes[0]).toMatchObject({
      accountScope: 'personal',
      availability: { authMethod: 'claude.ai', authState: 'logged-in', provenance: 'observed-now', state: 'available' },
      context: 'personal',
      harness: 'claude-code',
      label: 'Claude personal',
      lastCheckedAt: '2026-10-25T09:58:00.000Z',
      model: 'claude-opus-4-1',
      poolId: CLAUDE_ROUTE,
      provider: 'anthropic',
      quota: { observedAt: null, provenance: 'unknown', windows: [] },
      routeId: CLAUDE_ROUTE,
      subscription: 'verified',
    });
    expect(view.routes[0]?.missing.join(' ')).toContain('quota');
    expect(view.models).toHaveLength(1);
    expect(view.models[0]?.entry.nativeId).toBe('claude-opus-4-1');
    expect(view.models[0]?.observed).toEqual({
      jobs: 1,
      lastSeenAt: '2026-10-25T09:00:00.000Z',
      modelResolved: 'claude-opus-4-1-20260901',
    });
    expect(view.observedModels).toEqual([
      {
        harness: 'claude-code',
        jobs: 1,
        lastSeenAt: '2026-10-25T09:00:00.000Z',
        modelRequested: 'claude-opus-4-1',
        modelResolved: 'claude-opus-4-1-20260901',
      },
    ]);
    expect(view.omittedObservedModels).toBe(0);
  });

  test('counts every observed model group it does not list: past the store bound, skipped, past the web bound', async () => {
    const tallyOf = (count: number) =>
      Array.from({ length: count }, (_entry, index) => ({
        ...observedRow,
        modelRequested: `model-${String(index).padStart(3, '0')}`,
      }));
    const settingsWith = async (tally: Awaited<ReturnType<DelegationServerReaders['readModelTally']>>) => {
      const outcome = await getDelegationSettingsForServer({
        mode: 'live',
        readers: readers({ readModelTally: () => Promise.resolve(tally) }),
      });
      if (outcome.kind !== 'ok') {
        throw new Error(`settings: ${outcome.kind}`);
      }
      return outcome.data;
    };

    const crowded = await settingsWith({ omitted: 3, rows: tallyOf(60), skipped: 2 });
    expect(crowded.observedModels).toHaveLength(DELEGATION_WEB_BOUNDS.maxListLimit);
    expect(crowded.observedModels.at(-1)?.modelRequested).toBe('model-049');
    // 10 rows past the web bound of 50, 3 groups past the store bound, 2 groups with an unknown harness.
    expect(crowded.omittedObservedModels).toBe(15);

    const few = await settingsWith({ omitted: 0, rows: tallyOf(4), skipped: 0 });
    expect(few.observedModels).toHaveLength(4);
    expect(few.omittedObservedModels).toBe(0);

    const allSkipped = await settingsWith({ omitted: 0, rows: [], skipped: 2 });
    expect(allSkipped.observedModels).toEqual([]);
    expect(allSkipped.omittedObservedModels).toBe(2);
  });

  test('a Codex route is billed to the openai provider', async () => {
    const [claudeDeclaration] = declared.executors.declarations;
    if (claudeDeclaration === undefined) {
      throw new Error('fixture: one executor declaration');
    }
    const withCodex: DelegationDeclarationsRead = {
      ...declared,
      executors: {
        ...declared.executors,
        declarations: [
          ...declared.executors.declarations,
          { ...claudeDeclaration, accountScope: 'work', harness: 'codex', model: 'gpt-5.3-codex' },
        ],
      },
    };
    const outcome = await getDelegationSettingsForServer({
      mode: 'live',
      readers: readers({ readDeclarations: () => Promise.resolve(withCodex) }),
    });
    if (outcome.kind !== 'ok') {
      throw new Error(`settings: ${outcome.kind}`);
    }
    const codexRoute = outcome.data.routes.find((route) => route.harness === 'codex');
    expect(codexRoute).toMatchObject({ accountScope: 'work', harness: 'codex', provider: 'openai' });
    expect(outcome.data.routes.find((route) => route.harness === 'claude-code')?.provider).toBe('anthropic');
  });

  test('counts observed models over every job from the tallies, not from a window of the newest jobs', async () => {
    const entries: unknown[] = [];
    const outcome = await getDelegationSettingsForServer({
      mode: 'live',
      readers: readers({
        readCatalogTally: (asked) => {
          entries.push(asked);
          return Promise.resolve([
            { jobs: 60, lastSeenAt: '2026-10-25T09:59:00.000Z', modelResolved: 'claude-opus-4-1-20260901' },
          ]);
        },
        // The newest-jobs list is not read for the settings: a list read of 50 cannot count 60.
        readJobs: () => Promise.reject(new Error('the settings view must not read the job list')),
        readModelTally: () =>
          Promise.resolve({
            omitted: 0,
            rows: [{ ...observedRow, jobs: 60, lastSeenAt: '2026-10-25T09:59:00.000Z' }],
            skipped: 0,
          }),
      }),
    });
    if (outcome.kind !== 'ok') {
      throw new Error(`settings: ${outcome.kind}`);
    }
    expect(outcome.data.observedModels[0]?.jobs).toBe(60);
    expect(outcome.data.models[0]?.observed?.jobs).toBe(60);
    // The catalog tally is asked for each declared model, by native id, alias and harnesses.
    expect(entries).toEqual([[{ alias: 'opus', harnesses: ['claude-code'], nativeId: 'claude-opus-4-1' }]]);
  });

  test('a missing store counts nothing; any other tally failure fails the settings read, classified', async () => {
    const storeFailure = (reason: 'busy' | 'schema-too-old' | 'store-missing') =>
      new UsageStoreError({ message: 'unreadable at /private/x', operation: 'queryDelegationModelTally', reason });
    // The live readers map a missing store to empty tallies; the settings view then shows no observed model.
    const empty = await getDelegationSettingsForServer({
      mode: 'live',
      readers: readers({
        readCatalogTally: (entries) => Promise.resolve(entries.map(() => null)),
        readModelTally: () => Promise.resolve({ omitted: 0, rows: [], skipped: 0 }),
      }),
    });
    expect(empty).toMatchObject({
      data: { models: [{ observed: null }], observedModels: [], omittedObservedModels: 0 },
      kind: 'ok',
    });
    const busy = await getDelegationSettingsForServer({
      mode: 'live',
      readers: readers({ readModelTally: () => Promise.reject(storeFailure('busy')) }),
    });
    expect(busy).toMatchObject({ kind: 'unavailable', reason: 'usage-store-unavailable' });
    expect(JSON.stringify(busy)).not.toContain('/private/x');
    expect(
      await getDelegationSettingsForServer({
        mode: 'live',
        readers: readers({ readCatalogTally: () => Promise.reject(storeFailure('schema-too-old')) }),
      }),
    ).toEqual({ kind: 'incompatible-store', message: STORE_NOT_UPGRADED_MESSAGE });
  });

  test('the store readers answer a missing store with empty tallies and no session row, never a failure', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'delegation-server-readers-'));
    try {
      const live = createDelegationServerReaders({
        configCwd: root,
        databasePath: path.join(root, 'absent', 'usage-store.sqlite'),
        homeDirectory: root,
        inboxDirectory: path.join(root, 'inbox'),
        rendezvousPath: path.join(root, 'rendezvous.json'),
        stateDirectory: root,
      });
      expect(await live.readModelTally()).toEqual({ omitted: 0, rows: [], skipped: 0 });
      expect(await live.readCatalogTally([{ alias: null, harnesses: ['codex'], nativeId: 'gpt-5.3-codex' }])).toEqual([
        null,
      ]);
      expect(
        await live.resolveSessionRows({ harnessKey: 'codex', machineId: MACHINE, sourceSessionIds: ['thread-1'] }),
      ).toEqual(new Map());
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  test('projects the jobs and classifies store failures', async () => {
    const listed = await listDelegationJobsForServer({ limit: 5 }, { mode: 'live', readers: readers() });
    if (listed.kind !== 'ok') {
      throw new Error(`jobs: ${listed.kind}`);
    }
    expect(listed.data.skipped).toBe(1);
    expect(listed.data.omitted).toBe(0);
    expect(listed.data.jobs[0]).toMatchObject({
      jobId: JOB_ID,
      route: { modelRequested: 'claude-opus-4-1', modelResolved: 'claude-opus-4-1-20260901' },
      status: { accepted: 'pending', executed: 'succeeded', verified: 'not-verified' },
    });

    // Twenty jobs at the view bound do not fit one answer: the newest are kept, the trailing ones are counted.
    const heavy: DelegationJob[] = Array.from({ length: 20 }, (_, index) =>
      heavyJob(`0f2c2b0e-6b1a-4c3e-9f1d-${String(index).padStart(12, '0')}`),
    );
    const bounded = await listDelegationJobsForServer(
      { limit: 20 },
      {
        mode: 'live',
        readers: readers({
          readJobs: () => Promise.resolve({ evaluations: [], jobs: heavy, kind: 'ok', skipped: 0, truncated: false }),
        }),
      },
    );
    if (bounded.kind !== 'ok') {
      throw new Error(`jobs: ${bounded.kind}`);
    }
    expect(bounded.data.omitted).toBeGreaterThan(0);
    expect(bounded.data.jobs.length + bounded.data.omitted).toBe(20);
    expect(bounded.data.jobs.map(({ jobId }) => jobId)).toEqual(
      heavy.slice(0, bounded.data.jobs.length).map(({ jobId }) => jobId),
    );
    expect(new TextEncoder().encode(JSON.stringify(bounded.data.jobs)).byteLength).toBeLessThanOrEqual(
      DELEGATION_WEB_BOUNDS.maxJobsListBytes,
    );
    const limits: unknown[] = [];
    await listDelegationJobsForServer(
      { limit: 500 as never, liveOnly: true },
      {
        mode: 'live',
        readers: readers({
          readJobs: (input) => {
            limits.push(input);
            return Promise.resolve({ kind: 'store-missing' });
          },
        }),
      },
    );
    expect(limits).toEqual([{ limit: 50, liveOnly: true }]);
    expect(
      await listDelegationJobsForServer(
        {},
        { mode: 'live', readers: readers({ readJobs: () => Promise.resolve({ kind: 'store-missing' }) }) },
      ),
    ).toEqual({ data: { jobs: [], omitted: 0, skipped: 0 }, kind: 'ok' });
    expect(
      await listDelegationJobsForServer(
        {},
        {
          mode: 'live',
          readers: readers({ readJobs: () => Promise.resolve({ kind: 'store-not-upgraded', message: '/private/x' }) }),
        },
      ),
    ).toEqual({ kind: 'incompatible-store', message: STORE_NOT_UPGRADED_MESSAGE });
    expect(
      await getDelegationJobForServer(
        { jobId: JOB_ID },
        { mode: 'live', readers: readers({ readJob: () => Promise.resolve({ kind: 'not-found', skipped: 0 }) }) },
      ),
    ).toEqual({ kind: 'not-found', message: 'No delegation job has this id.' });
    const busy = await getDelegationJobForServer(
      { jobId: JOB_ID },
      {
        mode: 'live',
        readers: readers({
          readJob: () => Promise.resolve({ kind: 'unavailable', message: 'busy at /private/x', reason: 'busy' }),
        }),
      },
    );
    expect(busy).toMatchObject({ kind: 'unavailable', reason: 'usage-store-unavailable' });
    expect(JSON.stringify(busy)).not.toContain('/private/x');
  });

  test("links each job to its worker's served session row, per harness, and fails typed when the join fails", async () => {
    const CODEX_JOB_ID = '0f2c2b0e-6b1a-4c3e-9f1d-000000000002';
    const BARE_JOB_ID = '0f2c2b0e-6b1a-4c3e-9f1d-000000000003';
    const jobs: DelegationJob[] = [
      { ...job, nativeSessionId: 'claude-session-1' },
      { ...job, executorHarness: 'codex', jobId: CODEX_JOB_ID, nativeSessionId: 'codex-thread-1' },
      { ...job, jobId: BARE_JOB_ID, nativeSessionId: null },
    ];
    const calls: { harnessKey: string; machineId: string; sourceSessionIds: readonly string[] }[] = [];
    const served = readers({
      readJob: () => Promise.resolve({ evaluations: [], job: jobs[0] ?? job, kind: 'ok', skipped: 0 }),
      readJobs: () => Promise.resolve({ evaluations: [], jobs, kind: 'ok', skipped: 0, truncated: false }),
      resolveSessionRows: (input) => {
        calls.push(input);
        const rows: Record<string, string> = { 'claude-session-1': 'row-claude-1', 'codex-thread-1': 'row-codex-1' };
        return Promise.resolve(
          new Map(input.sourceSessionIds.flatMap((id) => (rows[id] === undefined ? [] : [[id, rows[id]] as const]))),
        );
      },
    });
    const listed = await listDelegationJobsForServer({}, { mode: 'live', readers: served });
    if (listed.kind !== 'ok') {
      throw new Error(`jobs: ${listed.kind}`);
    }
    expect(
      listed.data.jobs.map(({ jobId, nativeSessionId, nativeSessionRowId }) => ({
        jobId,
        nativeSessionId,
        nativeSessionRowId,
      })),
    ).toEqual([
      { jobId: JOB_ID, nativeSessionId: 'claude-session-1', nativeSessionRowId: 'row-claude-1' },
      { jobId: CODEX_JOB_ID, nativeSessionId: 'codex-thread-1', nativeSessionRowId: 'row-codex-1' },
      { jobId: BARE_JOB_ID, nativeSessionId: null, nativeSessionRowId: null },
    ]);
    // One call per collected harness key, on the job's own machine; the job without a session id asks nothing.
    expect(calls).toEqual([
      { harnessKey: 'claude', machineId: MACHINE, sourceSessionIds: ['claude-session-1'] },
      { harnessKey: 'codex', machineId: MACHINE, sourceSessionIds: ['codex-thread-1'] },
    ]);
    for (const view of listed.data.jobs) {
      expect<unknown>(parseDelegationJobView(view)).toEqual(view);
    }
    const single = await getDelegationJobForServer({ jobId: JOB_ID }, { mode: 'live', readers: served });
    expect(single).toMatchObject({ data: { nativeSessionRowId: 'row-claude-1' }, kind: 'ok' });

    // A job without a session id never reaches the resolver.
    const untouched = await getDelegationJobForServer(
      { jobId: JOB_ID },
      {
        mode: 'live',
        readers: readers({
          resolveSessionRows: () => Promise.reject(new Error('the resolver must not be called')),
        }),
      },
    );
    expect(untouched).toMatchObject({ data: { nativeSessionId: null, nativeSessionRowId: null }, kind: 'ok' });

    // A near-limit view with the longest row id appended still parses against the wire's byte bound.
    const longRowId = 'r'.repeat(512);
    const nearLimit = await getDelegationJobForServer(
      { jobId: JOB_ID },
      {
        mode: 'live',
        readers: readers({
          readJob: () =>
            Promise.resolve({
              evaluations: [],
              job: { ...heavyJob(JOB_ID), nativeSessionId: 'claude-session-1' },
              kind: 'ok',
              skipped: 0,
            }),
          resolveSessionRows: () => Promise.resolve(new Map([['claude-session-1', longRowId]])),
        }),
      },
    );
    if (nearLimit.kind !== 'ok') {
      throw new Error(`job: ${nearLimit.kind}`);
    }
    expect(nearLimit.data.truncation.findings).toBeGreaterThan(0);
    expect(nearLimit.data.nativeSessionRowId).toBe(longRowId);
    expect<unknown>(parseDelegationJobView(nearLimit.data)).toEqual(nearLimit.data);
    expect(new TextEncoder().encode(JSON.stringify(nearLimit.data)).byteLength).toBeLessThanOrEqual(
      DELEGATION_BOUNDS.maxJobViewBytes,
    );

    // A failed join fails the read, classified; never a list with silently missing links.
    const failing = (reason: 'busy' | 'corrupt' | 'schema-too-old') =>
      readers({
        readJobs: () => Promise.resolve({ evaluations: [], jobs, kind: 'ok', skipped: 0, truncated: false }),
        resolveSessionRows: () =>
          Promise.reject(
            new UsageStoreError({ message: 'unreadable at /private/x', operation: 'querySessionRows', reason }),
          ),
      });
    const busy = await listDelegationJobsForServer({}, { mode: 'live', readers: failing('busy') });
    expect(busy).toMatchObject({ kind: 'unavailable', reason: 'usage-store-unavailable' });
    expect(JSON.stringify(busy)).not.toContain('/private/x');
    expect(await listDelegationJobsForServer({}, { mode: 'live', readers: failing('schema-too-old') })).toEqual({
      kind: 'incompatible-store',
      message: STORE_NOT_UPGRADED_MESSAGE,
    });
    expect(
      await getDelegationJobForServer(
        { jobId: JOB_ID },
        {
          mode: 'live',
          readers: {
            ...failing('corrupt'),
            readJob: () => Promise.resolve({ evaluations: [], job: jobs[0] ?? job, kind: 'ok', skipped: 0 }),
          },
        },
      ),
    ).toMatchObject({ kind: 'incompatible-store' });
  });

  test('regroups one routing read by section and keeps only the owner and login of a GitHub account', () => {
    const routing: LocalRoutingDeclarations = {
      configPath: '/home/operator/.config/ai-usage/config.json',
      declarations: [],
      delegation: declared.delegation,
      githubAccounts: [{ ghUser: 'operator', host: 'github.com', owner: 'acme' }],
      issues: [],
      machineId: MACHINE,
      reviewTargetIssues: [],
      reviewTargets: [],
      revisions: declared.revisions,
    };
    expect(declarationsFromRouting(routing)).toEqual({
      ...declared,
      executors: { declarations: [], issues: [] },
      reviewTargets: { issues: [], targets: [] },
    });
  });
});

describe('delegation server: engine commands', () => {
  test('saveSettings forwards the sections and maps written, conflict and invalid answers', async () => {
    const input = { delegation: { defaults: { reservePercent: 30 } }, expectedRevision: 'p'.repeat(16) };
    const written = recording(
      completion('update-delegation-config', {
        issues: [],
        kind: 'delegation-config',
        result: 'written',
        revision: 'q'.repeat(16),
      }),
    );
    expect(await saveDelegationSettingsForServer(input, written.execute, { mode: 'live' })).toEqual({
      data: { issues: [], result: 'written', revision: 'q'.repeat(16) },
      kind: 'ok',
    });
    expect(written.commands).toEqual([
      {
        command: 'update-delegation-config',
        delegation: { defaults: { reservePercent: 30 } },
        expectedRevision: 'p'.repeat(16),
      },
    ]);
    const conflict = recording(
      completion('update-delegation-config', {
        issues: [],
        kind: 'delegation-config',
        result: 'revision-conflict',
        revision: 'r'.repeat(16),
      }),
    );
    expect(await saveDelegationSettingsForServer(input, conflict.execute, { mode: 'live' })).toMatchObject({
      kind: 'conflict',
      revision: 'r'.repeat(16),
    });
    const invalid = recording(
      completion('update-delegation-config', {
        issues: [{ path: 'delegation.defaults.reservePercent', reason: 'must be between 0 and 90' }],
        kind: 'delegation-config',
        result: 'invalid',
        revision: 'p'.repeat(16),
      }),
    );
    expect(await saveDelegationSettingsForServer(input, invalid.execute, { mode: 'live' })).toMatchObject({
      issues: [{ path: 'delegation.defaults.reservePercent', reason: 'must be between 0 and 90' }],
      kind: 'invalid-input',
      reason: 'invalid-configuration',
    });
  });

  test('simulate sends a schema 1 read-only-review request with purpose simulation and reads the qualification back', async () => {
    const answered = recording(
      completion('qualify-delegation', {
        kind: 'delegation-qualification',
        qualification: { outcome: 'refused', qualificationId: JOB_ID, schemaVersion: 1 },
      }),
    );
    const outcome = await simulateDelegationForServer(
      {
        checkoutPath: '/home/operator/src/ai-usage',
        scope: { base: 'main', head: 'HEAD', kind: 'range' },
        taskCategory: 'tests',
      },
      answered.execute,
      { mode: 'live' },
    );
    expect(answered.commands).toEqual([
      {
        command: 'qualify-delegation',
        purpose: 'simulation',
        request: {
          action: 'read-only-review',
          checkout: { path: '/home/operator/src/ai-usage' },
          constraints: [],
          criteria: [],
          objective: 'Policy simulation',
          schemaVersion: 1,
          scope: { base: 'main', head: 'HEAD', kind: 'range' },
          taskCategory: 'tests',
        },
      },
    ]);
    // The control plane only checks the envelope; a qualification the report-core parser refuses is reported, never shown.
    expect(outcome).toMatchObject({ kind: 'unavailable', reason: 'qualification-unreadable' });
  });

  test('cancel relays the engine answer; a stopped engine is EngineUnavailable, a wrong completion Unavailable', async () => {
    const cancelled = recording(
      completion('cancel-delegation', {
        jobId: JOB_ID,
        kind: 'delegation-cancel',
        result: 'already-ended',
        state: 'finished',
      }),
    );
    expect(await cancelDelegationForServer({ jobId: JOB_ID }, cancelled.execute, { mode: 'live' })).toEqual({
      data: { jobId: JOB_ID, result: 'already-ended', state: 'finished' },
      kind: 'ok',
    });
    expect(cancelled.commands).toEqual([{ command: 'cancel-delegation', jobId: JOB_ID }]);
    const down: ExecuteDelegationCommand = () => Promise.reject(new Error('connect ECONNREFUSED /private/engine.sock'));
    const stopped = await cancelDelegationForServer({ jobId: JOB_ID }, down, { mode: 'live' });
    expect(stopped).toMatchObject({ kind: 'engine-unavailable' });
    expect(JSON.stringify(stopped)).not.toContain('/private');
    const other = recording(completion('publish', { kind: 'publication' }));
    expect(await cancelDelegationForServer({ jobId: JOB_ID }, other.execute, { mode: 'live' })).toMatchObject({
      kind: 'unavailable',
      reason: 'engine-did-not-complete',
    });
  });

  test('recordAcceptance always records as the operator from the web edge and maps refusals', async () => {
    const recorded = recording(
      completion('record-delegation-evaluation', {
        evaluationId: 'eval-1',
        kind: 'delegation-evaluation',
        refusal: null,
      }),
    );
    expect(
      await recordDelegationAcceptanceForServer(
        { jobId: JOB_ID, note: 'Confirmed by reading the diff.', verdict: 'accepted' },
        recorded.execute,
        { mode: 'live' },
      ),
    ).toEqual({ data: { evaluationId: 'eval-1' }, kind: 'ok' });
    expect(recorded.commands).toEqual([
      {
        author: 'operator',
        authorLabel: 'web',
        command: 'record-delegation-evaluation',
        evaluation: { kind: 'acceptance', note: 'Confirmed by reading the diff.', verdict: 'accepted' },
        jobId: JOB_ID,
      },
    ]);
    const notEnded = recording(
      completion('record-delegation-evaluation', {
        evaluationId: null,
        kind: 'delegation-evaluation',
        refusal: { message: 'The job is still running.', reason: 'not-ended' },
      }),
    );
    expect(
      await recordDelegationAcceptanceForServer({ jobId: JOB_ID, verdict: 'rejected' }, notEnded.execute, {
        mode: 'live',
      }),
    ).toEqual({ kind: 'conflict', message: 'The job is still running.' });
    const missing = recording(
      completion('record-delegation-evaluation', {
        evaluationId: null,
        kind: 'delegation-evaluation',
        refusal: { message: 'No job has this id.', reason: 'not-found' },
      }),
    );
    expect(
      await recordDelegationAcceptanceForServer({ jobId: JOB_ID, verdict: 'taken-over' }, missing.execute, {
        mode: 'live',
      }),
    ).toEqual({ kind: 'not-found', message: 'No job has this id.' });
  });
});
