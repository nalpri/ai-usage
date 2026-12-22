import { describe, expect, test } from 'bun:test';
import { parseMergePreviewProof } from '@ai-usage/report-core/merge-proof';
import { collectionSourceDefinitions, type SourceControlView } from '@ai-usage/report-core/source-control';
import {
  parseUsageEngineCommandId,
  parseUsageEnginePublicationRevision,
  type UsageEngineCommand,
  type UsageEngineCommandCompletion,
  type UsageEngineEvent,
  type UsageEngineInstanceId,
  type UsageEngineMergePreviewOutput,
} from '@ai-usage/usage-engine-control';
import {
  createInitialUsageEngineSourceControlView,
  createUsageEngineRuntime,
  type RoutingQualificationExecutorRun,
  UsageEngineCommandError,
  type UsageEngineDelegationPort,
  UsageEngineFatalConsistencyError,
  type UsageEngineMergeConfirmTrace,
  type UsageEngineMutationPort,
  type UsageEngineRoutingQualificationPort,
  type UsageEngineRuntimeDependencies,
  UsageEngineSoftSourceError,
  type UsageEngineSourceControlPort,
  UsageEngineStartupError,
} from './runtime';
import { createRuntimeCommandExecutor } from './runtime-command-executor';

// A bound on settling, not a performance target; a blocked operation never settles.
const SETTLE_BOUND_MS = 5000;

const INSTANCE_ID = '11111111-1111-4111-8111-111111111111' as UsageEngineInstanceId;
const COMMAND_ID = '22222222-2222-4222-8222-222222222222';
const FIXED_NOW = new Date('2026-07-29T12:00:00.000Z');
const MERGE_PREVIEW_PROOF = parseMergePreviewProof({
  confirmationToken: `v1.${'b'.repeat(64)}`,
  documentDigest: 'a'.repeat(64),
});

const publishedSourceControl = (generation = 1): SourceControlView => ({
  ...createInitialUsageEngineSourceControlView(INSTANCE_ID, FIXED_NOW),
  generatedAt: FIXED_NOW.toISOString(),
  generation,
  publication: {
    acknowledgedRequestGeneration: 1,
    dirty: false,
    dirtyGeneration: 1,
    lastDurationMs: 2,
    lastOutcome: 'success',
    lastPublishedAt: FIXED_NOW.toISOString(),
    pendingDemand: false,
    publishedGeneration: 1,
    queued: false,
    requestedGeneration: 1,
    revision: 'revision-a',
    rtkCompletedGeneration: 0,
    rtkRequiredGeneration: 0,
    running: false,
  },
});

interface TestSourceControl extends UsageEngineSourceControlPort {
  readonly calls: string[];
  readonly closeChanges: () => void;
  readonly publishSnapshot: (snapshot: SourceControlView) => void;
}

const createTestSourceControl = (initial = publishedSourceControl()): TestSourceControl => {
  const calls: string[] = [];
  const changeClosers = new Set<() => void>();
  const listeners = new Set<(snapshot: SourceControlView) => void>();
  let snapshot = initial;
  return {
    calls,
    changes: (signal) => ({
      [Symbol.asyncIterator]: () => {
        const queue: SourceControlView[] = [];
        let pending: ((result: IteratorResult<SourceControlView>) => void) | undefined;
        const listener = (next: SourceControlView): void => {
          if (pending) {
            const resolve = pending;
            pending = undefined;
            resolve({ done: false, value: next });
            return;
          }
          queue.push(next);
        };
        listeners.add(listener);
        const close = (): void => {
          changeClosers.delete(close);
          listeners.delete(listener);
          pending?.({ done: true, value: undefined });
          pending = undefined;
        };
        changeClosers.add(close);
        signal.addEventListener('abort', close, { once: true });
        return {
          next: () => {
            const next = queue.shift();
            if (next) {
              return Promise.resolve({ done: false as const, value: next });
            }
            if (signal.aborted) {
              return Promise.resolve({ done: true as const, value: undefined });
            }
            return new Promise<IteratorResult<SourceControlView>>((resolve) => {
              pending = resolve;
            });
          },
          return: () => {
            close();
            return Promise.resolve({ done: true as const, value: undefined });
          },
        };
      },
    }),
    closeChanges: () => {
      for (const close of [...changeClosers]) {
        close();
      }
    },
    detectAll: () => {
      calls.push('detect-all');
      return Promise.resolve();
    },
    dispose: () => {
      calls.push('source-dispose');
      return Promise.resolve();
    },
    publish: () => {
      calls.push('publish');
      return Promise.resolve(snapshot);
    },
    publishSnapshot: (next) => {
      snapshot = next;
      for (const listener of listeners) {
        listener(next);
      }
    },
    redetectAndRunSource: (sourceId) => {
      calls.push(`redetect-and-run:${sourceId}`);
      return Promise.resolve(snapshot);
    },
    runAllEnabled: () => {
      calls.push('run-all-enabled');
      return Promise.resolve();
    },
    runSource: (sourceId) => {
      calls.push(`run-source:${sourceId}`);
      return Promise.resolve(snapshot);
    },
    setSourceEnabled: (sourceId, enabled) => {
      calls.push(`set-source:${sourceId}:${enabled}`);
      return Promise.resolve();
    },
    start: () => {
      calls.push('source-start');
      return Promise.resolve(snapshot);
    },
    stopAutonomousCollection: () => {
      calls.push('source-admission-closed');
      return Promise.resolve();
    },
  };
};

const mergePreview: UsageEngineMergePreviewOutput = {
  ...MERGE_PREVIEW_PROOF,
  bundle: {
    generatedAt: '2026-07-30T12:00:00.000Z',
    machineId: 'machine-b',
    machineLabel: 'Peer MacBook',
  },
  bytes: 42,
  kind: 'merge-preview',
  result: {
    deleted: 0,
    fleetChanged: false,
    inserted: 1,
    reactivated: 0,
    superseded: 0,
    unchanged: 0,
    updated: 0,
    warnings: 1,
  },
  rows: 1,
  warningCount: 1,
  warningItems: ['One row was skipped.'],
};

const MERGE_CONFIRM_TRACE: UsageEngineMergeConfirmTrace = {
  documentDigest: 'a'.repeat(64),
  mergeDeleted: 0,
  mergeFleetChanged: true,
  mergeInserted: 2,
  mergeReactivated: 0,
  mergeRows: 3,
  mergeSuperseded: 0,
  mergeUnchanged: 1,
  mergeUpdated: 0,
  mergeWarnings: 0,
  originMachineId: '0b9f3a52-6c1d-4e8f-9a7b-2c3d4e5f6a7b',
};

const createMutationPort = (calls: string[]): UsageEngineMutationPort => ({
  confirmMerge: () => {
    calls.push('confirm-merge');
    return Promise.resolve(MERGE_CONFIRM_TRACE);
  },
  discardFileInput: (command) => {
    calls.push(`discard-${command.command}`);
    return Promise.resolve();
  },
  importCursor: () => {
    calls.push('import-cursor');
    return Promise.resolve({
      alreadyImported: false,
      artifactName: 'fixture-cursor.csv',
      kind: 'cursor-import',
    });
  },
  previewMerge: () => {
    calls.push('preview-merge');
    return Promise.resolve(mergePreview);
  },
  replaceProjectAliases: () => {
    calls.push('replace-project-aliases');
    return Promise.resolve();
  },
  replaceProjectGroups: () => {
    calls.push('replace-project-groups');
    return Promise.resolve();
  },
  replaceProjectGroupsByReference: () => {
    calls.push('replace-project-groups-by-reference');
    return Promise.resolve();
  },
  setCampaignLabelOverride: () => {
    calls.push('set-campaign-label-override');
    return Promise.resolve();
  },
  setMachineLabel: (label) => {
    calls.push('set-machine-label');
    return Promise.resolve({ id: 'machine-a', label });
  },
});

const createDependencies = (
  input: { sourceControl?: TestSourceControl; trace?: string[] } = {},
): UsageEngineRuntimeDependencies => {
  const trace = input.trace ?? [];
  return {
    acquireWriterLease: () => {
      trace.push('lock');
      return Promise.resolve({
        release: () => {
          trace.push('unlock');
          return Promise.resolve();
        },
      });
    },
    initializeStore: () => {
      trace.push('migrate');
      return Promise.resolve(14);
    },
    initialSourceControl: createInitialUsageEngineSourceControlView(INSTANCE_ID, FIXED_NOW),
    instanceId: INSTANCE_ID,
    mutation: createMutationPort(trace),
    now: () => FIXED_NOW,
    publishInitialRevision: () => {
      trace.push('initial-publication');
      return Promise.resolve({ publishedAt: FIXED_NOW.toISOString(), revision: 'revision-a' as never });
    },
    quiesceStore: () => {
      trace.push('quiesce');
      return Promise.resolve();
    },
    recover: () => {
      trace.push('recover');
      return Promise.resolve();
    },
    sourceControl: input.sourceControl ?? createTestSourceControl(),
    validateConfig: () => {
      trace.push('config');
      return Promise.resolve();
    },
  };
};

const nextCompletion = async (
  iterator: AsyncIterator<UsageEngineEvent>,
  commandId = COMMAND_ID,
): Promise<UsageEngineCommandCompletion> => {
  for (let index = 0; index < 10; index += 1) {
    const next = await iterator.next();
    if (next.done) {
      break;
    }
    if (next.value.event === 'command-completed' && next.value.completion.commandId === commandId) {
      return next.value.completion;
    }
  }
  throw new Error(`No completion was emitted for ${commandId}`);
};

test('executes a command without lifecycle ports or handoff cleanup', async () => {
  const calls: string[] = [];
  const { discardFileInput: _discard, ...mutation } = createMutationPort(calls);
  const { detectAll, publish, redetectAndRunSource, runAllEnabled, runSource, setSourceEnabled } =
    createTestSourceControl();
  const execute = createRuntimeCommandExecutor(
    {
      mutation,
      sourceControl: { detectAll, publish, redetectAndRunSource, runAllEnabled, runSource, setSourceEnabled },
    },
    {
      currentPublicationFor: () => null,
      sourceControl: publishedSourceControl,
      withCurrentPublication: (view) => view,
    },
  );
  expect(
    await execute(
      { command: 'preview-merge', input: { filePath: '/synthetic/merge.json', kind: 'operator-file' } },
      new AbortController().signal,
      parseUsageEngineCommandId(COMMAND_ID),
    ),
  ).toEqual(mergePreview);
  expect(calls).toEqual(['preview-merge']);
});

describe('usage engine runtime', () => {
  test('acquires one writer lease before migration and starts collection only after recovery and initial publication', async () => {
    const trace: string[] = [];
    const sourceControl = createTestSourceControl();
    const runtime = createUsageEngineRuntime(createDependencies({ sourceControl, trace }));

    await Promise.all([runtime.start(), runtime.start()]);

    expect(trace).toEqual(['lock', 'migrate', 'config', 'recover', 'initial-publication']);
    expect(sourceControl.calls).toEqual(['source-start']);
    expect(await runtime.status()).toMatchObject({
      currentPublication: { revision: 'revision-a' },
      readiness: 'ready',
      storeSchemaVersion: 14,
    });

    await Promise.all([runtime.dispose(), runtime.dispose()]);
    expect(sourceControl.calls).toEqual(['source-start', 'source-admission-closed', 'source-dispose']);
    expect(trace.slice(-2)).toEqual(['quiesce', 'unlock']);
  });

  test('serializes commands, coalesces a retried command ID, and emits bounded terminal completion', async () => {
    const trace: string[] = [];
    const sourceControl = createTestSourceControl();
    const runtime = createUsageEngineRuntime(createDependencies({ sourceControl, trace }));
    await runtime.start();
    const events = runtime.changes()[Symbol.asyncIterator]();
    const command: UsageEngineCommand = { command: 'set-machine-label', label: 'Workstation' };

    const accepted = await runtime.executeCommand(command, COMMAND_ID);
    const coalesced = await runtime.executeCommand(command, COMMAND_ID);
    const completion = await nextCompletion(events);

    expect(accepted).toMatchObject({ admission: 'accepted', commandId: COMMAND_ID, ok: true });
    expect(coalesced).toMatchObject({ admission: 'coalesced', commandId: COMMAND_ID, ok: true });
    expect(completion).toMatchObject({ command: 'set-machine-label', state: 'succeeded' });
    expect(trace.filter((entry) => entry === 'set-machine-label')).toHaveLength(1);
    expect(sourceControl.calls.filter((entry) => entry === 'publish')).toHaveLength(1);
    expect(await runtime.waitForCommand(COMMAND_ID)).toEqual(completion);

    await events.return?.();
    await runtime.dispose();
  });

  test('cancels a queued command once, cleans its handoff, and coalesces retries to the aborted completion', async () => {
    let releaseActive: (() => void) | undefined;
    let signalActiveStarted: (() => void) | undefined;
    const activeStarted = new Promise<void>((resolve) => {
      signalActiveStarted = resolve;
    });
    const activeBlocked = new Promise<void>((resolve) => {
      releaseActive = resolve;
    });
    const trace: string[] = [];
    const baseSourceControl = createTestSourceControl();
    const sourceControl: TestSourceControl = {
      ...baseSourceControl,
      detectAll: async () => {
        signalActiveStarted?.();
        await activeBlocked;
      },
    };
    const runtime = createUsageEngineRuntime(createDependencies({ sourceControl, trace }));
    await runtime.start();
    await runtime.executeCommand({ command: 'detect-all' }, 'active-command');
    await activeStarted;
    const queuedCommand = {
      command: 'preview-merge' as const,
      input: { handoffId: 'queued-cancellation-upload' as never, kind: 'inbox-handoff' as const },
    };
    await runtime.executeCommand(queuedCommand, 'queued-command');

    expect(await runtime.cancelCommand('queued-command')).toMatchObject({ disposition: 'cancelled' });
    const completion = await runtime.waitForCommand('queued-command');
    expect(completion).toMatchObject({ error: { code: 'aborted' }, state: 'failed' });
    expect(await runtime.executeCommand(queuedCommand, 'queued-command')).toMatchObject({ admission: 'coalesced' });
    expect(await runtime.cancelCommand('queued-command')).toMatchObject({ disposition: 'already-completed' });
    releaseActive?.();
    await runtime.waitForCommand('active-command');
    await runtime.dispose();

    expect(trace.filter((entry) => entry === 'discard-preview-merge')).toHaveLength(1);
    expect(trace).not.toContain('preview-merge');
  });

  test('removes a queued policy command without interrupting the active policy mutation', async () => {
    let releaseCollection: (() => void) | undefined;
    let releasePolicy: (() => void) | undefined;
    let signalCollectionStarted: (() => void) | undefined;
    let signalPolicyStarted: (() => void) | undefined;
    const collectionStarted = new Promise<void>((resolve) => {
      signalCollectionStarted = resolve;
    });
    const collectionBlocked = new Promise<void>((resolve) => {
      releaseCollection = resolve;
    });
    const policyStarted = new Promise<void>((resolve) => {
      signalPolicyStarted = resolve;
    });
    const policyBlocked = new Promise<void>((resolve) => {
      releasePolicy = resolve;
    });
    let policyCalls = 0;
    const baseSourceControl = createTestSourceControl();
    const sourceControl: TestSourceControl = {
      ...baseSourceControl,
      runSource: async () => {
        signalCollectionStarted?.();
        await collectionBlocked;
        return publishedSourceControl();
      },
      setSourceEnabled: async () => {
        policyCalls += 1;
        if (policyCalls === 1) {
          signalPolicyStarted?.();
          await policyBlocked;
        }
      },
    };
    const runtime = createUsageEngineRuntime(createDependencies({ sourceControl }));
    await runtime.start();
    await runtime.executeCommand({ command: 'run-source', sourceId: 'codex.sessions' }, 'active-collection');
    await collectionStarted;
    const policyCommand = {
      command: 'set-source-enabled' as const,
      enabled: false,
      sourceId: 'codex.sessions' as const,
    };
    await runtime.executeCommand(policyCommand, 'active-policy');
    await policyStarted;
    await runtime.executeCommand(policyCommand, 'queued-policy');

    expect(await runtime.cancelCommand('queued-policy')).toMatchObject({ disposition: 'cancelled' });
    expect(await runtime.waitForCommand('queued-policy')).toMatchObject({
      error: { code: 'aborted' },
      state: 'failed',
    });
    expect(policyCalls).toBe(1);
    releasePolicy?.();
    expect(await runtime.waitForCommand('active-policy')).toMatchObject({ state: 'succeeded' });
    releaseCollection?.();
    await runtime.waitForCommand('active-collection');
    await runtime.dispose();
  });

  test('aborts an active interruptible command and admits the next command', async () => {
    let signalRunStarted: (() => void) | undefined;
    const runStarted = new Promise<void>((resolve) => {
      signalRunStarted = resolve;
    });
    let observedAbort = false;
    const baseSourceControl = createTestSourceControl();
    const sourceControl: TestSourceControl = {
      ...baseSourceControl,
      runSource: async (_sourceId, signal) => {
        signalRunStarted?.();
        await new Promise<void>((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () => {
              observedAbort = true;
              reject(new Error('cancelled source run'));
            },
            { once: true },
          );
        });
        return publishedSourceControl();
      },
    };
    const runtime = createUsageEngineRuntime(createDependencies({ sourceControl }));
    await runtime.start();
    await runtime.executeCommand({ command: 'run-source', sourceId: 'codex.sessions' }, 'active-run');
    await runStarted;

    expect(await runtime.cancelCommand('active-run')).toMatchObject({ disposition: 'cancelling' });
    expect(await runtime.waitForCommand('active-run')).toMatchObject({ error: { code: 'aborted' }, state: 'failed' });
    await runtime.executeCommand({ command: 'publish' }, 'next-command');
    expect(await runtime.waitForCommand('next-command')).toMatchObject({ state: 'succeeded' });
    expect(observedAbort).toBe(true);
    await runtime.dispose();
  });

  test('lets an active durable mutation finish coherently when cancellation arrives', async () => {
    let releaseMutation: (() => void) | undefined;
    let signalMutationStarted: (() => void) | undefined;
    const mutationStarted = new Promise<void>((resolve) => {
      signalMutationStarted = resolve;
    });
    const mutationBlocked = new Promise<void>((resolve) => {
      releaseMutation = resolve;
    });
    let mutationSignal: AbortSignal | undefined;
    const dependencies = createDependencies();
    const runtime = createUsageEngineRuntime({
      ...dependencies,
      mutation: {
        ...dependencies.mutation,
        setMachineLabel: async (label, signal) => {
          mutationSignal = signal;
          signalMutationStarted?.();
          await mutationBlocked;
          return { id: 'machine-a', label };
        },
      },
    });
    await runtime.start();
    await runtime.executeCommand({ command: 'set-machine-label', label: 'Workstation' }, 'durable-mutation');
    await mutationStarted;

    expect(await runtime.cancelCommand('durable-mutation')).toMatchObject({ disposition: 'finishing' });
    expect(mutationSignal?.aborted).toBe(false);
    releaseMutation?.();
    expect(await runtime.waitForCommand('durable-mutation')).toMatchObject({ state: 'succeeded' });
    await runtime.dispose();
  });

  test('remembers cancellation that wins the admission race and cleans late file input', async () => {
    const trace: string[] = [];
    const runtime = createUsageEngineRuntime(createDependencies({ trace }));
    await runtime.start();

    expect(await runtime.cancelCommand('pre-cancelled-command')).toMatchObject({ disposition: 'cancelled' });
    const command = {
      command: 'import-cursor' as const,
      input: { handoffId: 'pre-cancelled-upload' as never, kind: 'inbox-handoff' as const },
    };
    expect(await runtime.executeCommand(command, 'pre-cancelled-command')).toMatchObject({
      error: { code: 'aborted' },
      ok: false,
    });
    expect(await runtime.executeCommand(command, 'pre-cancelled-command')).toMatchObject({
      error: { code: 'aborted' },
      ok: false,
    });
    await runtime.dispose();

    expect(trace.filter((entry) => entry === 'discard-import-cursor')).toHaveLength(2);
  });

  test('collects the exact report source batch and preserves soft source failures', async () => {
    const baseSourceControl = createTestSourceControl();
    const failedSourceControl: SourceControlView = {
      ...publishedSourceControl(),
      sources: publishedSourceControl().sources.map((source) =>
        source.id === 'codex.sessions'
          ? {
              ...source,
              availability: 'detected',
              lastOutcome: 'failed',
              reason: { code: 'run-failed', message: 'synthetic soft source failure' },
            }
          : source,
      ),
    };
    const sourceControl: TestSourceControl = {
      ...baseSourceControl,
      runSource: (sourceId) => {
        baseSourceControl.calls.push(`run-source:${sourceId}`);
        return sourceId === 'codex.sessions'
          ? Promise.reject(
              new UsageEngineSoftSourceError({
                reason: 'failed',
                snapshot: failedSourceControl,
                sourceId,
              }),
            )
          : Promise.resolve(publishedSourceControl());
      },
    };
    const runtime = createUsageEngineRuntime(createDependencies({ sourceControl }));
    await runtime.start();
    await runtime.executeCommand(
      { command: 'collect-fresh-report', harness: null, includeCursor: false },
      'fresh-report',
    );

    expect(await runtime.waitForCommand('fresh-report')).toMatchObject({
      command: 'collect-fresh-report',
      output: {
        kind: 'collection',
        sources: expect.arrayContaining([expect.objectContaining({ id: 'codex.sessions', lastOutcome: 'failed' })]),
      },
      state: 'succeeded',
    });
    expect(sourceControl.calls.filter((entry) => entry.startsWith('run-source:'))).toEqual([
      'run-source:claude.sessions',
      'run-source:codex.sessions',
      'run-source:opencode.sessions',
      'run-source:rtk.savings',
    ]);
    await runtime.dispose();
  });

  test('relays review attempt outcomes and fails each command when the port is unavailable', async () => {
    const attemptId = 'attempt-a';
    const start = {
      attempt: { attemptId, reused: false, state: 'running' },
      kind: 'review-attempt',
      refusal: null,
    } as const;
    const stop = { attemptId, kind: 'review-attempt-stop', result: 'requested' } as const;
    const release = {
      attemptId,
      evidence: null,
      kind: 'review-reservation-release',
      pids: [],
      releasedAt: null,
      result: 'not-held',
    } as const;
    const reviewAttempts = {
      releaseReservation: () => Promise.resolve(release),
      start: () => Promise.resolve(start),
      stop: () => Promise.resolve(stop),
    };
    const commands = [
      [
        {
          action: 'read-only-review',
          candidateId: 'declared:["machine-a","claude-code","personal"]',
          command: 'start-review-attempt',
          target: { desktopSessionId: null, harness: 'claude', sourceSessionId: 'session-a' },
        },
        start,
      ],
      [{ attemptId, command: 'stop-review-attempt' }, stop],
      [{ attemptId, command: 'release-review-reservation' }, release],
    ] as const;
    for (const available of [true, false]) {
      const runtime = createUsageEngineRuntime({ ...createDependencies(), ...(available ? { reviewAttempts } : {}) });
      await runtime.start();
      try {
        for (const [command, output] of commands) {
          expect(await runtime.executeCommand(command, command.command)).toMatchObject({ ok: true });
          const completion = await runtime.waitForCommand(command.command);
          if (available) {
            expect(completion).toMatchObject({ command: command.command, output, state: 'succeeded' });
          } else {
            expect(completion).toMatchObject({
              command: command.command,
              error: { code: 'command-failed' },
              state: 'failed',
            });
          }
        }
      } finally {
        await runtime.dispose();
      }
    }
  });

  test('qualifies routing only after observing the executors now, and relays the decision (ADR 0057)', async () => {
    const baseSourceControl = createTestSourceControl();
    const observed: SourceControlView = {
      ...publishedSourceControl(),
      sources: publishedSourceControl().sources.map((source) =>
        source.id === 'executors.capabilities'
          ? { ...source, availability: 'detected', lastFinishedAt: FIXED_NOW.toISOString(), lastOutcome: 'success' }
          : source,
      ),
    };
    const sourceControl: TestSourceControl = {
      ...baseSourceControl,
      runSource: (sourceId) => {
        baseSourceControl.calls.push(`run-source:${sourceId}`);
        return Promise.resolve(observed);
      },
    };
    const runs: RoutingQualificationExecutorRun[] = [];
    const routingQualification: UsageEngineRoutingQualificationPort = {
      qualify: (command, executorRun) => {
        baseSourceControl.calls.push(`qualify:${command.target.sourceSessionId}`);
        runs.push(executorRun);
        return Promise.resolve({
          kind: 'routing-qualification',
          qualification: {
            candidates: [],
            chosenCandidateId: null,
            executors: { outcome: 'success', refreshed: true },
            omittedCandidates: 0,
            qualifiedAt: FIXED_NOW.toISOString(),
            reasons: ['Simulation only: no harness is started and no permission is granted.'],
            recommendation: { candidateId: null, kind: 'none', missing: null },
          },
        });
      },
    };
    const runtime = createUsageEngineRuntime({ ...createDependencies({ sourceControl }), routingQualification });
    await runtime.start();
    const target = { desktopSessionId: null, harness: 'claude', sourceSessionId: 'session-a' };
    await runtime.executeCommand({ command: 'qualify-review-routing', target }, 'qualify');

    expect(await runtime.waitForCommand('qualify')).toMatchObject({
      command: 'qualify-review-routing',
      output: { kind: 'routing-qualification', qualification: { recommendation: { kind: 'none' } } },
      state: 'succeeded',
    });
    expect(
      sourceControl.calls.filter((entry) => entry.startsWith('run-source:') || entry.startsWith('qualify:')),
    ).toEqual(['run-source:executors.capabilities', 'qualify:session-a']);
    expect(runs).toEqual([
      {
        source: expect.objectContaining({ id: 'executors.capabilities', lastOutcome: 'success' }),
        startedAt: FIXED_NOW.toISOString(),
      },
    ]);
    await runtime.dispose();

    const without = createUsageEngineRuntime(createDependencies());
    await without.start();
    await without.executeCommand({ command: 'qualify-review-routing', target }, 'qualify-absent');
    expect(await without.waitForCommand('qualify-absent')).toMatchObject({ state: 'failed' });
    await without.dispose();
  });

  test('relays the delegation commands to their port, observing the executors before a qualification (ADR 0077)', async () => {
    const baseSourceControl = createTestSourceControl();
    const sourceControl: TestSourceControl = {
      ...baseSourceControl,
      runSource: (sourceId) => {
        baseSourceControl.calls.push(`run-source:${sourceId}`);
        return Promise.resolve(publishedSourceControl());
      },
    };
    const calls: string[] = [];
    const delegation: UsageEngineDelegationPort = {
      cancel: (command) => {
        calls.push(`cancel:${command.jobId}`);
        return Promise.resolve({ jobId: command.jobId, kind: 'delegation-cancel', result: 'not-found', state: null });
      },
      qualify: (command, executorRun) => {
        calls.push(`qualify:${command.purpose}:${executorRun.source?.id ?? 'none'}:${executorRun.startedAt}`);
        return Promise.resolve({
          kind: 'delegation-qualification',
          qualification: {
            outcome: 'no-admissible-route',
            qualificationId: '0c1d2e3f-4a5b-4c6d-8e9f-a0b1c2d3e4f5',
            schemaVersion: 1,
          },
        });
      },
      recordEvaluation: (command) => {
        calls.push(`evaluate:${command.author}`);
        return Promise.resolve({ evaluationId: 'evaluation-1', kind: 'delegation-evaluation', refusal: null });
      },
      start: (command) => {
        calls.push(`start:${command.idempotencyKey}`);
        return Promise.resolve({
          job: null,
          kind: 'delegation-start',
          refusal: { message: 'no route', reason: 'no-admissible-route' },
        });
      },
      updateConfig: (command) => {
        calls.push(`config:${command.expectedRevision}`);
        return Promise.resolve({ issues: [], kind: 'delegation-config', result: 'written', revision: 'rev-2' });
      },
    };
    const runtime = createUsageEngineRuntime({ ...createDependencies({ sourceControl }), delegation });
    await runtime.start();
    const request = { action: 'read-only-review', schemaVersion: 1 };
    await runtime.executeCommand({ command: 'qualify-delegation', purpose: 'simulation', request }, 'd-qualify');
    expect(await runtime.waitForCommand('d-qualify')).toMatchObject({
      command: 'qualify-delegation',
      output: { kind: 'delegation-qualification', qualification: { outcome: 'no-admissible-route' } },
      state: 'succeeded',
    });
    await runtime.executeCommand(
      { command: 'start-delegation', idempotencyKey: 'session-a:turn-1', request, selection: { kind: 'abstain' } },
      'd-start',
    );
    expect(await runtime.waitForCommand('d-start')).toMatchObject({
      output: { job: null, kind: 'delegation-start', refusal: { reason: 'no-admissible-route' } },
      state: 'succeeded',
    });
    await runtime.executeCommand({ command: 'cancel-delegation', jobId: 'job-1' }, 'd-cancel');
    expect(await runtime.waitForCommand('d-cancel')).toMatchObject({
      output: { kind: 'delegation-cancel', result: 'not-found' },
      state: 'succeeded',
    });
    await runtime.executeCommand(
      {
        author: 'operator',
        authorLabel: 'web',
        command: 'record-delegation-evaluation',
        evaluation: { kind: 'acceptance', verdict: 'accepted' },
        jobId: 'job-1',
      },
      'd-evaluate',
    );
    expect(await runtime.waitForCommand('d-evaluate')).toMatchObject({
      output: { evaluationId: 'evaluation-1', kind: 'delegation-evaluation' },
      state: 'succeeded',
    });
    await runtime.executeCommand(
      { command: 'update-delegation-config', delegation: {}, expectedRevision: 'rev-1' },
      'd-config',
    );
    expect(await runtime.waitForCommand('d-config')).toMatchObject({
      output: { kind: 'delegation-config', result: 'written', revision: 'rev-2' },
      state: 'succeeded',
    });
    expect(calls).toEqual([
      `qualify:simulation:executors.capabilities:${FIXED_NOW.toISOString()}`,
      'start:session-a:turn-1',
      'cancel:job-1',
      'evaluate:operator',
      'config:rev-1',
    ]);
    // The executors source ran exactly once, before the qualification and for nothing else.
    expect(sourceControl.calls.filter((entry) => entry === 'run-source:executors.capabilities')).toHaveLength(1);
    await runtime.dispose();

    const without = createUsageEngineRuntime(createDependencies());
    await without.start();
    await without.executeCommand({ command: 'cancel-delegation', jobId: 'job-1' }, 'd-absent');
    expect(await without.waitForCommand('d-absent')).toMatchObject({ state: 'failed' });
    await without.dispose();
  });

  test('fails a fresh command when a source publication path throws an unclassified error', async () => {
    const baseSourceControl = createTestSourceControl();
    const sourceControl: TestSourceControl = {
      ...baseSourceControl,
      runSource: (sourceId) => {
        baseSourceControl.calls.push(`run-source:${sourceId}`);
        return Promise.reject(new Error('synthetic publication failure'));
      },
    };
    const runtime = createUsageEngineRuntime(createDependencies({ sourceControl }));
    await runtime.start();
    await runtime.executeCommand(
      { command: 'collect-fresh-report', harness: 'codex', includeCursor: false },
      'fresh-publication-failure',
    );

    expect(await runtime.waitForCommand('fresh-publication-failure')).toMatchObject({
      command: 'collect-fresh-report',
      error: { code: 'command-failed' },
      state: 'failed',
    });
    await runtime.dispose();
  });

  test('honors an explicitly disabled Cursor report selection', async () => {
    const sourceControl = createTestSourceControl();
    const runtime = createUsageEngineRuntime(createDependencies({ sourceControl }));
    await runtime.start();
    await runtime.executeCommand(
      { command: 'collect-fresh-report', harness: 'cursor', includeCursor: false },
      'fresh-report-without-cursor',
    );

    expect(await runtime.waitForCommand('fresh-report-without-cursor')).toMatchObject({
      command: 'collect-fresh-report',
      output: { kind: 'collection', sources: [] },
      state: 'succeeded',
    });
    expect(sourceControl.calls.filter((entry) => entry.startsWith('run-source:'))).toEqual([]);
    await runtime.dispose();
  });

  test.each([
    { command: 'run-source', sourceId: 'codex.sessions' },
    { command: 'collect-fresh-report', harness: 'codex', includeCursor: false },
  ] as const)('applies source policy during the active command %j', async (active) => {
    let releaseRun: (() => void) | undefined;
    let signalRunStarted: (() => void) | undefined;
    const runStarted = new Promise<void>((resolve) => {
      signalRunStarted = resolve;
    });
    const runBlocked = new Promise<void>((resolve) => {
      releaseRun = resolve;
    });
    const baseSourceControl = createTestSourceControl();
    const sourceControl: TestSourceControl = {
      ...baseSourceControl,
      runSource: async (sourceId) => {
        baseSourceControl.calls.push(`run-source:${sourceId}`);
        signalRunStarted?.();
        await runBlocked;
        return publishedSourceControl();
      },
    };
    const runtime = createUsageEngineRuntime(createDependencies({ sourceControl }));
    await runtime.start();
    await runtime.executeCommand(active, 'manual-run');
    await runStarted;
    expect(await runtime.executeCommand(active, 'manual-run')).toMatchObject({ admission: 'coalesced' });
    await runtime.executeCommand(
      { command: 'set-source-enabled', enabled: false, sourceId: 'codex.sessions' },
      'disable-running-source',
    );

    const policyOutcome = await Promise.race([
      runtime.waitForCommand('disable-running-source'),
      Bun.sleep(SETTLE_BOUND_MS).then(() => 'timed-out' as const),
    ]);
    releaseRun?.();

    expect(policyOutcome).toMatchObject({ command: 'set-source-enabled', state: 'succeeded' });
    expect(sourceControl.calls).toContain('set-source:codex.sessions:false');
    await runtime.waitForCommand('manual-run');
    expect(sourceControl.calls.filter((call) => call === 'run-source:codex.sessions')).toHaveLength(1);
    await runtime.dispose();
  });

  test('cleans a distinct incoming handoff rejected by a conflicting command ID', async () => {
    const trace: string[] = [];
    const runtime = createUsageEngineRuntime(createDependencies({ trace }));
    await runtime.start();
    await runtime.executeCommand({ command: 'publish' }, COMMAND_ID);
    await runtime.waitForCommand(COMMAND_ID);

    const rejected = await runtime.executeCommand(
      {
        command: 'import-cursor',
        input: { handoffId: 'conflicting-command-upload' as never, kind: 'inbox-handoff' },
      },
      COMMAND_ID,
    );
    await runtime.dispose();

    expect(rejected).toMatchObject({ error: { code: 'command-rejected' }, ok: false });
    expect(trace).toContain('discard-import-cursor');
  });

  test('does not publish success when shutdown aborts a non-cooperative preview port', async () => {
    let releasePreview: (() => void) | undefined;
    let signalPreviewStarted: (() => void) | undefined;
    const previewStarted = new Promise<void>((resolve) => {
      signalPreviewStarted = resolve;
    });
    const previewBlocked = new Promise<void>((resolve) => {
      releasePreview = resolve;
    });
    const dependencies = createDependencies();
    const runtime = createUsageEngineRuntime({
      ...dependencies,
      mutation: {
        ...dependencies.mutation,
        previewMerge: async () => {
          signalPreviewStarted?.();
          await previewBlocked;
          return mergePreview;
        },
      },
    });
    await runtime.start();
    await runtime.executeCommand(
      {
        command: 'preview-merge',
        input: { handoffId: 'active-preview-upload' as never, kind: 'inbox-handoff' },
      },
      'active-preview',
    );
    await previewStarted;

    const disposal = runtime.dispose();
    releasePreview?.();
    const completion = await runtime.waitForCommand('active-preview');
    await disposal;

    expect(completion).toMatchObject({ error: { code: 'aborted' }, state: 'failed' });
  });

  test('preserves queued command completions when disposal aborts admission', async () => {
    let releaseFirst: (() => void) | undefined;
    const firstBlocked = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const trace: string[] = [];
    const baseSourceControl = createTestSourceControl();
    const sourceControl: TestSourceControl = {
      ...baseSourceControl,
      detectAll: async () => {
        trace.push('detect-all');
        await firstBlocked;
      },
    };
    const runtime = createUsageEngineRuntime(createDependencies({ sourceControl, trace }));
    await runtime.start();
    await runtime.executeCommand({ command: 'detect-all' }, 'command-active');
    await runtime.executeCommand({ command: 'publish' }, 'command-queued');

    const disposal = runtime.dispose();
    const queued = await runtime.waitForCommand('command-queued');
    releaseFirst?.();
    await disposal;

    expect(queued).toMatchObject({ commandId: 'command-queued', error: { code: 'aborted' }, state: 'failed' });
  });

  test('aborts an active manual collection during first-phase shutdown', async () => {
    let releaseCollection: (() => void) | undefined;
    let signalCollectionStarted: (() => void) | undefined;
    const collectionStarted = new Promise<void>((resolve) => {
      signalCollectionStarted = resolve;
    });
    const collectionBlocked = new Promise<void>((resolve) => {
      releaseCollection = resolve;
    });
    let observedAbort = false;
    const baseSourceControl = createTestSourceControl();
    const sourceControl: TestSourceControl = {
      ...baseSourceControl,
      runSource: async (sourceId, signal) => {
        baseSourceControl.calls.push(`run-source:${sourceId}`);
        signalCollectionStarted?.();
        await Promise.race([
          collectionBlocked,
          new Promise<void>((_resolve, reject) => {
            const onAbort = (): void => {
              observedAbort = true;
              reject(Object.assign(new Error('collection aborted'), { name: 'AbortError' }));
            };
            signal?.addEventListener('abort', onAbort, { once: true });
          }),
        ]);
        return publishedSourceControl();
      },
    };
    const runtime = createUsageEngineRuntime(createDependencies({ sourceControl }));
    await runtime.start();
    await runtime.executeCommand({ command: 'run-source', sourceId: 'claude.sessions' }, 'active-collection');
    await collectionStarted;

    const disposal = runtime.dispose();
    const outcome = await Promise.race([
      disposal.then(() => 'completed' as const),
      Bun.sleep(SETTLE_BOUND_MS).then(() => 'timed-out' as const),
    ]);
    if (outcome === 'timed-out') {
      releaseCollection?.();
      await disposal;
    }
    const completion = await runtime.waitForCommand('active-collection');

    expect(outcome).toBe('completed');
    expect(observedAbort).toBe(true);
    expect(completion).toMatchObject({ error: { code: 'aborted' }, state: 'failed' });
  });

  test('lets an admitted durable mutation reach its required publication before shutdown', async () => {
    let releaseMutation: (() => void) | undefined;
    let signalMutationStarted: (() => void) | undefined;
    const mutationStarted = new Promise<void>((resolve) => {
      signalMutationStarted = resolve;
    });
    const mutationBlocked = new Promise<void>((resolve) => {
      releaseMutation = resolve;
    });
    const trace: string[] = [];
    const baseSourceControl = createTestSourceControl();
    const sourceControl: TestSourceControl = {
      ...baseSourceControl,
      stopAutonomousCollection: () => {
        baseSourceControl.calls.push('source-admission-closed');
        return Promise.resolve();
      },
    };
    const dependencies = createDependencies({ sourceControl, trace });
    const runtime = createUsageEngineRuntime({
      ...dependencies,
      mutation: {
        ...dependencies.mutation,
        confirmMerge: async (_command, signal) => {
          trace.push('merge-committed');
          signalMutationStarted?.();
          await mutationBlocked;
          if (signal?.aborted) {
            throw new Error('mutation publication chain was interrupted');
          }
          trace.push('handoff-cleanup-complete');
          return MERGE_CONFIRM_TRACE;
        },
      },
    });
    await runtime.start();
    await runtime.executeCommand(
      {
        ...MERGE_PREVIEW_PROOF,
        command: 'confirm-merge',
        input: { filePath: '/synthetic/merge.json', kind: 'operator-file' },
      },
      'durable-command',
    );
    await mutationStarted;
    await runtime.executeCommand(
      {
        command: 'import-cursor',
        input: { handoffId: 'queued-shutdown-upload' as never, kind: 'inbox-handoff' },
      },
      'queued-shutdown-upload',
    );

    const disposal = runtime.dispose();
    await Promise.resolve();
    expect(sourceControl.calls).toContain('source-admission-closed');
    expect(sourceControl.calls).not.toContain('publish');
    releaseMutation?.();
    const completion = await runtime.waitForCommand('durable-command');
    const queuedCompletion = await runtime.waitForCommand('queued-shutdown-upload');
    await disposal;

    expect(completion.state).toBe('succeeded');
    expect(queuedCompletion).toMatchObject({ error: { code: 'aborted' }, state: 'failed' });
    expect(trace).toContain('discard-import-cursor');
    expect(sourceControl.calls).toContain('publish');
    expect(trace.indexOf('handoff-cleanup-complete')).toBeLessThan(trace.indexOf('quiesce'));
    expect(trace.at(-1)).toBe('unlock');
  });

  test('degrades terminally and stops autonomous writers after unreconciled mutation compensation', async () => {
    const trace: string[] = [];
    const sourceControl = createTestSourceControl();
    const dependencies = createDependencies({ sourceControl, trace });
    const runtime = createUsageEngineRuntime({
      ...dependencies,
      mutation: {
        ...dependencies.mutation,
        setMachineLabel: () =>
          Promise.reject(
            new UsageEngineFatalConsistencyError(
              [new Error('config write failed'), new Error('database rollback failed')],
              'Machine state could not be reconciled.',
            ),
          ),
      },
    });
    await runtime.start();
    const fatalAdmission = runtime.executeCommand(
      { command: 'set-machine-label', label: 'New Label' },
      'fatal-command',
    );
    const queuedAdmission = runtime.executeCommand(
      { command: 'replace-project-aliases', projectAliases: [] },
      'queued-after-fatal',
    );
    const queuedUploadAdmission = runtime.executeCommand(
      {
        command: 'import-cursor',
        input: { handoffId: 'queued-fatal-upload' as never, kind: 'inbox-handoff' },
      },
      'queued-upload-after-fatal',
    );
    await Promise.all([fatalAdmission, queuedAdmission, queuedUploadAdmission]);

    const completion = await runtime.waitForCommand('fatal-command');
    const queuedCompletion = await runtime.waitForCommand('queued-after-fatal');
    const queuedUploadCompletion = await runtime.waitForCommand('queued-upload-after-fatal');
    const status = await runtime.status();
    const rejected = await runtime.executeCommand({ command: 'publish' }, 'after-fatal');

    expect(completion.state).toBe('failed');
    expect(status).toMatchObject({
      degradedReason: { code: 'mutation-consistency-unknown' },
      readiness: 'degraded',
    });
    expect(sourceControl.calls).toContain('source-admission-closed');
    expect(queuedCompletion).toMatchObject({ error: { code: 'engine-busy' }, state: 'failed' });
    expect(queuedUploadCompletion).toMatchObject({ error: { code: 'engine-busy' }, state: 'failed' });
    expect(trace).toContain('discard-import-cursor');
    expect(trace).not.toContain('replace-project-aliases');
    expect(rejected).toMatchObject({ error: { code: 'engine-busy' }, ok: false });
    await runtime.disposeRetainingWriterLease();
    expect(trace).not.toContain('unlock');
  });

  test('observes each command with its commandId and puts a confirmed merge trace on the event only', async () => {
    const observed: Array<{
      readonly annotations: unknown;
      readonly command: string;
      readonly commandId: string;
      readonly result: unknown;
    }> = [];
    const runtime = createUsageEngineRuntime({
      ...createDependencies(),
      observeCommand: async (input, operation) => {
        const { annotations, result } = await operation();
        observed.push({ ...input, annotations, result });
        return result;
      },
    });
    await runtime.start();
    await runtime.executeCommand(
      {
        ...MERGE_PREVIEW_PROOF,
        command: 'confirm-merge',
        input: { filePath: '/synthetic/merge.json', kind: 'operator-file' },
      },
      'observed-merge',
    );
    const mergeCompletion = await runtime.waitForCommand('observed-merge');
    await runtime.executeCommand({ command: 'detect-all' }, 'observed-detect');
    await runtime.waitForCommand('observed-detect');
    await runtime.dispose();

    expect(mergeCompletion).toMatchObject({ output: { kind: 'none' }, state: 'succeeded' });
    expect(JSON.stringify(mergeCompletion)).not.toContain('mergeInserted');
    expect(observed).toEqual([
      { annotations: MERGE_CONFIRM_TRACE, command: 'confirm-merge', commandId: 'observed-merge', result: undefined },
      { annotations: undefined, command: 'detect-all', commandId: 'observed-detect', result: undefined },
    ]);
  });

  test('preserves a stale merge confirmation as a typed terminal completion', async () => {
    const trace: string[] = [];
    const dependencies = createDependencies({ trace });
    const runtime = createUsageEngineRuntime({
      ...dependencies,
      mutation: {
        ...dependencies.mutation,
        confirmMerge: () =>
          Promise.reject(
            new UsageEngineCommandError('preview-stale', 'The merge file changed after it was previewed.'),
          ),
      },
    });
    await runtime.start();
    await runtime.executeCommand(
      {
        ...MERGE_PREVIEW_PROOF,
        command: 'confirm-merge',
        input: { filePath: '/synthetic/merge.json', kind: 'operator-file' },
      },
      'stale-confirmation',
    );

    const completion = await runtime.waitForCommand('stale-confirmation');

    expect(completion).toMatchObject({
      error: { code: 'preview-stale', message: 'The merge file changed after it was previewed.' },
      state: 'failed',
    });
    await runtime.dispose();
  });

  test('returns identity-only durable merge success when its independent publication refresh fails', async () => {
    const baseSourceControl = createTestSourceControl();
    const sourceControl: TestSourceControl = {
      ...baseSourceControl,
      publish: () => {
        baseSourceControl.calls.push('publish-failed');
        return Promise.reject(new Error('synthetic publication failure'));
      },
    };
    const runtime = createUsageEngineRuntime(createDependencies({ sourceControl }));
    await runtime.start();
    await runtime.executeCommand(
      {
        ...MERGE_PREVIEW_PROOF,
        command: 'confirm-merge',
        input: { filePath: '/synthetic/merge.json', kind: 'operator-file' },
      },
      'retrying-confirmation',
    );

    const completion = await runtime.waitForCommand('retrying-confirmation');

    expect(completion).toMatchObject({
      command: 'confirm-merge',
      output: { kind: 'none' },
      state: 'succeeded',
    });
    expect(sourceControl.calls).toContain('publish-failed');
    await runtime.dispose();
  });

  test('routes every command family without returning report data through command admission', async () => {
    const trace: string[] = [];
    const sourceControl = createTestSourceControl();
    const runtime = createUsageEngineRuntime(createDependencies({ sourceControl, trace }));
    await runtime.start();
    const commands: UsageEngineCommand[] = [
      { command: 'detect-all' },
      { command: 'run-all-enabled' },
      { command: 'run-source', sourceId: 'codex.sessions' },
      { command: 'publish' },
      { command: 'set-source-enabled', enabled: false, sourceId: 'claude.sessions' },
      { command: 'replace-project-aliases', projectAliases: [] },
      { campaignKey: 'machine-a:codex:root-a', command: 'set-campaign-label-override', label: 'Launch' },
      { command: 'replace-project-groups', projectGroups: [] },
      {
        command: 'replace-project-groups-by-reference',
        projectGroups: [],
        revision: parseUsageEnginePublicationRevision('revision-a'),
      },
      { command: 'collect-fresh-quota' },
      { command: 'import-cursor', input: { filePath: '/synthetic/cursor.csv', kind: 'operator-file' } },
      { command: 'preview-merge', input: { filePath: '/synthetic/merge.json', kind: 'operator-file' } },
      {
        ...MERGE_PREVIEW_PROOF,
        command: 'confirm-merge',
        input: { filePath: '/synthetic/merge.json', kind: 'operator-file' },
      },
    ];

    for (const [index, command] of commands.entries()) {
      const result = await runtime.executeCommand(command, `command-${index}`);
      expect(result).toMatchObject({ ok: true });
    }
    await runtime.waitForIdle();

    expect(sourceControl.calls).toEqual([
      'source-start',
      'detect-all',
      'run-all-enabled',
      'set-source:claude.sessions:false',
      'run-source:codex.sessions',
      'publish',
      'publish',
      'publish',
      'publish',
      // A quota refresh runs every provider-usage source, not a nominated one.
      'run-source:codex.usage-limits',
      'run-source:claude.usage-limits',
      'run-source:opencode.usage-limits',
      'redetect-and-run:cursor.sessions',
      'publish',
    ]);
    expect(trace).toContain('set-campaign-label-override');
    expect(trace).toContain('replace-project-groups');
    expect(trace).toContain('replace-project-groups-by-reference');
    expect(trace).toContain('replace-project-aliases');
    expect(trace).toContain('import-cursor');
    expect(trace).toContain('preview-merge');
    expect(trace).toContain('confirm-merge');
    await runtime.dispose();
  });

  test('publishes source changes with engine identity and stops admitting collection after disposal', async () => {
    const sourceControl = createTestSourceControl();
    const runtime = createUsageEngineRuntime(createDependencies({ sourceControl }));
    await runtime.start();
    const events = runtime.changes()[Symbol.asyncIterator]();

    sourceControl.publishSnapshot(publishedSourceControl(2));
    const event = await events.next();
    expect(event.value).toMatchObject({ event: 'source-control', instanceId: INSTANCE_ID });

    await runtime.dispose();
    const rejected = await runtime.execute({ command: 'run-source', sourceId: collectionSourceDefinitions[0]!.id });
    expect(rejected).toMatchObject({ error: { code: 'engine-busy' }, ok: false });
    expect(sourceControl.calls.filter((entry) => entry.startsWith('run-source'))).toHaveLength(0);
  });

  test('degrades and stops admitting commands when source changes end after readiness', async () => {
    const sourceControl = createTestSourceControl();
    const runtime = createUsageEngineRuntime(createDependencies({ sourceControl }));
    await runtime.start();
    const events = runtime.changes()[Symbol.asyncIterator]();

    sourceControl.closeChanges();

    expect(await events.next()).toMatchObject({
      value: {
        event: 'status',
        status: { degradedReason: { code: 'source-control-unavailable' }, readiness: 'degraded' },
      },
    });
    expect(
      await runtime.execute({ command: 'run-source', sourceId: collectionSourceDefinitions[0]!.id }),
    ).toMatchObject({ error: { code: 'engine-busy' }, ok: false });
    await runtime.dispose();
  });

  test('emits authoritative ready and stopping status transitions', async () => {
    const runtime = createUsageEngineRuntime(createDependencies());
    const events = runtime.changes()[Symbol.asyncIterator]();

    await runtime.start();
    expect(await events.next()).toMatchObject({
      value: { event: 'status', status: { readiness: 'ready' } },
    });

    const disposal = runtime.dispose();
    expect(await events.next()).toMatchObject({
      value: { event: 'status', status: { readiness: 'stopping' } },
    });
    await disposal;
  });

  test('releases the writer lease when startup fails before collection begins', async () => {
    const trace: string[] = [];
    const sourceControl = createTestSourceControl();
    const dependencies: UsageEngineRuntimeDependencies = {
      ...createDependencies({ sourceControl, trace }),
      validateConfig: () => {
        trace.push('config');
        return Promise.reject(new Error('invalid config'));
      },
    };
    const runtime = createUsageEngineRuntime(dependencies);

    const failure = await runtime.start().catch((error: unknown) => error);
    expect(failure).toMatchObject({ name: 'UsageEngineStartupError', phase: 'config-validation' });
    expect(failure).toHaveProperty('cause.message', 'invalid config');
    expect((failure as Error).message).not.toContain('invalid config');

    expect(trace).toEqual(['lock', 'migrate', 'config', 'quiesce', 'unlock']);
    expect(sourceControl.calls).toEqual([]);
  });

  test('stops a source runtime and quiesces the store before unlocking after late startup failure', async () => {
    const trace: string[] = [];
    const sourceControl = createTestSourceControl({
      ...publishedSourceControl(),
      instanceId: '33333333-3333-4333-8333-333333333333',
    });
    const runtime = createUsageEngineRuntime(createDependencies({ sourceControl, trace }));

    const failure = await runtime.start().catch((error: unknown) => error);
    expect(failure).toMatchObject({ name: 'UsageEngineStartupError', phase: 'source-control-start' });
    expect(failure).toHaveProperty(
      'cause.message',
      'Usage engine source-control startup returned another instance identity.',
    );

    expect(sourceControl.calls).toEqual(['source-start', 'source-admission-closed', 'source-dispose']);
    expect(trace).toEqual(['lock', 'migrate', 'config', 'recover', 'initial-publication', 'quiesce', 'unlock']);
  });

  test('names the startup phase whose dependency failed', async () => {
    const phaseOf = async (overrides: Partial<UsageEngineRuntimeDependencies>): Promise<unknown> => {
      const runtime = createUsageEngineRuntime({ ...createDependencies(), ...overrides });
      const failure = await runtime.start().catch((error: unknown) => error);
      return failure instanceof UsageEngineStartupError ? failure.phase : failure;
    };
    const rejecting = () => Promise.reject(new Error('/home/operator/private failure'));

    expect(await phaseOf({ acquireWriterLease: rejecting })).toBe('writer-lease');
    expect(await phaseOf({ initializeStore: rejecting })).toBe('store-initialization');
    expect(await phaseOf({ validateConfig: rejecting })).toBe('config-validation');
    expect(await phaseOf({ recover: rejecting })).toBe('recovery');
    expect(await phaseOf({ publishInitialRevision: rejecting })).toBe('initial-publication');
    expect(await phaseOf({ sourceControl: { ...createTestSourceControl(), start: () => rejecting() } })).toBe(
      'source-control-start',
    );
    const failure = await createUsageEngineRuntime({ ...createDependencies(), recover: rejecting })
      .start()
      .catch((error: unknown) => error);
    expect((failure as Error).message).toBe('Usage engine startup failed during recovery.');
  });

  test('retains the writer lease when source shutdown cannot be proven', async () => {
    const trace: string[] = [];
    const baseSourceControl = createTestSourceControl();
    const sourceControl: TestSourceControl = {
      ...baseSourceControl,
      dispose: () => {
        sourceControl.calls.push('source-dispose');
        return Promise.reject(new Error('source shutdown failed'));
      },
    };
    const runtime = createUsageEngineRuntime(createDependencies({ sourceControl, trace }));
    await runtime.start();

    await expect(runtime.dispose()).rejects.toThrow('could not safely release its writer lease');

    expect(sourceControl.calls).toContain('source-dispose');
    expect(trace).toContain('quiesce');
    expect(trace).not.toContain('unlock');
  });

  test('retains the writer lease when store quiescence cannot be proven', async () => {
    const trace: string[] = [];
    const sourceControl = createTestSourceControl();
    const dependencies: UsageEngineRuntimeDependencies = {
      ...createDependencies({ sourceControl, trace }),
      quiesceStore: () => {
        trace.push('quiesce');
        return Promise.reject(new Error('store quiescence failed'));
      },
    };
    const runtime = createUsageEngineRuntime(dependencies);
    await runtime.start();

    await expect(runtime.dispose()).rejects.toThrow('could not safely release its writer lease');

    expect(sourceControl.calls).toContain('source-dispose');
    expect(trace).toContain('quiesce');
    expect(trace).not.toContain('unlock');
  });

  test('can quiesce owned resources while deliberately retaining the writer lease', async () => {
    const trace: string[] = [];
    const sourceControl = createTestSourceControl();
    const runtime = createUsageEngineRuntime(createDependencies({ sourceControl, trace }));
    await runtime.start();

    await runtime.disposeRetainingWriterLease();

    expect(sourceControl.calls).toContain('source-dispose');
    expect(trace).toContain('quiesce');
    expect(trace).not.toContain('unlock');
  });

  test('unwinds startup when disposal wins a lifecycle race', async () => {
    let releaseMigration: (() => void) | undefined;
    let signalMigrationStarted: (() => void) | undefined;
    const migrationStarted = new Promise<void>((resolve) => {
      signalMigrationStarted = resolve;
    });
    const migrationBlocked = new Promise<void>((resolve) => {
      releaseMigration = resolve;
    });
    const trace: string[] = [];
    const sourceControl = createTestSourceControl();
    const dependencies: UsageEngineRuntimeDependencies = {
      ...createDependencies({ sourceControl, trace }),
      initializeStore: async () => {
        trace.push('migrate');
        signalMigrationStarted?.();
        await migrationBlocked;
        return 14;
      },
    };
    const runtime = createUsageEngineRuntime(dependencies);

    const startup = runtime.start();
    await migrationStarted;
    const disposal = runtime.dispose();
    releaseMigration?.();

    await expect(startup).rejects.toThrow('Usage engine startup was aborted.');
    await disposal;

    expect(trace).toEqual(['lock', 'migrate', 'quiesce', 'unlock']);
    expect(sourceControl.calls).toEqual([]);
    expect(await runtime.status()).toMatchObject({ readiness: 'stopping' });
    await expect(runtime.start()).rejects.toThrow('Usage engine startup was aborted.');
  });
});
