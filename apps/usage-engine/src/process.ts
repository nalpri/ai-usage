import path from 'node:path';
import {
  parseUsageEngineForegroundOutcome,
  USAGE_ENGINE_PROTOCOL_VERSION,
  type UsageEngineForegroundOutcome,
} from '@ai-usage/usage-engine-control';
import {
  type UsageEngineBearerToken,
  type UsageEngineTargetId,
  usageEngineTargetIdFor,
} from '@ai-usage/usage-engine-control/node';
import type { UsageEngineRuntimeHost } from '@ai-usage/usage-engine-runtime';
import type { UsageStoreBackupManifest } from '@ai-usage/usage-engine-runtime/recovery';
import type { UsageStoreErrorReason } from '@ai-usage/usage-store/reader';
import type { UsageEngineControlServer } from './control-server';
import type { UsageEngineProcessMode } from './process-arguments';
import type { PublishedUsageEngineRendezvous } from './rendezvous-file';

export type UsageEngineTerminationSignal = 'SIGINT' | 'SIGTERM';

export interface UsageEngineProcessPaths {
  readonly configCwd: string;
  readonly databasePath: string;
  readonly homeDirectory: string;
  readonly inboxDirectory: string;
  readonly operatorCwd: string;
  readonly stateDirectory: string;
  readonly temporaryRoot: string;
}

export interface UsageEngineCheckReport {
  readonly lock: {
    readonly instanceId?: string;
    readonly pid?: number;
    readonly state: 'absent' | 'live' | 'stale' | 'unsafe';
  };
  readonly ok: boolean;
  readonly rendezvous: {
    readonly instanceId?: string;
    readonly port?: number;
    readonly protocolVersion?: number;
    readonly state: 'absent' | 'mismatched' | 'unsafe' | 'valid';
  };
  readonly store: {
    readonly machineFleetGeneration?: number;
    readonly reason?: string;
    readonly state: 'compatible' | 'unavailable';
    readonly usageStoreGeneration?: number;
  };
}

/** One store backup: the copy's base name and manifest, or the typed reason only (a message carries paths). */
export type UsageEngineBackupReport =
  | { readonly file: string; readonly manifest: UsageStoreBackupManifest; readonly ok: true }
  | { readonly ok: false; readonly reason: UsageStoreErrorReason };

export interface UsageEngineProcessDependencies {
  /** Backs up the store into `directory`, already resolved to an absolute path. */
  readonly backup: (paths: UsageEngineProcessPaths, directory: string) => Promise<UsageEngineBackupReport>;
  readonly check: (paths: UsageEngineProcessPaths) => Promise<UsageEngineCheckReport>;
  readonly createInstanceId: () => string;
  readonly createRuntime: (input: {
    readonly collectionMode: 'foreground' | 'scheduled';
    readonly instanceId: string;
    readonly paths: UsageEngineProcessPaths;
  }) => UsageEngineRuntimeHost;
  readonly createToken: () => UsageEngineBearerToken;
  readonly publishRendezvous: (input: {
    readonly instanceId: string;
    readonly port: number;
    readonly stateDirectory: string;
    readonly targetId: UsageEngineTargetId;
    readonly token: UsageEngineBearerToken;
  }) => Promise<PublishedUsageEngineRendezvous>;
  readonly reportCleanupFailure: (resource: UsageEngineCleanupResource) => void;
  readonly startControlServer: (input: {
    readonly hostname: '127.0.0.1';
    readonly port: number;
    readonly runtime: UsageEngineRuntimeHost;
    readonly token: UsageEngineBearerToken;
  }) => Promise<UsageEngineControlServer>;
  readonly writeOutput: (line: string) => void;
}

export type UsageEngineCleanupResource = 'control-server' | 'rendezvous' | 'runtime';

export interface RunUsageEngineProcessOptions {
  readonly forcedTermination?: Promise<UsageEngineTerminationSignal>;
  readonly mode: UsageEngineProcessMode;
  readonly paths: UsageEngineProcessPaths;
  readonly termination: Promise<UsageEngineTerminationSignal>;
}

export interface UsageEngineProcess {
  readonly run: (options: RunUsageEngineProcessOptions) => Promise<number>;
}

class ProcessTerminated extends Error {
  readonly signal: UsageEngineTerminationSignal;

  constructor(signal: UsageEngineTerminationSignal) {
    super(`Usage engine process received ${signal}.`);
    this.signal = signal;
  }
}

/**
 * A `once` run that failed after `runtime.start()` resolved: while executing or awaiting its command,
 * reading status, or releasing the runtime. Its cause is the original failure (an `AggregateError`
 * when cleanup also failed); the message is fixed and carries no local detail.
 */
export class UsageEngineCommandError extends Error {
  constructor(cause: unknown) {
    super('The usage engine started but its foreground command did not complete cleanly.', { cause });
    this.name = 'UsageEngineCommandError';
  }
}

const waitUnlessTerminated = async <Value>(
  operation: Promise<Value>,
  termination: Promise<UsageEngineTerminationSignal>,
): Promise<Value> => {
  const outcome = await Promise.race([
    operation.then((value) => ({ kind: 'operation' as const, value })),
    termination.then((signal) => ({ kind: 'termination' as const, signal })),
  ]);
  if (outcome.kind === 'termination') {
    throw new ProcessTerminated(outcome.signal);
  }
  return outcome.value;
};

const cleanupError = (failures: unknown[]): AggregateError | undefined =>
  failures.length === 0
    ? undefined
    : new AggregateError(failures, 'The usage engine process could not clean up every owned resource.');

const throwProcessFailure = (failure: unknown, cleanupFailure?: AggregateError): never => {
  if (cleanupFailure) {
    throw new AggregateError([failure, cleanupFailure], 'The usage engine process failed and cleanup was incomplete.');
  }
  throw failure;
};

export const interruptedExitCode = (signal: UsageEngineTerminationSignal): number => (signal === 'SIGINT' ? 130 : 143);

const writeForegroundOutcome = (
  dependencies: UsageEngineProcessDependencies,
  outcomeValue: UsageEngineForegroundOutcome,
): void => {
  const outcome = parseUsageEngineForegroundOutcome(outcomeValue);
  dependencies.writeOutput(JSON.stringify(outcome));
};

const scheduleLateCleanup = <Resource>(
  resource: Promise<Resource>,
  cleanup: (value: Resource) => Promise<void>,
  reportCleanupFailure: () => void,
): void => {
  resource.then(
    async (value) => {
      try {
        await cleanup(value);
      } catch {
        reportCleanupFailure();
      }
    },
    () => undefined,
  );
};

type ProcessCleanupOutcome =
  | { readonly kind: 'completed' }
  | { readonly error: unknown; readonly kind: 'failed' }
  | { readonly kind: 'forced' };

const settleProcessCleanup = async (
  cleanup: () => Promise<void>,
  forcedTermination: Promise<UsageEngineTerminationSignal> | undefined,
  reportCleanupFailure: () => void,
): Promise<ProcessCleanupOutcome> => {
  let operation: Promise<void>;
  try {
    operation = cleanup();
  } catch (error) {
    return { error, kind: 'failed' };
  }
  const settlement = operation.then<ProcessCleanupOutcome, ProcessCleanupOutcome>(
    () => ({ kind: 'completed' }),
    (error: unknown) => ({ error, kind: 'failed' }),
  );
  if (!forcedTermination) {
    return await settlement;
  }
  const outcome = await Promise.race([
    settlement,
    forcedTermination.then((): ProcessCleanupOutcome => ({ kind: 'forced' })),
  ]);
  if (outcome.kind === 'forced') {
    // Shutdown no longer waits for this cleanup, so its late rejection goes to the cleanup reporter.
    operation.then(
      () => undefined,
      () => reportCleanupFailure(),
    );
  }
  return outcome;
};

type TrackedOperationState = 'fulfilled' | 'pending' | 'rejected';

interface TrackedOperation<Value> {
  readonly promise: Promise<Value>;
  readonly state: () => TrackedOperationState;
}

const trackOperation = <Value>(operation: Promise<Value>): TrackedOperation<Value> => {
  let state: TrackedOperationState = 'pending';
  const promise = operation.then(
    (value) => {
      state = 'fulfilled';
      return value;
    },
    (error: unknown) => {
      state = 'rejected';
      throw error;
    },
  );
  return { promise, state: () => state };
};

/**
 * A termination that lands while a startup phase is still in flight waits for that phase to settle,
 * so a clean stop can still release the writer lease. Only a forced termination stops the wait;
 * without one the phase stays pending and the caller keeps its retain-and-clean-up-late path.
 */
const settleUnlessForced = async (
  operation: TrackedOperation<unknown>,
  forcedTermination: Promise<UsageEngineTerminationSignal> | undefined,
): Promise<void> => {
  if (operation.state() !== 'pending' || !forcedTermination) {
    return;
  }
  const settled = operation.promise.then(
    () => undefined,
    () => undefined,
  );
  await Promise.race([settled, forcedTermination.then(() => undefined)]);
};

const disposeRuntimeForProcess = async (
  runtime: UsageEngineRuntimeHost,
  retainWriterLease: boolean,
  forcedTermination?: Promise<UsageEngineTerminationSignal>,
  reportCleanupFailure?: () => void,
): Promise<void> => {
  let cleanupFailureReported = false;
  const reportOnce = (): void => {
    if (cleanupFailureReported) {
      return;
    }
    cleanupFailureReported = true;
    reportCleanupFailure?.();
  };
  const disposal = retainWriterLease ? runtime.disposeRetainingWriterLease() : runtime.dispose();
  if (!forcedTermination) {
    await disposal;
    return;
  }
  const outcome = await Promise.race([
    disposal.then(
      () => ({ kind: 'disposed' as const }),
      (error: unknown) => ({ error, kind: 'failed' as const }),
    ),
    forcedTermination.then(() => ({ kind: 'forced' as const })),
  ]);
  if (outcome.kind === 'failed') {
    throw outcome.error;
  }
  if (outcome.kind === 'forced') {
    disposal.then(
      () => undefined,
      () => reportOnce(),
    );
    runtime.disposeRetainingWriterLease().catch(reportOnce);
  }
};

/** The exit code of a finished `once` run, or the failure it ends with (an interruption is an exit code). */
const settleForegroundRun = (failure: unknown, cleanupFailure: unknown, exitCode: number): number => {
  if (failure instanceof ProcessTerminated) {
    if (cleanupFailure) {
      throw cleanupFailure;
    }
    return interruptedExitCode(failure.signal);
  }
  if (failure) {
    throwProcessFailure(failure, cleanupFailure === undefined ? undefined : cleanupError([cleanupFailure]));
  }
  if (cleanupFailure) {
    throw cleanupFailure;
  }
  return exitCode;
};

export const createUsageEngineProcess = (dependencies: UsageEngineProcessDependencies): UsageEngineProcess => {
  const reportCleanupFailure = (resource: UsageEngineCleanupResource): void => {
    try {
      dependencies.reportCleanupFailure(resource);
    } catch {
      // Cleanup diagnostics must never create another shutdown failure.
    }
  };
  const runServe = async (
    options: RunUsageEngineProcessOptions & { readonly mode: { readonly mode: 'serve'; readonly port: number } },
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
  ) => {
    const instanceId = dependencies.createInstanceId();
    const token = dependencies.createToken();
    const runtime = dependencies.createRuntime({
      collectionMode: 'scheduled',
      instanceId,
      paths: options.paths,
    });
    let server: UsageEngineControlServer | undefined;
    let rendezvous: PublishedUsageEngineRendezvous | undefined;
    let serverStart: TrackedOperation<UsageEngineControlServer> | undefined;
    let rendezvousPublication: TrackedOperation<PublishedUsageEngineRendezvous> | undefined;
    let failure: unknown;
    try {
      await waitUnlessTerminated(runtime.start(), options.termination);
      serverStart = trackOperation(
        dependencies.startControlServer({
          hostname: '127.0.0.1',
          port: options.mode.port,
          runtime,
          token,
        }),
      );
      server = await waitUnlessTerminated(serverStart.promise, options.termination);
      rendezvousPublication = trackOperation(
        dependencies.publishRendezvous({
          instanceId,
          port: server.port,
          stateDirectory: options.paths.stateDirectory,
          targetId: usageEngineTargetIdFor(options.paths),
          token,
        }),
      );
      rendezvous = await waitUnlessTerminated(rendezvousPublication.promise, options.termination);
      await options.termination;
    } catch (error) {
      failure = error;
    }

    const cleanupFailures: unknown[] = [];
    let retainWriterLease = false;
    if (!rendezvous && rendezvousPublication) {
      await settleUnlessForced(rendezvousPublication, options.forcedTermination);
      if (rendezvousPublication.state() === 'fulfilled') {
        rendezvous = await rendezvousPublication.promise;
      } else if (rendezvousPublication.state() === 'pending') {
        retainWriterLease = true;
        scheduleLateCleanup(
          rendezvousPublication.promise,
          async (published) => await published.remove(),
          () => reportCleanupFailure('rendezvous'),
        );
      }
    }
    if (rendezvous) {
      const removal = await settleProcessCleanup(
        () => rendezvous.remove(),
        options.forcedTermination,
        () => reportCleanupFailure('rendezvous'),
      );
      if (removal.kind === 'failed') {
        cleanupFailures.push(removal.error);
        retainWriterLease = true;
      } else if (removal.kind === 'forced') {
        retainWriterLease = true;
      }
    }
    if (!server && serverStart) {
      await settleUnlessForced(serverStart, options.forcedTermination);
      if (serverStart.state() === 'fulfilled') {
        server = await serverStart.promise;
      } else if (serverStart.state() === 'pending') {
        retainWriterLease = true;
        scheduleLateCleanup(
          serverStart.promise,
          async (started) => await started.dispose(),
          () => reportCleanupFailure('control-server'),
        );
      }
    }
    if (server) {
      const disposal = await settleProcessCleanup(
        () => server.dispose(),
        options.forcedTermination,
        () => reportCleanupFailure('control-server'),
      );
      if (disposal.kind === 'failed') {
        cleanupFailures.push(disposal.error);
        retainWriterLease = true;
      } else if (disposal.kind === 'forced') {
        retainWriterLease = true;
      }
    }
    try {
      await disposeRuntimeForProcess(runtime, retainWriterLease, options.forcedTermination, () =>
        reportCleanupFailure('runtime'),
      );
    } catch (error) {
      cleanupFailures.push(error);
    }
    const cleanupFailure = cleanupError(cleanupFailures);
    if (failure && !(failure instanceof ProcessTerminated)) {
      throwProcessFailure(failure, cleanupFailure);
    }
    if (cleanupFailure) {
      throw cleanupFailure;
    }
    return 0;
  };

  const runOnce = async (
    options: RunUsageEngineProcessOptions & {
      readonly mode: Extract<UsageEngineProcessMode, { readonly mode: 'once' }>;
    },
  ) => {
    const instanceId = dependencies.createInstanceId();
    const runtime = dependencies.createRuntime({
      collectionMode: 'foreground',
      instanceId,
      paths: options.paths,
    });
    let failure: unknown;
    let exitCode = 1;
    let started = false;
    try {
      await waitUnlessTerminated(runtime.start(), options.termination);
      started = true;
      const result = await runtime.executeCommand(options.mode.request.command, options.mode.request.commandId);
      if (result.ok) {
        const completion = await waitUnlessTerminated(
          runtime.waitForCommand(options.mode.request.commandId),
          options.termination,
        );
        const status = await waitUnlessTerminated(runtime.status(), options.termination);
        writeForegroundOutcome(dependencies, {
          completion,
          instanceId: result.instanceId,
          kind: 'command-completed',
          protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
          status,
        });
        exitCode = completion.state === 'succeeded' ? 0 : 1;
      } else {
        writeForegroundOutcome(dependencies, { kind: 'admission-rejected', result });
      }
    } catch (error) {
      failure = error;
    }
    let cleanupFailure: unknown;
    try {
      await disposeRuntimeForProcess(runtime, false, options.forcedTermination, () => reportCleanupFailure('runtime'));
    } catch (error) {
      cleanupFailure = error;
    }
    try {
      return settleForegroundRun(failure, cleanupFailure, exitCode);
    } catch (error) {
      // Once the runtime has started, nothing that fails is a startup failure.
      throw started ? new UsageEngineCommandError(error) : error;
    }
  };

  return {
    run: async (options) => {
      if (options.mode.mode === 'check') {
        const report = await dependencies.check(options.paths);
        dependencies.writeOutput(JSON.stringify(report));
        return report.ok ? 0 : 1;
      }
      if (options.mode.mode === 'backup') {
        // A relative destination is the operator's, as typed in their shell; an absolute one is kept.
        const directory = path.resolve(options.paths.operatorCwd, options.mode.directory);
        const report = await dependencies.backup(options.paths, directory);
        dependencies.writeOutput(JSON.stringify(report));
        return report.ok ? 0 : 1;
      }
      if (options.mode.mode === 'once') {
        return await runOnce({ ...options, mode: options.mode });
      }
      return await runServe({ ...options, mode: options.mode });
    },
  };
};
