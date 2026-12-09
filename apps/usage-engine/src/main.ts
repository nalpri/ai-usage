import { randomBytes, randomUUID } from 'node:crypto';
import { writeSync } from 'node:fs';
import { makeAiUsageWideEventResource } from '@ai-usage/effect-runtime';
import {
  LogEnvironmentError,
  type LogEnvironmentVariable,
  makeEngineWideEventSinkLayer,
  resolveWideEventLogDirectory,
  selectConsoleLogFormat,
  selectConsoleLogLevel,
} from '@ai-usage/effect-runtime/node';
import { createLocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { PerfFlagError, perfEnabled } from '@ai-usage/report-core/perf-flag';
import { parseUsageEngineInstanceId, type UsageEngineInstanceId } from '@ai-usage/usage-engine-control';
import { createUsageEngineBearerToken } from '@ai-usage/usage-engine-control/node';
import { UsageEngineStartupError, type UsageEngineStartupPhase } from '@ai-usage/usage-engine-runtime';
import { createLiveUsageEngineRuntime } from '@ai-usage/usage-engine-runtime/live';
import { SourceControlStartupError } from '@ai-usage/usage-engine-runtime/source-control';
import { UsageStoreError, usageStoreErrorReasonFrom } from '@ai-usage/usage-store/reader';
import { startUsageEngineControlServer, type UsageEngineInternalFailureBoundary } from './control-server';
import { acquireUsageEngineLock, UsageEngineWriterLockContendedError } from './engine-lock';
import {
  createUsageEngineProcess,
  interruptedExitCode,
  type UsageEngineCleanupResource,
  UsageEngineCommandError,
  type UsageEngineProcessDependencies,
} from './process';
import { parseUsageEngineProcessArguments } from './process-arguments';
import { backupUsageEngineStore } from './process-backup';
import { checkUsageEngine } from './process-check';
import { resolveUsageEngineProcessPaths } from './process-paths';
import { createUsageEngineTermination } from './process-signals';
import { publishUsageEngineRendezvous } from './rendezvous-file';

export const defineUsageEngineComposition = <Factory>(factory: Factory): Factory => factory;

export const usageEngineFailureDiagnostic = 'Usage engine failed to start or complete its command.';
export const usageEngineForcedShutdownDiagnostic = 'Usage engine forced shutdown before cleanup was confirmed.';

const engineInstanceIdFrom = (env: NodeJS.ProcessEnv): UsageEngineInstanceId =>
  env.AI_USAGE_ENGINE_INSTANCE_ID === undefined
    ? parseUsageEngineInstanceId(randomUUID())
    : parseUsageEngineInstanceId(env.AI_USAGE_ENGINE_INSTANCE_ID);

const reportControlFailure = (boundary: UsageEngineInternalFailureBoundary): void => {
  process.stderr.write(`usage-engine controlFailure=${boundary}\n`);
};

const reportCleanupFailure = (resource: UsageEngineCleanupResource): void => {
  process.stderr.write(`usage-engine cleanupFailure=${resource}\n`);
};

const createProductionDependencies = (
  env: NodeJS.ProcessEnv,
  logDirectory: string | null,
): UsageEngineProcessDependencies => ({
  backup: backupUsageEngineStore,
  check: checkUsageEngine,
  createInstanceId: () => engineInstanceIdFrom(env),
  createRuntime: ({ collectionMode, instanceId, paths }) =>
    createLiveUsageEngineRuntime({
      acquireWriterLease: async () =>
        await acquireUsageEngineLock({
          databasePath: paths.databasePath,
          instanceId,
          stateDirectory: paths.stateDirectory,
        }),
      configCwd: paths.configCwd,
      dbPath: paths.databasePath,
      inboxDirectory: paths.inboxDirectory,
      initialSourceDetection: collectionMode === 'foreground' ? 'deferred' : 'automatic',
      instanceId,
      operatorCwd: paths.operatorCwd,
      storage: createLocalHistoryStorage(paths.homeDirectory),
      reportReviewAttempt: (line) => {
        process.stderr.write(`${line}\n`);
      },
      reportRecovery: ({
        deletedBytes,
        deletedEntries,
        deletedInboxBytes,
        deletedInboxFiles,
        deletedRoots,
        skippedSuspicious,
        skippedSuspiciousInboxEntries,
      }) => {
        process.stderr.write(
          `usage-engine recovery deletedRoots=${deletedRoots} deletedEntries=${deletedEntries} deletedBytes=${deletedBytes} deletedInboxFiles=${deletedInboxFiles} deletedInboxBytes=${deletedInboxBytes} skippedSuspicious=${skippedSuspicious} skippedSuspiciousInboxEntries=${skippedSuspiciousInboxEntries}\n`,
        );
      },
      temporaryRoot: paths.temporaryRoot,
      wideEventSinkLayer: makeEngineWideEventSinkLayer({
        consoleWrite: (line) => {
          process.stderr.write(`${line}\n`);
        },
        directory: logDirectory,
        resource: {
          ...makeAiUsageWideEventResource({
            instanceId,
            nodeEnvironment: env.NODE_ENV,
            surface: 'engine',
          }),
          surface: 'engine',
        },
      }),
    }),
  createToken: () => createUsageEngineBearerToken(randomBytes(32).toString('base64url')),
  publishRendezvous: publishUsageEngineRendezvous,
  reportCleanupFailure,
  startControlServer: async (input) =>
    await startUsageEngineControlServer({ ...input, reportInternalFailure: reportControlFailure }),
  writeOutput: (line) => {
    process.stdout.write(`${line}\n`);
  },
});

export const runUsageEngineMain = async (
  args: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> => {
  const mode = parseUsageEngineProcessArguments(args);
  // Every perf span reads the flag again when it runs; an unrecognised value is refused here, before the
  // store is touched, instead of failing inside a running collection.
  perfEnabled(env);
  // Same for the log level and format, which the console sink reads again when the runtime builds its
  // layers. The log directory is read just after the process paths are resolved (a pure computation that
  // opens nothing), so all three are refused before the store or the state directory is touched.
  selectConsoleLogLevel(env);
  selectConsoleLogFormat(env);
  const paths = resolveUsageEngineProcessPaths({ env });
  const logDirectory = await resolveWideEventLogDirectory(env);
  const termination = createUsageEngineTermination(process, (signal) => {
    writeSync(process.stderr.fd, `${usageEngineForcedShutdownDiagnostic}\n`);
    process.exit(interruptedExitCode(signal));
  });
  try {
    return await createUsageEngineProcess(createProductionDependencies(env, logDirectory)).run({
      forcedTermination: termination.forced,
      mode,
      paths,
      termination: termination.promise,
    });
  } finally {
    termination.dispose();
  }
};

/** `command-failure`: a `once` run whose runtime started, then failed (design decision 9 of plan 159). */
export type UsageEngineStartupFailureKind = 'command-failure' | 'startup-failure' | 'writer-lock-contended';

/**
 * The reasons `main` names itself: an environment variable holds a value outside its vocabulary (no
 * phase, nothing started). One closed reason per variable, so the line names the variable, never the value.
 */
const PERF_FLAG_INVALID_REASON = 'perf-flag-invalid';
const LOG_ENVIRONMENT_INVALID_REASONS: Readonly<Record<LogEnvironmentVariable, string>> = {
  AI_USAGE_LOG_DIR: 'log-dir-invalid',
  LOG_FORMAT: 'log-format-invalid',
  LOG_LEVEL: 'log-level-invalid',
};

export interface UsageEngineStartupDiagnostic {
  readonly kind: UsageEngineStartupFailureKind;
  readonly phase?: UsageEngineStartupPhase;
  readonly reason?: string;
}

const MAX_STARTUP_CAUSE_DEPTH = 4;

// Own data property only: the diagnostic path must not run an accessor or throw.
const ownCauseOf = (error: object): unknown => {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(error, 'cause');
    return descriptor !== undefined && 'value' in descriptor ? descriptor.value : undefined;
  } catch {
    // A hostile value ends the walk; the diagnostic stays the closed default.
  }
};

// The first error of each wanted class, walking own `cause` and `AggregateError.errors` (a startup
// failure whose cleanup also failed) at most MAX_STARTUP_CAUSE_DEPTH levels, never twice.
const findStartupCause = <Wanted>(
  error: unknown,
  isWanted: (value: unknown) => value is Wanted,
): Wanted | undefined => {
  const visited = new Set<unknown>();
  let level: unknown[] = [error];
  for (let depth = 0; depth <= MAX_STARTUP_CAUSE_DEPTH && level.length > 0; depth++) {
    const next: unknown[] = [];
    for (const value of level) {
      if (visited.has(value) || typeof value !== 'object' || value === null) {
        continue;
      }
      visited.add(value);
      if (isWanted(value)) {
        return value;
      }
      next.push(ownCauseOf(value), ...(value instanceof AggregateError ? value.errors : []));
    }
    level = next;
  }
};

const isStartupError = (value: unknown): value is UsageEngineStartupError => value instanceof UsageEngineStartupError;
const isWriterLockContended = (value: unknown): value is UsageEngineWriterLockContendedError =>
  value instanceof UsageEngineWriterLockContendedError;
const isCommandError = (value: unknown): value is UsageEngineCommandError => value instanceof UsageEngineCommandError;
const isPerfFlagError = (value: unknown): value is PerfFlagError => value instanceof PerfFlagError;
const isLogEnvironmentError = (value: unknown): value is LogEnvironmentError => value instanceof LogEnvironmentError;
const isReasonedStoreError = (value: unknown): value is UsageStoreError =>
  value instanceof UsageStoreError && usageStoreErrorReasonFrom(value) !== undefined;

// Startup diagnostics are a closed public vocabulary. Never derive them from an error tag, class
// name, or message: those values are not stable and may carry private local details.
export const usageEngineStartupFailureKind = (error: unknown): UsageEngineStartupFailureKind => {
  if (findStartupCause(error, isWriterLockContended) !== undefined) {
    return 'writer-lock-contended';
  }
  return findStartupCause(error, isCommandError) === undefined ? 'startup-failure' : 'command-failure';
};

/**
 * The phase comes from the closed `UsageEngineStartupPhase` union; the reason only from the usage
 * store's closed reason list, the source-control startup error's own closed reason, or
 * `perf-flag-invalid` / `log-*-invalid` for a run refused before any phase. A command
 * failure has no phase (startup finished) and takes the first usage store error's closed reason.
 */
export const usageEngineStartupDiagnostic = (error: unknown): UsageEngineStartupDiagnostic => {
  const kind = usageEngineStartupFailureKind(error);
  if (kind === 'command-failure') {
    const reason = usageStoreErrorReasonFrom(findStartupCause(error, isReasonedStoreError));
    return reason === undefined ? { kind } : { kind, reason };
  }
  const startupError = findStartupCause(error, isStartupError);
  if (startupError === undefined) {
    return { kind, ...environmentReason(error) };
  }
  const cause = startupError.cause;
  const reason = cause instanceof SourceControlStartupError ? cause.reason : usageStoreErrorReasonFrom(cause);
  return { kind, phase: startupError.phase, ...(reason === undefined ? {} : { reason }) };
};

const environmentReason = (error: unknown): { readonly reason?: string } => {
  if (findStartupCause(error, isPerfFlagError) !== undefined) {
    return { reason: PERF_FLAG_INVALID_REASON };
  }
  const variable = findStartupCause(error, isLogEnvironmentError)?.variable;
  // `Object.hasOwn` keeps the lookup inside the closed table whatever the error object holds.
  return variable !== undefined && Object.hasOwn(LOG_ENVIRONMENT_INVALID_REASONS, variable)
    ? { reason: LOG_ENVIRONMENT_INVALID_REASONS[variable] }
    : {};
};

const startupDiagnosticLine = ({ kind, phase, reason }: UsageEngineStartupDiagnostic): string =>
  `usage-engine startupFailureKind=${kind}${phase === undefined ? '' : ` startupPhase=${phase}`}${reason === undefined ? '' : ` startupReason=${reason}`}`;

if (import.meta.main) {
  try {
    process.exitCode = await runUsageEngineMain();
  } catch (error) {
    process.stderr.write(`${usageEngineFailureDiagnostic}\n`);
    process.stderr.write(`${startupDiagnosticLine(usageEngineStartupDiagnostic(error))}\n`);
    process.exitCode = 1;
  }
}
