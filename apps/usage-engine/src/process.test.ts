import { describe, expect, test } from 'bun:test';
import {
  parseUsageEngineCommandCancellationResult,
  parseUsageEngineCommandCompletion,
  parseUsageEngineCommandRequest,
  parseUsageEngineForegroundOutcome,
  parseUsageEngineStatus,
  USAGE_ENGINE_PROTOCOL_VERSION,
  type UsageEngineCommandCompletion,
  type UsageEngineEvent,
} from '@ai-usage/usage-engine-control';
import { createUsageEngineBearerToken } from '@ai-usage/usage-engine-control/node';
import type { UsageEngineRuntimeHost } from '@ai-usage/usage-engine-runtime';
import { createInitialUsageEngineSourceControlView } from '@ai-usage/usage-engine-runtime';
import {
  createUsageEngineProcess,
  type UsageEngineBackupReport,
  type UsageEngineCheckReport,
  UsageEngineCommandError,
  type UsageEngineProcessDependencies,
  type UsageEngineProcessPaths,
  type UsageEngineTerminationSignal,
} from './process';

// A bound on settling, not a performance target; a blocked operation never settles.
const SETTLE_BOUND_MS = 5000;

const INSTANCE_ID = '11111111-1111-4111-8111-111111111111';
const TOKEN = createUsageEngineBearerToken('a'.repeat(43));
const NOW = '2026-07-29T12:00:00.000Z';
const paths: UsageEngineProcessPaths = {
  configCwd: '/synthetic/config',
  databasePath: '/synthetic/store.sqlite',
  homeDirectory: '/synthetic/home',
  inboxDirectory: '/synthetic/inbox',
  operatorCwd: '/synthetic/operator',
  stateDirectory: '/synthetic/state',
  temporaryRoot: '/synthetic/tmp',
};

const deferred = <Value>() => {
  let resolve: ((value: Value | PromiseLike<Value>) => void) | undefined;
  let reject: ((reason?: unknown) => void) | undefined;
  const promise = new Promise<Value>((resolver, rejecter) => {
    resolve = resolver;
    reject = rejecter;
  });
  return { promise, reject: (reason?: unknown) => reject?.(reason), resolve: (value: Value) => resolve?.(value) };
};

const completion: UsageEngineCommandCompletion = parseUsageEngineCommandCompletion({
  command: 'publish',
  commandId: 'command-1',
  completedAt: NOW,
  output: {
    kind: 'publication',
    publication: { publishedAt: NOW, revision: 'revision-a' },
  },
  state: 'succeeded',
});

const createRuntime = (trace: string[], overrides: Partial<UsageEngineRuntimeHost> = {}): UsageEngineRuntimeHost => ({
  cancelCommand: (commandId) =>
    Promise.resolve(
      parseUsageEngineCommandCancellationResult({
        commandId,
        disposition: 'cancelled',
        instanceId: INSTANCE_ID,
        protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
      }),
    ),
  changes: () => ({
    [Symbol.asyncIterator]: (): AsyncIterator<UsageEngineEvent> => ({
      next: () => Promise.resolve({ done: true, value: undefined }),
    }),
  }),
  dispose: () => {
    trace.push('runtime-dispose');
    return Promise.resolve();
  },
  disposeRetainingWriterLease: () => {
    trace.push('runtime-retain-dispose');
    return Promise.resolve();
  },
  execute: async (command) => await createRuntime(trace).executeCommand(command, 'generated-command'),
  executeCommand: (_command, commandId) => {
    trace.push(`execute:${commandId}`);
    return Promise.resolve({
      admission: 'accepted' as const,
      commandId: commandId as typeof completion.commandId,
      instanceId: INSTANCE_ID as ReturnType<typeof parseUsageEngineStatus>['instanceId'],
      ok: true as const,
      protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
    });
  },
  start: () => {
    trace.push('runtime-start');
    return Promise.resolve();
  },
  status: () =>
    Promise.resolve(
      parseUsageEngineStatus({
        currentPublication: null,
        degradedReason: null,
        generatedAt: NOW,
        generation: 1,
        instanceId: INSTANCE_ID,
        protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
        readiness: 'ready',
        sourceControl: createInitialUsageEngineSourceControlView(INSTANCE_ID, new Date(NOW)),
        storeSchemaVersion: 14,
      }),
    ),
  waitForCommand: (commandId) => {
    trace.push(`wait:${commandId}`);
    return Promise.resolve(completion);
  },
  waitForIdle: () => Promise.resolve(),
  ...overrides,
});

const checkReport: UsageEngineCheckReport = {
  lock: { state: 'absent' },
  ok: true,
  rendezvous: { state: 'absent' },
  store: { machineFleetGeneration: 0, state: 'compatible', usageStoreGeneration: 0 },
};

const createDependencies = (
  trace: string[],
  output: string[],
  overrides: Partial<UsageEngineProcessDependencies> = {},
): UsageEngineProcessDependencies => ({
  backup: () => Promise.reject(new Error('backup was not expected')),
  check: () => Promise.resolve(checkReport),
  createInstanceId: () => INSTANCE_ID,
  createRuntime: () => createRuntime(trace),
  createToken: () => TOKEN,
  reportCleanupFailure: (resource) => trace.push(`cleanup-failure:${resource}`),
  publishRendezvous: ({ port, targetId, token }) => {
    trace.push(`rendezvous:${port}:${token === TOKEN}`);
    return Promise.resolve({
      instanceId: INSTANCE_ID as never,
      path: '/synthetic/state/rendezvous.json',
      port,
      remove: () => {
        trace.push('rendezvous-remove');
        return Promise.resolve();
      },
      targetId,
      token,
    });
  },
  startControlServer: ({ hostname, port, token }) => {
    trace.push(`server:${hostname}:${port}:${token === TOKEN}`);
    return Promise.resolve({
      dispose: () => {
        trace.push('server-dispose');
        return Promise.resolve();
      },
      hostname: '127.0.0.1' as const,
      port: 41_052,
    });
  },
  writeOutput: (line) => output.push(line),
  ...overrides,
});

describe('usage engine process lifecycle', () => {
  test('serves after runtime startup and cleans rendezvous, server, then runtime on signal', async () => {
    const trace: string[] = [];
    const output: string[] = [];
    const termination = deferred<UsageEngineTerminationSignal>();
    const ready = deferred<void>();
    const dependencies = createDependencies(trace, output, {
      publishRendezvous: async (input) => {
        const publication = await createDependencies(trace, output).publishRendezvous(input);
        ready.resolve();
        return publication;
      },
    });
    const processHost = createUsageEngineProcess(dependencies);
    const running = processHost.run({ mode: { mode: 'serve', port: 0 }, paths, termination: termination.promise });

    await ready.promise;
    termination.resolve('SIGTERM');

    await expect(running).resolves.toBe(0);
    expect(trace).toEqual([
      'runtime-start',
      'server:127.0.0.1:0:true',
      'rendezvous:41052:true',
      'rendezvous-remove',
      'server-dispose',
      'runtime-dispose',
    ]);
    expect(output).toEqual([]);
  });

  test('does not start later serve phases when termination wins runtime startup', async () => {
    const trace: string[] = [];
    const output: string[] = [];
    const termination = deferred<UsageEngineTerminationSignal>();
    const startup = deferred<void>();
    const runtime = createRuntime(trace, {
      start: async () => {
        trace.push('runtime-start');
        await startup.promise;
      },
    });
    const processHost = createUsageEngineProcess(createDependencies(trace, output, { createRuntime: () => runtime }));
    const running = processHost.run({ mode: { mode: 'serve', port: 0 }, paths, termination: termination.promise });
    await Promise.resolve();
    termination.resolve('SIGINT');
    startup.resolve();

    await expect(running).resolves.toBe(0);
    expect(trace).toEqual(['runtime-start', 'runtime-dispose']);
  });

  test('waits for an in-flight rendezvous publication on a single signal and releases the writer lease', async () => {
    const trace: string[] = [];
    const output: string[] = [];
    const termination = deferred<UsageEngineTerminationSignal>();
    const forcedTermination = deferred<UsageEngineTerminationSignal>();
    const publicationStarted = deferred<void>();
    const publicationFinished = deferred<void>();
    const dependencies = createDependencies(trace, output, {
      publishRendezvous: async (input) => {
        // The file is already visible to clients while publication still validates it.
        const publication = await createDependencies(trace, output).publishRendezvous(input);
        publicationStarted.resolve();
        await publicationFinished.promise;
        return publication;
      },
    });
    const running = createUsageEngineProcess(dependencies).run({
      forcedTermination: forcedTermination.promise,
      mode: { mode: 'serve', port: 0 },
      paths,
      termination: termination.promise,
    });
    await publicationStarted.promise;
    termination.resolve('SIGTERM');
    // Let shutdown observe the publication as still in flight before it completes.
    await Bun.sleep(5);
    publicationFinished.resolve();

    await expect(running).resolves.toBe(0);
    expect(trace).toEqual([
      'runtime-start',
      'server:127.0.0.1:0:true',
      'rendezvous:41052:true',
      'rendezvous-remove',
      'server-dispose',
      'runtime-dispose',
    ]);
  });

  test('retains the writer lease when rendezvous removal cannot be proven', async () => {
    const trace: string[] = [];
    const output: string[] = [];
    const termination = deferred<UsageEngineTerminationSignal>();
    const ready = deferred<void>();
    const dependencies = createDependencies(trace, output, {
      publishRendezvous: async (input) => {
        const rendezvous = await createDependencies(trace, output).publishRendezvous(input);
        ready.resolve();
        return {
          ...rendezvous,
          remove: () => {
            trace.push('rendezvous-remove-failed');
            return Promise.reject(new Error('injected rendezvous removal failure'));
          },
        };
      },
    });
    const running = createUsageEngineProcess(dependencies).run({
      mode: { mode: 'serve', port: 0 },
      paths,
      termination: termination.promise,
    });
    await ready.promise;
    termination.resolve('SIGTERM');

    await expect(running).rejects.toThrow('could not clean up every owned resource');
    expect(trace).toContain('runtime-retain-dispose');
    expect(trace).not.toContain('runtime-dispose');
  });

  test('releases the writer lease when control server startup rejects', async () => {
    const trace: string[] = [];
    const output: string[] = [];
    const processHost = createUsageEngineProcess(
      createDependencies(trace, output, {
        startControlServer: () => {
          trace.push('server-start-failed');
          return Promise.reject(new Error('injected server startup failure'));
        },
      }),
    );

    await expect(
      processHost.run({ mode: { mode: 'serve', port: 0 }, paths, termination: new Promise(() => undefined) }),
    ).rejects.toThrow('injected server startup failure');
    expect(trace).toEqual(['runtime-start', 'server-start-failed', 'runtime-dispose']);
  });

  test('releases the writer lease when rendezvous publication rejects', async () => {
    const trace: string[] = [];
    const output: string[] = [];
    const processHost = createUsageEngineProcess(
      createDependencies(trace, output, {
        publishRendezvous: () => {
          trace.push('rendezvous-failed');
          return Promise.reject(new Error('injected rendezvous publication failure'));
        },
      }),
    );

    await expect(
      processHost.run({ mode: { mode: 'serve', port: 0 }, paths, termination: new Promise(() => undefined) }),
    ).rejects.toThrow('injected rendezvous publication failure');
    expect(trace).toEqual([
      'runtime-start',
      'server:127.0.0.1:0:true',
      'rendezvous-failed',
      'server-dispose',
      'runtime-dispose',
    ]);
  });

  test('does not wait forever for a non-cooperative server startup after forced termination', async () => {
    const trace: string[] = [];
    const output: string[] = [];
    const termination = deferred<UsageEngineTerminationSignal>();
    const forcedTermination = deferred<UsageEngineTerminationSignal>();
    const serverStarted = deferred<void>();
    const dependencies = createDependencies(trace, output, {
      startControlServer: () => {
        trace.push('server-start-pending');
        serverStarted.resolve();
        return new Promise(() => undefined);
      },
    });
    const running = createUsageEngineProcess(dependencies).run({
      forcedTermination: forcedTermination.promise,
      mode: { mode: 'serve', port: 0 },
      paths,
      termination: termination.promise,
    });
    await serverStarted.promise;
    termination.resolve('SIGTERM');
    forcedTermination.resolve('SIGTERM');

    await expect(running).resolves.toBe(0);
    expect(trace).toContain('runtime-retain-dispose');
  });

  test('reports a deferred server cleanup failure after terminated startup settles late', async () => {
    const trace: string[] = [];
    const output: string[] = [];
    const termination = deferred<UsageEngineTerminationSignal>();
    const serverStart = deferred<Awaited<ReturnType<UsageEngineProcessDependencies['startControlServer']>>>();
    const dependencies = createDependencies(trace, output, {
      startControlServer: () => serverStart.promise,
    });
    const running = createUsageEngineProcess(dependencies).run({
      mode: { mode: 'serve', port: 0 },
      paths,
      termination: termination.promise,
    });
    await Promise.resolve();
    termination.resolve('SIGTERM');
    await expect(running).resolves.toBe(0);

    serverStart.resolve({
      dispose: () => Promise.reject(new Error('private late server cleanup failure')),
      hostname: '127.0.0.1',
      port: 41_052,
    });
    await Bun.sleep(0);

    expect(trace).toContain('cleanup-failure:control-server');
  });

  test('does not misclassify a deferred server startup rejection as cleanup failure', async () => {
    const trace: string[] = [];
    const output: string[] = [];
    const termination = deferred<UsageEngineTerminationSignal>();
    const serverStart = deferred<Awaited<ReturnType<UsageEngineProcessDependencies['startControlServer']>>>();
    const dependencies = createDependencies(trace, output, {
      startControlServer: () => serverStart.promise,
    });
    const running = createUsageEngineProcess(dependencies).run({
      mode: { mode: 'serve', port: 0 },
      paths,
      termination: termination.promise,
    });
    await Promise.resolve();
    termination.resolve('SIGTERM');
    await expect(running).resolves.toBe(0);

    serverStart.reject(new Error('private late server startup failure'));
    await Bun.sleep(0);

    expect(trace).not.toContain('cleanup-failure:control-server');
  });

  test('does not wait forever for non-cooperative rendezvous removal after forced termination', async () => {
    const trace: string[] = [];
    const output: string[] = [];
    const termination = deferred<UsageEngineTerminationSignal>();
    const forcedTermination = deferred<UsageEngineTerminationSignal>();
    const ready = deferred<void>();
    const removalStarted = deferred<void>();
    const dependencies = createDependencies(trace, output, {
      publishRendezvous: async (input) => {
        const rendezvous = await createDependencies(trace, output).publishRendezvous(input);
        ready.resolve();
        return {
          ...rendezvous,
          remove: () => {
            trace.push('rendezvous-remove-pending');
            removalStarted.resolve();
            return new Promise(() => undefined);
          },
        };
      },
    });
    const running = createUsageEngineProcess(dependencies).run({
      forcedTermination: forcedTermination.promise,
      mode: { mode: 'serve', port: 0 },
      paths,
      termination: termination.promise,
    });
    await ready.promise;
    termination.resolve('SIGTERM');
    await removalStarted.promise;
    forcedTermination.resolve('SIGTERM');

    const outcome = await Promise.race([
      running.then((exitCode) => ({ exitCode, kind: 'completed' as const })),
      Bun.sleep(SETTLE_BOUND_MS).then(() => ({ kind: 'timed-out' as const })),
    ]);
    expect(outcome).toEqual({ exitCode: 0, kind: 'completed' });
    expect(trace).toContain('runtime-retain-dispose');
  });

  test('does not wait forever for non-cooperative server disposal after forced termination', async () => {
    const trace: string[] = [];
    const output: string[] = [];
    const termination = deferred<UsageEngineTerminationSignal>();
    const forcedTermination = deferred<UsageEngineTerminationSignal>();
    const ready = deferred<void>();
    const serverDisposalStarted = deferred<void>();
    const dependencies = createDependencies(trace, output, {
      publishRendezvous: async (input) => {
        const rendezvous = await createDependencies(trace, output).publishRendezvous(input);
        ready.resolve();
        return rendezvous;
      },
      startControlServer: () =>
        Promise.resolve({
          dispose: () => {
            trace.push('server-dispose-pending');
            serverDisposalStarted.resolve();
            return new Promise(() => undefined);
          },
          hostname: '127.0.0.1' as const,
          port: 41_052,
        }),
    });
    const running = createUsageEngineProcess(dependencies).run({
      forcedTermination: forcedTermination.promise,
      mode: { mode: 'serve', port: 0 },
      paths,
      termination: termination.promise,
    });
    await ready.promise;
    termination.resolve('SIGTERM');
    await serverDisposalStarted.promise;
    forcedTermination.resolve('SIGTERM');

    const outcome = await Promise.race([
      running.then((exitCode) => ({ exitCode, kind: 'completed' as const })),
      Bun.sleep(SETTLE_BOUND_MS).then(() => ({ kind: 'timed-out' as const })),
    ]);
    expect(outcome).toEqual({ exitCode: 0, kind: 'completed' });
    expect(trace).toContain('runtime-retain-dispose');
  });

  test('forces foreground disposal after a second signal', async () => {
    const trace: string[] = [];
    const output: string[] = [];
    const termination = deferred<UsageEngineTerminationSignal>();
    const forcedTermination = deferred<UsageEngineTerminationSignal>();
    const waiting = deferred<void>();
    const disposalStarted = deferred<void>();
    const runtime = createRuntime(trace, {
      dispose: () => {
        trace.push('runtime-dispose-pending');
        disposalStarted.resolve();
        return new Promise(() => undefined);
      },
      disposeRetainingWriterLease: () => {
        trace.push('runtime-retain-dispose');
        return Promise.resolve();
      },
      waitForCommand: () => {
        waiting.resolve();
        return new Promise(() => undefined);
      },
    });
    const request = parseUsageEngineCommandRequest({
      command: { command: 'publish' },
      commandId: 'command-1',
      protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
    });
    const running = createUsageEngineProcess(createDependencies(trace, output, { createRuntime: () => runtime })).run({
      forcedTermination: forcedTermination.promise,
      mode: { mode: 'once', request },
      paths,
      termination: termination.promise,
    });
    await waiting.promise;
    termination.resolve('SIGTERM');
    await disposalStarted.promise;
    forcedTermination.resolve('SIGTERM');

    const outcome = await Promise.race([
      running.then((exitCode) => ({ exitCode, kind: 'completed' as const })),
      Bun.sleep(SETTLE_BOUND_MS).then(() => ({ kind: 'timed-out' as const })),
    ]);
    expect(outcome).toEqual({ exitCode: 143, kind: 'completed' });
    expect(trace).toContain('runtime-retain-dispose');
  });

  test('reports a runtime disposal rejection that settles after forced termination', async () => {
    const trace: string[] = [];
    const output: string[] = [];
    const termination = deferred<UsageEngineTerminationSignal>();
    const forcedTermination = deferred<UsageEngineTerminationSignal>();
    const waiting = deferred<void>();
    const disposalStarted = deferred<void>();
    const disposal = deferred<void>();
    const runtime = createRuntime(trace, {
      dispose: () => {
        disposalStarted.resolve();
        return disposal.promise;
      },
      disposeRetainingWriterLease: () => disposal.promise,
      waitForCommand: () => {
        waiting.resolve();
        return new Promise(() => undefined);
      },
    });
    const request = parseUsageEngineCommandRequest({
      command: { command: 'publish' },
      commandId: 'command-1',
      protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
    });
    const running = createUsageEngineProcess(createDependencies(trace, output, { createRuntime: () => runtime })).run({
      forcedTermination: forcedTermination.promise,
      mode: { mode: 'once', request },
      paths,
      termination: termination.promise,
    });
    await waiting.promise;
    termination.resolve('SIGTERM');
    await disposalStarted.promise;
    forcedTermination.resolve('SIGTERM');
    await expect(running).resolves.toBe(143);

    disposal.reject(new Error('private delayed runtime cleanup failure'));
    await Bun.sleep(0);

    expect(trace.filter((entry) => entry === 'cleanup-failure:runtime')).toHaveLength(1);
  });

  test('ignores cleanup reporter failures without creating a shutdown failure', async () => {
    const trace: string[] = [];
    const output: string[] = [];
    const termination = deferred<UsageEngineTerminationSignal>();
    const forcedTermination = deferred<UsageEngineTerminationSignal>();
    const ready = deferred<void>();
    const removalStarted = deferred<void>();
    const removal = deferred<void>();
    const dependencies = createDependencies(trace, output, {
      publishRendezvous: async (input) => {
        const rendezvous = await createDependencies(trace, output).publishRendezvous(input);
        ready.resolve();
        return {
          ...rendezvous,
          remove: () => {
            removalStarted.resolve();
            return removal.promise;
          },
        };
      },
      reportCleanupFailure: () => {
        throw new Error('private reporter failure');
      },
    });
    const running = createUsageEngineProcess(dependencies).run({
      forcedTermination: forcedTermination.promise,
      mode: { mode: 'serve', port: 0 },
      paths,
      termination: termination.promise,
    });
    await ready.promise;
    termination.resolve('SIGTERM');
    await removalStarted.promise;
    forcedTermination.resolve('SIGTERM');
    await expect(running).resolves.toBe(0);

    removal.reject(new Error('private late rendezvous cleanup failure'));
    await Bun.sleep(0);
  });

  test('reports rendezvous and server cleanup rejections that settle after forced termination', async () => {
    const trace: string[] = [];
    const output: string[] = [];
    const termination = deferred<UsageEngineTerminationSignal>();
    const forcedTermination = deferred<UsageEngineTerminationSignal>();
    const ready = deferred<void>();
    const removalStarted = deferred<void>();
    const removal = deferred<void>();
    const serverDisposal = deferred<void>();
    const dependencies = createDependencies(trace, output, {
      publishRendezvous: async (input) => {
        const rendezvous = await createDependencies(trace, output).publishRendezvous(input);
        ready.resolve();
        return {
          ...rendezvous,
          remove: () => {
            removalStarted.resolve();
            return removal.promise;
          },
        };
      },
      startControlServer: () =>
        Promise.resolve({
          dispose: () => serverDisposal.promise,
          hostname: '127.0.0.1' as const,
          port: 41_052,
        }),
    });
    const running = createUsageEngineProcess(dependencies).run({
      forcedTermination: forcedTermination.promise,
      mode: { mode: 'serve', port: 0 },
      paths,
      termination: termination.promise,
    });
    await ready.promise;
    termination.resolve('SIGTERM');
    await removalStarted.promise;
    forcedTermination.resolve('SIGTERM');
    await expect(running).resolves.toBe(0);
    expect(trace).not.toContain('cleanup-failure:rendezvous');
    expect(trace).not.toContain('cleanup-failure:control-server');

    removal.reject(new Error('private late rendezvous cleanup failure'));
    serverDisposal.reject(new Error('private late server cleanup failure'));
    await Bun.sleep(0);

    expect(trace.filter((entry) => entry === 'cleanup-failure:rendezvous')).toHaveLength(1);
    expect(trace.filter((entry) => entry === 'cleanup-failure:control-server')).toHaveLength(1);
  });

  test('waits for the exact foreground completion and starts no control server or rendezvous', async () => {
    const trace: string[] = [];
    const output: string[] = [];
    const processHost = createUsageEngineProcess(createDependencies(trace, output));
    const request = parseUsageEngineCommandRequest({
      command: { command: 'publish' },
      commandId: 'command-1',
      protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
    });

    await expect(
      processHost.run({ mode: { mode: 'once', request }, paths, termination: new Promise(() => undefined) }),
    ).resolves.toBe(0);

    expect(trace).toEqual(['runtime-start', 'execute:command-1', 'wait:command-1', 'runtime-dispose']);
    expect(parseUsageEngineForegroundOutcome(JSON.parse(output[0] ?? 'null'))).toMatchObject({
      completion: { commandId: 'command-1', state: 'succeeded' },
      kind: 'command-completed',
    });
  });

  test('constructs scheduled serve and bounded foreground runtimes explicitly', async () => {
    const trace: string[] = [];
    const output: string[] = [];
    const runtimeModes: string[] = [];
    const dependencies = createDependencies(trace, output, {
      createRuntime: (input) => {
        runtimeModes.push(input.collectionMode);
        return createRuntime(trace);
      },
    });
    const request = parseUsageEngineCommandRequest({
      command: { command: 'publish' },
      commandId: 'command-1',
      protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
    });

    await createUsageEngineProcess(dependencies).run({
      mode: { mode: 'once', request },
      paths,
      termination: new Promise(() => undefined),
    });
    await createUsageEngineProcess(dependencies).run({
      mode: { mode: 'serve', port: 0 },
      paths,
      termination: Promise.resolve('SIGTERM'),
    });

    expect(runtimeModes).toEqual(['foreground', 'scheduled']);
  });

  test('runs check without constructing runtime, server, token, or rendezvous', async () => {
    const trace: string[] = [];
    const output: string[] = [];
    const processHost = createUsageEngineProcess(
      createDependencies(trace, output, {
        check: (actualPaths) => {
          expect(actualPaths).toEqual(paths);
          trace.push('check');
          return Promise.resolve(checkReport);
        },
        createRuntime: () => {
          throw new Error('check constructed the runtime');
        },
        createToken: () => {
          throw new Error('check created a token');
        },
      }),
    );

    await expect(
      processHost.run({ mode: { mode: 'check' }, paths, termination: new Promise(() => undefined) }),
    ).resolves.toBe(0);
    expect(trace).toEqual(['check']);
    expect(JSON.parse(output[0] ?? 'null')).toEqual(checkReport);
  });

  test('runs backup without a runtime, resolving a relative destination against the operator directory', async () => {
    const backupReport: UsageEngineBackupReport = {
      file: 'usage-store-20261205T100000000Z-schema5-manual.sqlite',
      manifest: {
        bytes: 4096,
        createdAt: '2026-12-05T10:00:00.000Z',
        kind: 'manual',
        sha256: 'a'.repeat(64),
        sourceSchemaVersion: 5,
      },
      ok: true,
    };
    const directories: string[] = [];
    const output: string[] = [];
    const processHost = createUsageEngineProcess(
      createDependencies([], output, {
        backup: (actualPaths, directory) => {
          expect(actualPaths).toEqual(paths);
          directories.push(directory);
          return Promise.resolve(backupReport);
        },
        createRuntime: () => {
          throw new Error('backup constructed the runtime');
        },
        createToken: () => {
          throw new Error('backup created a token');
        },
      }),
    );
    const run = (directory: string) =>
      processHost.run({ mode: { directory, mode: 'backup' }, paths, termination: new Promise(() => undefined) });

    await expect(run('backups/today')).resolves.toBe(0);
    await expect(run('/absolute/backups')).resolves.toBe(0);

    expect(directories).toEqual(['/synthetic/operator/backups/today', '/absolute/backups']);
    expect(output.map((line) => JSON.parse(line))).toEqual([backupReport, backupReport]);
  });

  test('a failed backup writes its typed reason only and exits 1', async () => {
    const output: string[] = [];
    const processHost = createUsageEngineProcess(
      createDependencies([], output, {
        backup: () => Promise.resolve({ ok: false, reason: 'invalid-input' }),
      }),
    );

    await expect(
      processHost.run({
        mode: { directory: '/absolute/backups', mode: 'backup' },
        paths,
        termination: new Promise(() => undefined),
      }),
    ).resolves.toBe(1);
    expect(output).toEqual([JSON.stringify({ ok: false, reason: 'invalid-input' })]);
  });
});

describe('foreground command failures after runtime startup', () => {
  const request = parseUsageEngineCommandRequest({
    command: { command: 'publish' },
    commandId: 'command-1',
    protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
  });

  const runOnceWith = async (
    overrides: Partial<UsageEngineRuntimeHost>,
    termination: Promise<UsageEngineTerminationSignal> = new Promise(() => undefined),
  ): Promise<unknown> => {
    const trace: string[] = [];
    const runtime = createRuntime(trace, overrides);
    try {
      return {
        exitCode: await createUsageEngineProcess(createDependencies(trace, [], { createRuntime: () => runtime })).run({
          mode: { mode: 'once', request },
          paths,
          termination,
        }),
      };
    } catch (error) {
      return error;
    }
  };

  const cause = new Error('private /synthetic/store.sqlite failure');

  for (const operation of ['executeCommand', 'waitForCommand', 'status'] as const) {
    test(`a ${operation} rejection is a command failure carrying its cause`, async () => {
      const failure = await runOnceWith({ [operation]: () => Promise.reject(cause) });

      expect(failure).toBeInstanceOf(UsageEngineCommandError);
      expect((failure as UsageEngineCommandError).cause).toBe(cause);
    });
  }

  test('a runtime disposal rejection after a completed command is a command failure', async () => {
    const failure = await runOnceWith({ dispose: () => Promise.reject(cause) });

    expect(failure).toBeInstanceOf(UsageEngineCommandError);
    expect((failure as UsageEngineCommandError).cause).toBe(cause);
  });

  test('a command failure whose cleanup also fails carries both under one command failure', async () => {
    const cleanup = new Error('private cleanup failure');
    const failure = await runOnceWith({
      dispose: () => Promise.reject(cleanup),
      executeCommand: () => Promise.reject(cause),
    });

    expect(failure).toBeInstanceOf(UsageEngineCommandError);
    const aggregate = (failure as UsageEngineCommandError).cause;
    expect(aggregate).toBeInstanceOf(AggregateError);
    const [first, second] = (aggregate as AggregateError).errors;
    expect(first).toBe(cause);
    expect((second as AggregateError).errors).toEqual([cleanup]);
  });

  test('a runtime start rejection keeps its own error, with or without a cleanup failure', async () => {
    expect(await runOnceWith({ start: () => Promise.reject(cause) })).toBe(cause);

    const failure = await runOnceWith({
      dispose: () => Promise.reject(new Error('private cleanup failure')),
      start: () => Promise.reject(cause),
    });
    expect(failure).not.toBeInstanceOf(UsageEngineCommandError);
    expect((failure as AggregateError).errors[0]).toBe(cause);
  });

  /** A run whose SIGTERM arrives while it waits for its command, after `start()` resolved. */
  const terminatedWhileWaiting = (overrides: Partial<UsageEngineRuntimeHost>): Promise<unknown> => {
    const termination = deferred<UsageEngineTerminationSignal>();
    return runOnceWith(
      {
        ...overrides,
        waitForCommand: () => {
          termination.resolve('SIGTERM');
          return new Promise(() => undefined);
        },
      },
      termination.promise,
    );
  };

  test('a run terminated after start whose cleanup fails is a command failure carrying the cleanup error', async () => {
    const cleanup = new Error('private cleanup failure');
    const failure = await terminatedWhileWaiting({ dispose: () => Promise.reject(cleanup) });

    expect(failure).toBeInstanceOf(UsageEngineCommandError);
    expect((failure as UsageEngineCommandError).cause).toBe(cleanup);
  });

  test('a run terminated after start whose cleanup succeeds exits 143 without a throw', async () => {
    expect(await terminatedWhileWaiting({})).toEqual({ exitCode: 143 });
  });

  test('a completed command whose state is failed still exits 1 without a throw', async () => {
    const failed = parseUsageEngineCommandCompletion({
      command: 'publish',
      commandId: 'command-1',
      completedAt: NOW,
      error: { code: 'command-failed', message: 'Usage engine command failed.' },
      state: 'failed',
    });

    expect(await runOnceWith({ waitForCommand: () => Promise.resolve(failed) })).toEqual({ exitCode: 1 });
  });
});
