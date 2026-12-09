import { describe, expect, test } from 'bun:test';
import { collectionSourceDefinitions, parseSourceControlSnapshot } from '@ai-usage/report-core/source-control';
import type { ReviewAttempt } from '@ai-usage/report-core/work-attempts';
import {
  parseUsageEngineCommandResult,
  parseUsageEngineStatus,
  USAGE_ENGINE_PROTOCOL_VERSION,
  type UsageEngineCommand,
  type UsageEngineCommandCompletion,
  type UsageEngineCommandId,
} from '@ai-usage/usage-engine-control';
import { createInMemoryUsageEngineControlClient } from '@ai-usage/usage-engine-control/testing';
import { USAGE_STORE_SCHEMA_VERSION, UsageStoreError } from '@ai-usage/usage-store/reader';
import { WorkAttemptsReadError, WorkEngineCommandError } from '../lib/server/rpc/work-attempts';
import {
  type ExecuteUsageEngineCommandOptions,
  executeUsageEngineCommandToCompletion,
} from './usage-engine-command.server';
import {
  listWorkAttemptsForServer,
  releaseWorkAttemptReservationForServer,
  releaseWorkAttemptReservationFromRequestForServer,
  startWorkAttemptForServer,
  startWorkAttemptFromRequestForServer,
  stopWorkAttemptForServer,
  stopWorkAttemptFromRequestForServer,
  toWorkAttemptWire,
  type WorkAttemptsServerReaders,
} from './work-attempts.server';

const NOW = new Date('2026-10-22T10:05:00.000Z');
const attempt: ReviewAttempt = {
  acceptance: 'pending',
  action: 'read-only-review',
  attemptId: 'attempt-1',
  candidateId: 'declared:["machine-a","claude-code","personal"]',
  declaration: {
    accountScope: 'personal',
    authorization: 'allowed',
    capabilities: ['read-only-review'],
    declaredAt: '2026-10-21T08:00:00.000Z',
    effort: 'high',
    harness: 'claude-code',
    machineId: 'machine-a',
    model: 'opus',
    quality: 'review-capable',
    subscription: 'verified',
    targets: [{ kind: 'any-local-session' }],
  },
  durationMs: 5000,
  endedAt: '2026-10-22T10:01:00.000Z',
  executorHarness: 'claude-code',
  exitCode: 0,
  failureReason: null,
  guarantee: {
    cliVersion: '2.1.306',
    effort: null,
    model: 'opus',
    managedSettings: 'absent',
    safeMode: true,
    settingSources: [],
    tools: ['Read', 'Grep', 'Glob'],
  },
  idempotencyKey: 'k'.repeat(64),
  launchSessionId: '6f1c1d4e-2b3a-4c5d-8e9f-0a1b2c3d4e5f',
  machineId: 'machine-a',
  nativeSessionId: 'native-1',
  nativeTurnId: null,
  stopRequestedAt: null,
  stopConfirmedAt: null,
  numTurns: 2,
  pid: 4242,
  releaseEvidence: null,
  releasedAt: null,
  requestedAt: '2026-10-22T10:00:00.000Z',
  resultExcerpt: 'Finding 1',
  resultKind: 'review',
  scope: {
    base: 'first-parent',
    baseSha: 'c'.repeat(40),
    fileCount: 1,
    files: [{ additions: 1, coverage: 'complete', deletions: 0, path: 'a.ts', previousPath: null, status: 'modified' }],
    headSha: 'b'.repeat(40),
    includedBytes: 90,
    includedLines: 7,
    kind: 'commit',
    parentCount: 1,
    patchBytes: 90,
    patchLines: 7,
    patchSha256: 'd'.repeat(64),
    repositoryPrefix: '',
    subject: 'fix: one',
    truncated: false,
    workingTreeDirty: false,
  },
  startedAt: '2026-10-22T10:00:01.000Z',
  state: 'finished',
  target: {
    checkoutOrigin: 'desktop-cwd',
    checkoutPath: '/home/operator/src/ai-usage',
    desktopSessionId: 'local_one',
    harness: 'claude',
    projectLabel: 'ai-usage',
    sessionTitle: 'Investigate',
    sourceSessionId: 'session-a',
  },
  updatedAt: '2026-10-22T10:01:00.000Z',
  validations: [],
};

const readers = (overrides: Partial<WorkAttemptsServerReaders> = {}): WorkAttemptsServerReaders => ({
  now: () => NOW,
  readAttempts: () => Promise.resolve({ attempts: [attempt], skipped: 1, truncated: false, unreadable: [] }),
  readRouting: () =>
    Promise.resolve({ machineId: 'machine-a', reviewTargets: [{ checkoutPath: '/home/operator/src', label: null }] }),
  resolveSessionRows: ({ harnessKey, sourceSessionIds }) =>
    Promise.resolve(
      new Map(
        harnessKey === 'claude' && sourceSessionIds.includes('native-1') ? [['native-1', 'row-native-1'] as const] : [],
      ),
    ),
  resolveTarget: () =>
    Promise.resolve({
      desktop: {
        cwd: '/home/operator/src/ai-usage',
        desktopSessionId: 'local_one',
        title: 'Investigate',
        worktreePath: null,
      },
      session: null,
    }),
  ...overrides,
});

const completion = (output: unknown): UsageEngineCommandCompletion =>
  ({
    command: 'start-review-attempt',
    commandId: 'c'.repeat(36) as UsageEngineCommandId,
    completedAt: NOW.toISOString(),
    output,
    state: 'succeeded',
  }) as UsageEngineCommandCompletion;

const failureOf = async (operation: Promise<unknown>): Promise<Error> => {
  try {
    await operation;
  } catch (error) {
    if (error instanceof Error) {
      return error;
    }
    throw error;
  }
  throw new Error('Expected the call to reject.');
};

/** The typed failure a command met: its class, declared code and public message, the cause kept. */
const commandFailure = async (operation: Promise<unknown>) => {
  const failure = await failureOf(operation);
  if (!(failure instanceof WorkEngineCommandError)) {
    throw new Error(`Expected a WorkEngineCommandError, got ${failure.name}.`);
  }
  const { cause, message, tag } = failure;
  return { cause, message, tag };
};

const listFailure = async (operation: Promise<unknown>) => {
  const failure = await failureOf(operation);
  if (!(failure instanceof WorkAttemptsReadError)) {
    throw new Error(`Expected a WorkAttemptsReadError, got ${failure.name}.`);
  }
  const { cause, message, tag } = failure;
  return { cause, message, tag };
};

type ListReader = 'readAttempts' | 'readRouting' | 'resolveSessionRows' | 'resolveTarget';
const LIST_TARGET = { harness: 'claude', sourceSessionId: 'session-a' } as const;
const START_INPUT = {
  action: 'read-only-review',
  candidateId: 'declared:["machine-a","claude-code","personal"]',
  target: { harness: 'claude', sourceSessionId: 'session-a' },
} as const;
/** An engine command that the request's cancellation interrupts: it aborts the signal, then rejects. */
type AbortingExecute = () => Promise<never>;

const ENGINE_INSTANCE_ID = 'work-attempts-engine';
/** How long a cancelled request may take to reach the engine before the case fails instead of hanging. */
const CANCELLATION_BOUND_MS = 2000;
const TRUSTED_HOST = '127.0.0.1:4312';

/** A ready engine at the web's store schema version (copied from `usage-engine-command.server.test.ts`). */
const readyEngineStatus = () => {
  const sourceControl = parseSourceControlSnapshot({
    generatedAt: '2026-10-22T10:00:00.000Z',
    generation: 1,
    instanceId: ENGINE_INSTANCE_ID,
    publication: {
      acknowledgedRequestGeneration: 1,
      dirty: false,
      dirtyGeneration: 1,
      lastOutcome: 'success',
      lastPublishedAt: '2026-10-22T10:00:00.000Z',
      pendingDemand: false,
      publishedGeneration: 1,
      queued: false,
      requestedGeneration: 1,
      revision: 'revision-a',
      rtkCompletedGeneration: 1,
      rtkRequiredGeneration: 1,
      running: false,
    },
    queueDepth: 0,
    runningCount: 0,
    sources: collectionSourceDefinitions.map((definition) => ({
      availability: 'detected',
      cadenceMs: definition.cadenceMs,
      id: definition.id,
      label: definition.label,
      lastOutcome: 'success',
      lifecycle: 'scheduled',
      policy: 'enabled',
      reason: { code: 'none' },
      warnings: [],
    })),
  });
  return parseUsageEngineStatus({
    currentPublication: { publishedAt: '2026-10-22T10:00:00.000Z', revision: 'revision-a' },
    degradedReason: null,
    generatedAt: '2026-10-22T10:00:00.000Z',
    generation: 1,
    instanceId: ENGINE_INSTANCE_ID,
    protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
    readiness: 'ready',
    sourceControl,
    storeSchemaVersion: USAGE_STORE_SCHEMA_VERSION,
  });
};

/** The engine command helper the live port runs, given whatever options the port passes. */
type EngineExecute = (
  command: UsageEngineCommand,
  options?: ExecuteUsageEngineCommandOptions,
) => Promise<UsageEngineCommandCompletion>;

const trustedRequest = (operation: string, signal: AbortSignal): Request =>
  new Request(`http://${TRUSTED_HOST}/rpc/workAttempts/${operation}`, {
    headers: { host: TRUSTED_HOST },
    method: 'POST',
    signal,
  });

type SettledWithin =
  | { readonly kind: 'pending' }
  | { readonly kind: 'rejected'; readonly error: unknown }
  | {
      readonly kind: 'resolved';
    };

/** How `operation` settled within the bound; the timer is cleared either way. */
const settledWithin = async (operation: Promise<unknown>, boundMs: number): Promise<SettledWithin> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation.then(
        (): SettledWithin => ({ kind: 'resolved' }),
        (error: unknown): SettledWithin => ({ error, kind: 'rejected' }),
      ),
      new Promise<SettledWithin>((resolve) => {
        timer = setTimeout(() => resolve({ kind: 'pending' }), boundMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

describe('Work attempts server', () => {
  test('preserves Codex native identity and actual controls in the result wire', () => {
    const guarantee = {
      kind: 'codex-app-server',
      cliVersion: '0.163.0',
      model: 'gpt-5.3-codex',
      effort: 'high',
      sandbox: 'read-only',
      approvalPolicy: 'never',
      networkAccess: false,
      accountFingerprint: 'fixture-account',
      externalTools: 'disabled',
      managedPolicy: 'inherited',
    } as const;
    const wire = toWorkAttemptWire({
      ...attempt,
      executorHarness: 'codex',
      nativeTurnId: 'turn-1',
      stopRequestedAt: NOW.toISOString(),
      guarantee,
    });
    expect(wire.guarantee).toEqual(guarantee);
    expect(wire.nativeTurnId).toBe('turn-1');
    expect(wire.stopRequestedAt).toBe(NOW.toISOString());
    expect(wire.stopConfirmedAt).toBeNull();
    expect(wire.resultExcerpt).toBe('Finding 1');
    expect(wire.guarantee).not.toHaveProperty('safeMode');
  });

  test('requests owned stop through the engine without claiming confirmation and guards runtime boundaries', async () => {
    const controller = new AbortController();
    const calls: unknown[] = [];
    const output = await stopWorkAttemptForServer(
      { attemptId: 'attempt-1' },
      (command, options) => {
        calls.push({ command, signal: options?.signal });
        return Promise.resolve({
          command: 'stop-review-attempt',
          commandId: 'c'.repeat(36) as UsageEngineCommandId,
          completedAt: NOW.toISOString(),
          state: 'succeeded',
          output: { kind: 'review-attempt-stop', attemptId: 'attempt-1', result: 'requested' },
        });
      },
      { mode: 'live', signal: controller.signal },
    );
    expect(calls).toEqual([
      { command: { command: 'stop-review-attempt', attemptId: 'attempt-1' }, signal: controller.signal },
    ]);
    expect(output).toEqual({ attemptId: 'attempt-1', result: 'requested' });
    let executions = 0;
    const private_ = new Error('private failure');
    const execute = () => {
      executions += 1;
      return Promise.reject(private_);
    };
    expect(await commandFailure(stopWorkAttemptForServer({ attemptId: 'a' }, execute, { mode: 'demo' }))).toEqual({
      cause: undefined,
      message: 'Execution is not available in the demo.',
      tag: 'ForbiddenDemo',
    });
    expect(await commandFailure(stopWorkAttemptForServer({ attemptId: 'a' }, execute, { mode: 'e2e' }))).toEqual({
      cause: undefined,
      message: 'Execution is not available in this runtime.',
      tag: 'EngineUnavailable',
    });
    expect(executions).toBe(0);
    expect(await commandFailure(stopWorkAttemptForServer({ attemptId: 'a' }, execute, { mode: 'live' }))).toEqual({
      cause: private_,
      message: 'The stop request did not complete; check the attempt before trying again.',
      tag: 'EngineUnavailable',
    });
    expect(
      await commandFailure(
        stopWorkAttemptForServer({ attemptId: 'a' }, () => Promise.resolve(completion({})), { mode: 'live' }),
      ),
    ).toMatchObject({ message: 'The engine did not complete the stop request.', tag: 'EngineUnavailable' });
    controller.abort();
    await expect(
      stopWorkAttemptForServer({ attemptId: 'a' }, execute, { mode: 'live', signal: controller.signal }),
    ).rejects.toThrow();
    expect(executions).toBe(1);
  });
  test('lists attempts without pid, key or declaration snapshot and resolves the target admission', async () => {
    const wire = toWorkAttemptWire(attempt, 'row-native-1');
    expect(wire).not.toHaveProperty('pid');
    expect(wire).not.toHaveProperty('idempotencyKey');
    expect(wire).not.toHaveProperty('declaration');
    expect(wire).not.toHaveProperty('launchSessionId');
    expect(wire.reservation).toEqual({ held: false, releaseEvidence: null, releasedAt: null });
    expect(wire.scope as unknown).toEqual(attempt.scope);
    expect(wire.guarantee as unknown).toEqual(attempt.guarantee);
    // A lost attempt not released with evidence still holds the target.
    expect(toWorkAttemptWire({ ...attempt, state: 'lost' }).reservation.held).toBe(true);
    expect(
      toWorkAttemptWire({ ...attempt, releaseEvidence: 'process-absent', releasedAt: attempt.updatedAt, state: 'lost' })
        .reservation,
    ).toEqual({ held: false, releaseEvidence: 'process-absent', releasedAt: attempt.updatedAt });
    expect(wire.declared).toEqual({ accountScope: 'personal', effort: 'high', model: 'opus' });
    // An alternate-model candidate (ADR 0057) shares the declaration; the model it launched is its own.
    const alternate = toWorkAttemptWire({
      ...attempt,
      candidateId: `${attempt.candidateId}:model:1:Fable`,
      declaration: { ...attempt.declaration!, alternateModels: ['Fable'] },
    });
    expect(alternate.declared).toEqual({ accountScope: 'personal', effort: 'high', model: 'Fable' });
    // A candidate id the snapshot does not produce names no model rather than the primary one.
    expect(toWorkAttemptWire({ ...attempt, candidateId: 'declared:unknown' }).declared?.model).toBeNull();
    expect(wire.nativeSessionRowId).toBe('row-native-1');
    expect(toWorkAttemptWire(attempt).nativeSessionRowId).toBeNull();

    const seen: unknown[] = [];
    const output = await listWorkAttemptsForServer(
      { limit: 10, target: { harness: 'claude', sourceSessionId: 'session-a' } },
      {
        mode: 'live',
        readers: readers({
          readAttempts: (input) => {
            seen.push(input);
            return Promise.resolve({ attempts: [attempt], skipped: 1, truncated: true, unreadable: [] });
          },
        }),
      },
    );
    expect(seen).toEqual([
      { limit: 10, machineId: 'machine-a', target: { harness: 'claude', sourceSessionId: 'session-a' } },
    ]);
    expect(output).toEqual({
      attempts: [wire],
      generatedAt: NOW.toISOString(),
      skipped: 1,
      target: {
        admitted: true,
        checkoutOrigin: 'desktop-cwd',
        checkoutPath: '/home/operator/src/ai-usage',
        harness: 'claude',
        sourceSessionId: 'session-a',
      },
      truncated: true,
      unreadable: [],
    });

    const outside = await listWorkAttemptsForServer(
      { target: { harness: 'claude', sourceSessionId: 'session-a' } },
      {
        mode: 'live',
        readers: readers({ readRouting: () => Promise.resolve({ machineId: 'machine-a', reviewTargets: [] }) }),
      },
    );
    expect(outside.target).toMatchObject({
      admitted: false,
      checkoutPath: '/home/operator/src/ai-usage',
    });

    const unresolved = await listWorkAttemptsForServer(
      { target: { harness: 'codex', sourceSessionId: 'x' } },
      { mode: 'live', readers: readers({ resolveTarget: () => Promise.resolve({ desktop: null, session: null }) }) },
    );
    expect(unresolved.target).toMatchObject({
      admitted: false,
      checkoutOrigin: null,
      checkoutPath: null,
    });

    const untargeted = await listWorkAttemptsForServer({}, { mode: 'live', readers: readers() });
    expect(untargeted.target).toBeNull();
  });

  test('lists the cleaned unreadable rows the engine command can release, beside the parsed ones', async () => {
    const lostAt = '2026-10-22T10:02:00.000Z';
    const output = await listWorkAttemptsForServer(
      {},
      {
        mode: 'live',
        readers: readers({
          readAttempts: () =>
            Promise.resolve({
              attempts: [attempt],
              skipped: 4,
              truncated: false,
              unreadable: [
                {
                  attemptId: 'attempt-codex-held',
                  endedAt: lostAt,
                  executorHarness: 'codex',
                  launchSessionId: null,
                  releasedAt: null,
                  state: 'lost',
                },
                {
                  attemptId: 'attempt-codex-unknown-end',
                  endedAt: null,
                  executorHarness: 'codex',
                  launchSessionId: null,
                  releasedAt: null,
                  state: 'lost',
                },
                {
                  attemptId: 'attempt-refused',
                  endedAt: null,
                  executorHarness: 'claude-code',
                  launchSessionId: null,
                  releasedAt: null,
                  state: 'refused',
                },
                // Under the store's 512-character id check, over the release command's 512 UTF-8 bytes.
                {
                  attemptId: '\u00e9'.repeat(300),
                  endedAt: lostAt,
                  executorHarness: 'codex',
                  launchSessionId: null,
                  releasedAt: null,
                  state: 'lost',
                },
              ],
            }),
        }),
      },
    );
    expect(output).toEqual({
      attempts: [toWorkAttemptWire(attempt, 'row-native-1')],
      generatedAt: NOW.toISOString(),
      skipped: 4,
      target: null,
      truncated: false,
      unreadable: [
        { attemptId: 'attempt-codex-held', endedAt: lostAt, reservationHeld: true, state: 'lost' },
        { attemptId: 'attempt-codex-unknown-end', endedAt: null, reservationHeld: true, state: 'lost' },
        { attemptId: 'attempt-refused', endedAt: null, reservationHeld: false, state: 'refused' },
      ],
    });
  });

  test('keeps demo closed, answers the synthetic e2e runtime empty and classifies store failures', async () => {
    expect(await listFailure(listWorkAttemptsForServer({}, { mode: 'demo', readers: readers() }))).toEqual({
      cause: undefined,
      message: 'Execution is not available in the demo.',
      tag: 'ForbiddenDemo',
    });
    expect(await listWorkAttemptsForServer({}, { mode: 'e2e', readers: readers() })).toMatchObject({
      attempts: [],
      target: null,
    });
    const incompatible = new UsageStoreError({ message: 'schema', operation: 'read', reason: 'schema-too-new' });
    expect(
      await listFailure(
        listWorkAttemptsForServer(
          {},
          { mode: 'live', readers: readers({ readAttempts: () => Promise.reject(incompatible) }) },
        ),
      ),
    ).toEqual({
      cause: incompatible,
      message: 'The usage store is not compatible with this version of the application.',
      tag: 'IncompatibleStore',
    });
    // Not yet upgraded by the engine: typed, and it says what upgrades it.
    const older = new UsageStoreError({ message: 'columns', operation: 'read', reason: 'schema-too-old' });
    expect(
      await listFailure(
        listWorkAttemptsForServer(
          {},
          { mode: 'live', readers: readers({ readAttempts: () => Promise.reject(older) }) },
        ),
      ),
    ).toEqual({
      cause: older,
      message:
        'The usage store has not been upgraded for this version yet; the engine upgrades it when it next starts.',
      tag: 'IncompatibleStore',
    });
    const privatePath = '/private/usage.sqlite';
    const unreadable = new Error(`config at ${privatePath}`);
    const failed = await listFailure(
      listWorkAttemptsForServer(
        {},
        { mode: 'live', readers: readers({ readRouting: () => Promise.reject(unreadable) }) },
      ),
    );
    expect(failed).toEqual({
      cause: unreadable,
      message: 'Review attempts could not be read from the usage store.',
      tag: 'Unavailable',
    });
    expect(failed.message).not.toContain(privatePath);
    const controller = new AbortController();
    controller.abort();
    const aborted = await failureOf(
      listWorkAttemptsForServer({}, { mode: 'live', readers: readers(), signal: controller.signal }),
    );
    expect(aborted).not.toBeInstanceOf(WorkAttemptsReadError);
  });

  test('forwards one engine command, relays a refusal as data and never starts anything in demo or e2e', async () => {
    const commands: unknown[] = [];
    const input = {
      action: 'read-only-review' as const,
      candidateId: 'declared:["machine-a","claude-code","personal"]',
      target: { harness: 'claude', sourceSessionId: 'session-a' },
    };
    const started = await startWorkAttemptForServer(
      input,
      (command) => {
        commands.push(command);
        return Promise.resolve(
          completion({
            attempt: { attemptId: 'attempt-1', reused: false, state: 'starting' },
            kind: 'review-attempt',
            refusal: null,
          }),
        );
      },
      { mode: 'live' },
    );
    expect(commands).toEqual([
      {
        action: 'read-only-review',
        candidateId: input.candidateId,
        command: 'start-review-attempt',
        target: { desktopSessionId: null, harness: 'claude', sourceSessionId: 'session-a' },
      },
    ]);
    expect(started).toEqual({ data: { attemptId: 'attempt-1', reused: false, state: 'starting' }, ok: true });

    const refused = await startWorkAttemptForServer(
      input,
      () =>
        Promise.resolve(
          completion({
            attempt: { attemptId: 'attempt-2', reused: false, state: 'refused' },
            kind: 'review-attempt',
            refusal: {
              message: 'add routing.reviewTargets for /home/operator/src/ai-usage',
              reason: 'target-not-allowed',
            },
          }),
        ),
      { mode: 'live' },
    );
    expect(refused).toEqual({
      error: {
        message: 'add routing.reviewTargets for /home/operator/src/ai-usage',
        reason: 'target-not-allowed',
        tag: 'Refused',
      },
      ok: false,
    });

    const engineDown = new Error('engine-unavailable');
    expect(
      await commandFailure(startWorkAttemptForServer(input, () => Promise.reject(engineDown), { mode: 'live' })),
    ).toEqual({
      cause: engineDown,
      message: 'The engine could not start the review; it may be stopped or busy.',
      tag: 'EngineUnavailable',
    });
    expect(
      await commandFailure(
        startWorkAttemptForServer(
          input,
          () => Promise.resolve({ ...completion({}), command: 'work-thread' } as never),
          {
            mode: 'live',
          },
        ),
      ),
    ).toMatchObject({ message: 'The engine did not complete the review command.', tag: 'EngineUnavailable' });

    let executions = 0;
    const execute = () => {
      executions += 1;
      return Promise.reject(new Error('must not execute'));
    };
    expect(await commandFailure(startWorkAttemptForServer(input, execute, { mode: 'demo' }))).toEqual({
      cause: undefined,
      message: 'Execution is not available in the demo.',
      tag: 'ForbiddenDemo',
    });
    expect(await commandFailure(startWorkAttemptForServer(input, execute, { mode: 'e2e' }))).toEqual({
      cause: undefined,
      message: 'Execution is not available in this runtime.',
      tag: 'EngineUnavailable',
    });
    expect(executions).toBe(0);
  });

  test('forwards the operator release as one engine command and relays what the engine did (ADR 0055)', async () => {
    const commands: unknown[] = [];
    const released = await releaseWorkAttemptReservationForServer(
      { attemptId: 'attempt-lost' },
      (command) => {
        commands.push(command);
        return Promise.resolve({
          command: 'release-review-reservation',
          commandId: 'c'.repeat(36) as UsageEngineCommandId,
          completedAt: NOW.toISOString(),
          output: {
            attemptId: 'attempt-lost',
            evidence: 'operator-declared-ended',
            kind: 'review-reservation-release',
            pids: [],
            releasedAt: NOW.toISOString(),
            result: 'released',
          },
          state: 'succeeded',
        });
      },
      { mode: 'live' },
    );
    expect(commands).toEqual([{ attemptId: 'attempt-lost', command: 'release-review-reservation' }]);
    expect(released).toEqual({
      attemptId: 'attempt-lost',
      evidence: 'operator-declared-ended',
      pids: [],
      releasedAt: NOW.toISOString(),
      result: 'released',
    });
    let executions = 0;
    const execute = () => {
      executions += 1;
      return Promise.reject(new Error('must not execute'));
    };
    expect(
      await commandFailure(releaseWorkAttemptReservationForServer({ attemptId: 'a' }, execute, { mode: 'demo' })),
    ).toEqual({ cause: undefined, message: 'Execution is not available in the demo.', tag: 'ForbiddenDemo' });
    expect(
      await commandFailure(releaseWorkAttemptReservationForServer({ attemptId: 'a' }, execute, { mode: 'e2e' })),
    ).toEqual({ cause: undefined, message: 'Execution is not available in this runtime.', tag: 'EngineUnavailable' });
    expect(executions).toBe(0);
    const down = new Error('down');
    expect(
      await commandFailure(
        releaseWorkAttemptReservationForServer({ attemptId: 'a' }, () => Promise.reject(down), { mode: 'live' }),
      ),
    ).toEqual({
      cause: down,
      message: 'The engine could not record the release; it may be stopped or busy.',
      tag: 'EngineUnavailable',
    });
    expect(
      await commandFailure(
        releaseWorkAttemptReservationForServer({ attemptId: 'a' }, () => Promise.resolve(completion({})), {
          mode: 'live',
        }),
      ),
    ).toMatchObject({ message: 'The engine did not complete the release command.', tag: 'EngineUnavailable' });
  });

  test.each(['demo', 'e2e', 'live'] as const)(
    'throws an aborted request first in %s, in every operation',
    async (mode) => {
      const controller = new AbortController();
      controller.abort();
      const options = { mode, signal: controller.signal } as const;
      let executions = 0;
      const execute = () => {
        executions += 1;
        return Promise.reject(new Error('must not execute'));
      };
      const failures = await Promise.all([
        failureOf(listWorkAttemptsForServer({}, { ...options, readers: readers() })),
        failureOf(
          startWorkAttemptForServer(
            {
              action: 'read-only-review',
              candidateId: 'declared:["machine-a","claude-code","personal"]',
              target: { harness: 'claude', sourceSessionId: 'session-a' },
            },
            execute,
            options,
          ),
        ),
        failureOf(releaseWorkAttemptReservationForServer({ attemptId: 'a' }, execute, options)),
        failureOf(stopWorkAttemptForServer({ attemptId: 'a' }, execute, options)),
      ]);
      expect(failures.map((failure) => failure.name)).toEqual(['AbortError', 'AbortError', 'AbortError', 'AbortError']);
      expect(executions).toBe(0);
    },
  );

  test('answers the synthetic e2e list empty, dated by the injected clock', async () => {
    expect(await listWorkAttemptsForServer({}, { mode: 'e2e', readers: readers() })).toEqual({
      attempts: [],
      generatedAt: NOW.toISOString(),
      skipped: 0,
      target: null,
      truncated: false,
      unreadable: [],
    });
  });

  test('reports a live list aborted while a reader is pending as aborted, not as a store failure', async () => {
    const controller = new AbortController();
    const failure = await failureOf(
      listWorkAttemptsForServer(
        {},
        {
          mode: 'live',
          readers: readers({
            readAttempts: () => {
              controller.abort();
              return Promise.reject(new Error('reader interrupted'));
            },
          }),
          signal: controller.signal,
        },
      ),
    );
    expect(failure).not.toBeInstanceOf(WorkAttemptsReadError);
    expect(failure.name).toBe('AbortError');
  });

  // Each case reaches one reader last before an abort check: the routing has no machine id when the
  // attempts read is the one aborted, and no target is asked when the session rows read is.
  test.each([
    { input: { target: LIST_TARGET }, machineId: 'machine-a', reader: 'readRouting' },
    { input: {}, machineId: null, reader: 'readAttempts' },
    { input: {}, machineId: 'machine-a', reader: 'resolveSessionRows' },
    { input: { target: LIST_TARGET }, machineId: 'machine-a', reader: 'resolveTarget' },
  ] as const)(
    'rejects a live list aborted while $reader is pending, even when the reader then resolves',
    async ({ input, machineId, reader }) => {
      const controller = new AbortController();
      const calledAfterAbort: ListReader[] = [];
      const answer = <T>(name: ListReader, value: () => Promise<T>): Promise<T> => {
        if (controller.signal.aborted) {
          calledAfterAbort.push(name);
        }
        if (name === reader) {
          controller.abort();
        }
        return value();
      };
      const base = readers();
      const failure = await failureOf(
        listWorkAttemptsForServer(input, {
          mode: 'live',
          readers: {
            ...base,
            readAttempts: (query) => answer('readAttempts', () => base.readAttempts(query)),
            readRouting: () =>
              answer('readRouting', () =>
                Promise.resolve({ machineId, reviewTargets: [{ checkoutPath: '/home/operator/src', label: null }] }),
              ),
            resolveSessionRows: (query) => answer('resolveSessionRows', () => base.resolveSessionRows(query)),
            resolveTarget: (query) => answer('resolveTarget', () => base.resolveTarget(query)),
          },
          signal: controller.signal,
        }),
      );
      expect(controller.signal.aborted).toBe(true);
      expect(failure).not.toBeInstanceOf(WorkAttemptsReadError);
      expect(failure.name).toBe('AbortError');
      // No store read starts once the request is cancelled.
      expect(calledAfterAbort).toEqual([]);
    },
  );

  test.each([
    {
      operation: 'start',
      run: (execute: AbortingExecute, signal: AbortSignal) =>
        startWorkAttemptForServer(START_INPUT, execute, { mode: 'live', signal }),
    },
    {
      operation: 'release',
      run: (execute: AbortingExecute, signal: AbortSignal) =>
        releaseWorkAttemptReservationForServer({ attemptId: 'a' }, execute, { mode: 'live', signal }),
    },
    {
      operation: 'stop',
      run: (execute: AbortingExecute, signal: AbortSignal) =>
        stopWorkAttemptForServer({ attemptId: 'a' }, execute, { mode: 'live', signal }),
    },
  ])(
    'reports a live $operation aborted while the engine command runs as aborted, not as an engine failure',
    async ({ run }) => {
      const controller = new AbortController();
      let executions = 0;
      const execute: AbortingExecute = () => {
        executions += 1;
        controller.abort();
        return Promise.reject(new Error('connection reset'));
      };
      const failure = await failureOf(run(execute, controller.signal));
      expect(executions).toBe(1);
      expect(failure).not.toBeInstanceOf(WorkEngineCommandError);
      expect(failure.name).toBe('AbortError');
    },
  );

  // A request dropped while the engine holds its command (queued behind a collection run, say) must
  // reach the engine as a cancel of that exact command, through the entry point, the live port and
  // the engine command helper: a queued command the engine drops never runs.
  test.each([
    {
      expected: {
        action: 'read-only-review',
        candidateId: START_INPUT.candidateId,
        command: 'start-review-attempt',
        target: { desktopSessionId: null, harness: 'claude', sourceSessionId: 'session-a' },
      },
      operation: 'start',
      run: (request: Request, execute: EngineExecute) =>
        startWorkAttemptFromRequestForServer(request, START_INPUT, execute, 'live'),
    },
    {
      expected: { attemptId: 'attempt-lost', command: 'release-review-reservation' },
      operation: 'release',
      run: (request: Request, execute: EngineExecute) =>
        releaseWorkAttemptReservationFromRequestForServer(request, { attemptId: 'attempt-lost' }, execute, 'live'),
    },
    {
      expected: { attemptId: 'attempt-1', command: 'stop-review-attempt' },
      operation: 'stop',
      run: (request: Request, execute: EngineExecute) =>
        stopWorkAttemptFromRequestForServer(request, { attemptId: 'attempt-1' }, execute, 'live'),
    },
  ] as const)(
    'cancels the engine $operation command it was waiting on when the request is cancelled',
    async ({ expected, operation, run }) => {
      const admittedIds: string[] = [];
      let signalAdmitted: () => void = () => undefined;
      const admitted = new Promise<void>((resolve) => {
        signalAdmitted = resolve;
      });
      // Accepts the command and never completes it, like an engine busy with another command.
      const adapter = createInMemoryUsageEngineControlClient({
        execute: (_command, commandId) => {
          admittedIds.push(commandId);
          signalAdmitted();
          return parseUsageEngineCommandResult({
            admission: 'accepted',
            commandId,
            instanceId: ENGINE_INSTANCE_ID,
            ok: true,
            protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
          });
        },
        status: readyEngineStatus(),
      });
      try {
        const controller = new AbortController();
        const pending = run(trustedRequest(operation, controller.signal), (command, options) =>
          executeUsageEngineCommandToCompletion(adapter.client, command, options),
        );
        // A call that settles before the engine admits its command fails here with its own outcome,
        // and one that never reaches the engine fails at the bound instead of hanging.
        const admission = await settledWithin(
          Promise.race([
            admitted,
            pending.then(() => {
              throw new Error(`The ${operation} call resolved before the engine admitted its command.`);
            }),
          ]),
          CANCELLATION_BOUND_MS,
        );
        expect(admission).toEqual({ kind: 'resolved' });
        controller.abort();
        const outcome = await settledWithin(pending, CANCELLATION_BOUND_MS);
        expect(outcome.kind).toBe('rejected');
        const failure = outcome.kind === 'rejected' ? outcome.error : undefined;
        if (!(failure instanceof Error)) {
          throw new Error(`Expected the ${operation} call to reject with an Error.`);
        }
        expect(failure).not.toBeInstanceOf(WorkEngineCommandError);
        expect(failure.name).toBe('AbortError');
        expect(adapter.commands as unknown).toEqual([expected]);
        expect(admittedIds).toHaveLength(1);
        expect(adapter.cancellations).toEqual(admittedIds);
      } finally {
        adapter.dispose();
      }
    },
  );
});
