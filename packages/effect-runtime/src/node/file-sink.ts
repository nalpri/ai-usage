import { constants } from 'node:fs';
import { open, readdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { Effect, Layer, Ref } from 'effect';
import type { WideEventSnapshot } from '../model';
import { serializeWideEventSnapshot } from '../sanitize';
import {
  makeEmptyWideEventSinkDiagnostics,
  noopWideEventSink,
  type WideEventCircuitState,
  WideEventSink,
  type WideEventSinkShape,
} from '../sink';
import {
  assertSafeRegularFilePath,
  DEFAULT_LOCK_TIMEOUT_MS,
  ensureOwnedLogDirectory,
  withCooperativeLock,
} from './lock';
import { LogEnvironmentError } from './log-environment';
import { resolveWideEventLogDirectory } from './resolve-log-dir';

const FILE_PREFIX = 'wide-events-';
const FILE_SUFFIX = '.ndjson';
const FILE_PATTERN = /^wide-events-(\d{4}-\d{2}-\d{2})(?:\.(\d+))?\.ndjson$/;
const DEFAULT_APPEND_TIMEOUT_MS = 1000;
const DEFAULT_CIRCUIT_COOLDOWN_MS = 30_000;
const DEFAULT_CIRCUIT_MAX_COOLDOWN_MS = 600_000;
const DEFAULT_QUEUE_CAPACITY = 128;
const DEFAULT_DRAIN_TIMEOUT_MS = 2000;
const DEFAULT_MAX_FILES = 30;
const DEFAULT_MAX_SIZE_MB = 50;
const WARNING_RATE_LIMIT_MS = 30_000;

type AppendLine = (filePath: string, line: string, signal: AbortSignal) => Promise<void>;

interface OwnedAppendHandle {
  readonly appendFile: (
    line: string,
    options: { readonly encoding: 'utf8'; readonly signal: AbortSignal },
  ) => Promise<void>;
  readonly chmod: (mode: number) => Promise<void>;
  readonly stat: () => Promise<{ readonly isFile: () => boolean; readonly nlink: number }>;
}

interface OwnedAppendFileHandle extends OwnedAppendHandle {
  readonly close: () => Promise<void>;
}

type OpenOwnedAppendHandle = (filePath: string, flags: number, mode: number) => Promise<OwnedAppendFileHandle>;

interface OwnedFileAppendOptions {
  readonly markProgress?: () => void;
  readonly openHandle?: OpenOwnedAppendHandle;
}

export interface FileWideEventSinkOptions {
  readonly appendLine?: AppendLine;
  readonly appendTimeoutMs?: number;
  /** How long an open circuit drops records before the next one is tried as a probe. */
  readonly circuitCooldownMs?: number;
  /** The cool-down doubles after each probe that misses its deadline, up to this bound. */
  readonly circuitMaxCooldownMs?: number;
  readonly directory: string;
  readonly drainTimeoutMs?: number;
  readonly lockTimeoutMs?: number;
  readonly maxFiles?: number;
  readonly maxSizeMb?: number;
  /**
   * Milliseconds on a clock that only moves forward. The circuit's cool-down is measured on it, so
   * a wall clock that is stepped back or ahead while the circuit is open neither stretches nor cuts
   * the cool-down. Defaults to `performance.now()`.
   */
  readonly monotonicNowMs?: () => number;
  /** The wall clock: it names the daily file and spaces the rate-limited warnings. */
  readonly now?: () => Date;
  readonly queueCapacity?: number;
  readonly sweepFiles?: (directory: string, maxFiles: number) => Promise<void>;
  readonly warn?: (warning: FileWideEventWarning) => void;
}

export type FileWideEventWarningKind =
  | 'append-failure'
  | 'append-timeout'
  | 'circuit-closed'
  | 'circuit-open'
  | 'directory-unresolved'
  | 'lock-timeout'
  | 'queue-full'
  | 'sweep-failure';

export interface FileWideEventWarning {
  readonly counters: {
    readonly dropped: number;
    readonly failed: number;
  };
  readonly kind: FileWideEventWarningKind;
  readonly message: string;
}

const WARNING_MESSAGES: Readonly<Record<FileWideEventWarningKind, string>> = {
  'append-failure': 'Wide-event file append failed.',
  'append-timeout': 'Wide-event file append exceeded its deadline; the circuit is open.',
  'circuit-closed': 'Wide-event file delivery resumed; the circuit is closed.',
  'circuit-open': 'Wide-event file delivery is suspended while its circuit is open.',
  'directory-unresolved': 'No log directory could be resolved; wide events are not written to files.',
  'lock-timeout': 'Wide-event file lock acquisition timed out.',
  'queue-full': 'Wide-event file queue is full; the record was dropped.',
  'sweep-failure': 'Wide-event file retention sweep failed.',
};

/** The fixed, bounded message of one warning kind; warnings never carry a path or a cause. */
export const fileWideEventWarning = (
  kind: FileWideEventWarningKind,
  counters: FileWideEventWarning['counters'],
): FileWideEventWarning => ({ counters, kind, message: WARNING_MESSAGES[kind] });

class AppendBlockedError extends Error {
  override readonly name = 'AppendBlockedError';
}

class AppendInterruptedError extends Error {
  override readonly name = 'AppendInterruptedError';
}

class LockTimeoutError extends Error {
  override readonly name = 'LockTimeoutError';
}

const dateKey = (date: Date): string => date.toISOString().slice(0, 10);

const suffixNumber = (filename: string): number => {
  const match = filename.match(FILE_PATTERN);
  return match?.[2] ? Number(match[2]) : 0;
};

const compareFileSequence = (left: string, right: string): number => {
  const leftDate = left.match(FILE_PATTERN)?.[1] ?? '';
  const rightDate = right.match(FILE_PATTERN)?.[1] ?? '';
  return leftDate.localeCompare(rightDate) || suffixNumber(left) - suffixNumber(right) || left.localeCompare(right);
};

const withTimeout = async (
  operation: (signal: AbortSignal, markProgress: () => void) => Promise<void>,
  timeoutMs: number,
  registerExternalAbort: (abort: (() => void) | undefined) => void,
  onTimeout: () => void,
): Promise<void> => {
  const controller = new AbortController();
  let deadlineCheck: ReturnType<typeof setImmediate> | undefined;
  let progressTurn: ReturnType<typeof setTimeout> | undefined;
  let operationSettled = false;
  let progressVersion = 0;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const runOperation = async (): Promise<void> => {
    await Promise.resolve();
    await operation(controller.signal, () => {
      progressVersion += 1;
    });
  };
  const pending = runOperation();
  pending.then(
    () => {
      operationSettled = true;
    },
    () => {
      operationSettled = true;
    },
  );
  let rejectCancellation!: (error: Error) => void;
  const cancellation = new Promise<never>((_resolve, reject) => {
    rejectCancellation = reject;
  });
  const abort = (error: Error): void => {
    rejectCancellation(error);
    controller.abort();
  };
  registerExternalAbort(() => abort(new AppendInterruptedError('Wide-event file append interrupted by shutdown')));
  timeout = setTimeout(() => {
    let observedProgressVersion = progressVersion;
    // Give filesystem callbacks that were already ready at the deadline one full poll turn.
    // Only the owned-file appender receives this marker, and its five I/O stages bound the grace.
    const scheduleProgressTurn = (): void => {
      progressTurn = setTimeout(() => {
        deadlineCheck = setImmediate(checkDeadline);
      }, 0);
    };
    const checkDeadline = (): void => {
      if (operationSettled) {
        return;
      }
      if (progressVersion !== observedProgressVersion) {
        observedProgressVersion = progressVersion;
        scheduleProgressTurn();
        return;
      }
      onTimeout();
      abort(new AppendBlockedError(`Wide-event file append exceeded ${timeoutMs}ms`));
    };
    scheduleProgressTurn();
  }, timeoutMs);
  try {
    await Promise.race([pending, cancellation]);
  } catch (error) {
    try {
      await pending;
    } catch {
      // The cancellation error below owns the observable failure.
    }
    throw error;
  } finally {
    registerExternalAbort(undefined);
    if (deadlineCheck !== undefined) {
      clearImmediate(deadlineCheck);
    }
    if (progressTurn !== undefined) {
      clearTimeout(progressTurn);
    }
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
  }
};

const selectTargetFile = async ({
  directory,
  lineBytes,
  maxBytes,
  today,
}: {
  readonly directory: string;
  readonly lineBytes: number;
  readonly maxBytes: number;
  readonly today: string;
}): Promise<string> => {
  const entries = await readdir(directory, { withFileTypes: true });
  const daily = entries
    .filter((entry) => entry.isFile() && entry.name.startsWith(`${FILE_PREFIX}${today}`))
    .map(({ name }) => name)
    .filter((name) => FILE_PATTERN.test(name))
    .sort((left, right) => suffixNumber(left) - suffixNumber(right));
  const latest = daily.at(-1) ?? `${FILE_PREFIX}${today}${FILE_SUFFIX}`;
  const latestPath = path.join(directory, latest);

  try {
    assertSafeRegularFilePath(latestPath);
    const metadata = await stat(latestPath);
    if (metadata.size + lineBytes <= maxBytes) {
      return latestPath;
    }
    const nextSuffix = suffixNumber(latest) + 1;
    return path.join(directory, `${FILE_PREFIX}${today}.${nextSuffix}${FILE_SUFFIX}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return latestPath;
    }
    throw error;
  }
};

const sweepOldFiles = async (directory: string, maxFiles: number): Promise<void> => {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = (
    await Promise.all(
      entries
        .filter((entry) => entry.isFile() && FILE_PATTERN.test(entry.name))
        .map(async ({ name }) => {
          const filePath = path.join(directory, name);
          try {
            assertSafeRegularFilePath(filePath);
            const metadata = await stat(filePath);
            return { mtimeMs: metadata.mtimeMs, name, path: filePath };
          } catch {
            return null;
          }
        }),
    )
  ).filter((file): file is { mtimeMs: number; name: string; path: string } => file !== null);

  files.sort((left, right) => left.mtimeMs - right.mtimeMs || compareFileSequence(left.name, right.name));

  for (const file of files.slice(0, Math.max(0, files.length - maxFiles))) {
    await unlink(file.path);
  }
};

export const appendLineToOwnedHandle = async (
  handle: OwnedAppendHandle,
  filePath: string,
  line: string,
  signal: AbortSignal,
  markProgress: () => void = () => undefined,
): Promise<void> => {
  const metadata = await handle.stat();
  markProgress();
  if (!(metadata.isFile() && metadata.nlink === 1)) {
    throw new Error(`Refusing unsafe wide-event log file: ${filePath}`);
  }
  await handle.chmod(0o600);
  markProgress();
  await handle.appendFile(line, { encoding: 'utf8', signal });
  markProgress();
};

export const appendLineToOwnedFile = async (
  filePath: string,
  line: string,
  signal: AbortSignal,
  options: OwnedFileAppendOptions = {},
): Promise<void> => {
  if (signal.aborted) {
    throw new Error('Wide-event file append interrupted');
  }
  const markProgress = options.markProgress ?? (() => undefined);
  const openHandle = options.openHandle ?? open;
  // biome-ignore lint/suspicious/noBitwiseOperators: open flags are OR'd intentionally
  const flags = constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_WRONLY;
  const handle = await openHandle(filePath, flags, 0o600);
  markProgress();
  try {
    await appendLineToOwnedHandle(handle, filePath, line, signal, markProgress);
  } finally {
    await handle.close();
    markProgress();
  }
};

export const createFileWideEventSink = (
  options: FileWideEventSinkOptions,
): WideEventSinkShape & {
  readonly drain: () => Promise<void>;
  readonly dispose: () => Promise<void>;
} => {
  const directory = options.directory;
  const configuredAppendLine = options.appendLine;
  const appendLine =
    configuredAppendLine === undefined
      ? (filePath: string, line: string, signal: AbortSignal, markProgress: () => void) =>
          appendLineToOwnedFile(filePath, line, signal, { markProgress })
      : (filePath: string, line: string, signal: AbortSignal) => configuredAppendLine(filePath, line, signal);
  const appendTimeoutMs = options.appendTimeoutMs ?? DEFAULT_APPEND_TIMEOUT_MS;
  const circuitCooldownMs = Math.max(0, options.circuitCooldownMs ?? DEFAULT_CIRCUIT_COOLDOWN_MS);
  const circuitMaxCooldownMs = Math.max(
    circuitCooldownMs,
    options.circuitMaxCooldownMs ?? DEFAULT_CIRCUIT_MAX_COOLDOWN_MS,
  );
  const drainTimeoutMs = options.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS;
  const lockTimeoutMs = options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const maxBytes = Math.max(0, (options.maxSizeMb ?? DEFAULT_MAX_SIZE_MB) * 1024 * 1024);
  const queueCapacity = options.queueCapacity ?? DEFAULT_QUEUE_CAPACITY;
  const monotonicNowMs = options.monotonicNowMs ?? (() => performance.now());
  const now = options.now ?? (() => new Date());
  const warn = options.warn ?? (() => undefined);
  const sweepFiles = options.sweepFiles ?? sweepOldFiles;

  const diagnostics = Ref.makeUnsafe(makeEmptyWideEventSinkDiagnostics());
  const pending: WideEventSnapshot[] = [];
  // A blocked append opens the circuit. It does not stay open for the life of the process: once
  // the cool-down has passed and the blocked append has let go of the worker, the next record is
  // tried as a probe (half-open). The first append that succeeds closes the circuit; a probe that
  // misses its deadline reopens it with a doubled cool-down.
  let circuit: WideEventCircuitState = 'closed';
  // A reading of the monotonic clock, never of the wall clock.
  let circuitRetryAtMonotonicMs = 0;
  let nextCircuitCooldownMs = circuitCooldownMs;
  let outstanding = 0;
  let resolveIdle: (() => void) | undefined;
  let idle = Promise.resolve();
  let workerRunning = false;
  let accepting = true;
  let disposed = false;
  let abortActiveAppend: (() => void) | undefined;
  let lastSweptTarget: string | undefined;
  const warningTimes = new Map<FileWideEventWarningKind, number>();

  const markSettled = (): void => {
    outstanding -= 1;
    if (outstanding === 0) {
      resolveIdle?.();
      resolveIdle = undefined;
    }
  };

  const bump = (field: 'accepted' | 'dropped' | 'failed'): void => {
    Effect.runSync(
      Ref.update(diagnostics, (current) => ({
        ...current,
        [field]: current[field] + 1,
      })),
    );
  };

  const warnKind = (kind: FileWideEventWarningKind): void => {
    const warningAt = now().getTime();
    const previous = warningTimes.get(kind);
    if (previous !== undefined && warningAt - previous < WARNING_RATE_LIMIT_MS) {
      return;
    }
    warningTimes.set(kind, warningAt);
    const current = Effect.runSync(Ref.get(diagnostics));
    try {
      warn(fileWideEventWarning(kind, { dropped: current.dropped, failed: current.failed }));
    } catch {
      // A diagnostic callback must never change delivery behavior.
    }
  };

  const dropPending = (): void => {
    for (const _record of pending.splice(0)) {
      bump('dropped');
      markSettled();
    }
  };

  const openCircuit = (): void => {
    if (circuit === 'open') {
      return;
    }
    nextCircuitCooldownMs =
      circuit === 'half-open' ? Math.min(nextCircuitCooldownMs * 2, circuitMaxCooldownMs) : circuitCooldownMs;
    circuit = 'open';
    circuitRetryAtMonotonicMs = monotonicNowMs() + nextCircuitCooldownMs;
    warnKind('append-timeout');
    dropPending();
  };

  const closeCircuit = (): void => {
    circuit = 'closed';
    nextCircuitCooldownMs = circuitCooldownMs;
    warnKind('circuit-closed');
  };

  const appendEvent = async (event: WideEventSnapshot): Promise<void> => {
    ensureOwnedLogDirectory(directory);
    const line = `${serializeWideEventSnapshot(event)}\n`;
    const lineBytes = Buffer.byteLength(line, 'utf8');
    const locked = await withCooperativeLock(
      directory,
      async () => {
        const target = await selectTargetFile({
          directory,
          lineBytes,
          maxBytes,
          today: dateKey(now()),
        });
        assertSafeRegularFilePath(target);
        // Timeout covers filesystem I/O only; lock wait is bounded separately.
        await withTimeout(
          (signal, markProgress) => appendLine(target, line, signal, markProgress),
          appendTimeoutMs,
          (abort) => {
            abortActiveAppend = abort;
          },
          openCircuit,
        );
        if (lastSweptTarget !== target) {
          try {
            await sweepFiles(directory, maxFiles);
            lastSweptTarget = target;
          } catch {
            warnKind('sweep-failure');
          }
        }
      },
      lockTimeoutMs,
    );
    if (locked === null) {
      throw new LockTimeoutError('Wide-event file lock timed out');
    }
  };

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
  const drainQueue = async (): Promise<void> => {
    workerRunning = true;
    while (!(circuit === 'open' || disposed)) {
      const event = pending.shift();
      if (!event) {
        break;
      }
      try {
        await appendEvent(event);
        bump('accepted');
        if (circuit === 'half-open') {
          closeCircuit();
        }
      } catch (error) {
        if (error instanceof AppendBlockedError) {
          openCircuit();
          bump('failed');
        } else if (error instanceof AppendInterruptedError) {
          bump('dropped');
        } else if (error instanceof LockTimeoutError) {
          bump('failed');
          warnKind('lock-timeout');
        } else {
          bump('failed');
          warnKind('append-failure');
        }
      } finally {
        markSettled();
      }
    }
    if (circuit === 'open') {
      dropPending();
    }
    workerRunning = false;
  };

  const enqueue = (event: WideEventSnapshot): void => {
    if (!accepting) {
      bump('dropped');
      return;
    }
    if (circuit === 'open') {
      // The blocked append may still hold the worker and the lock long after its deadline; a probe
      // behind it would only wait, so the circuit stays open until both conditions hold.
      if (workerRunning || monotonicNowMs() < circuitRetryAtMonotonicMs) {
        bump('dropped');
        warnKind('circuit-open');
        return;
      }
      circuit = 'half-open';
    }
    if (outstanding >= queueCapacity) {
      bump('dropped');
      warnKind('queue-full');
      return;
    }
    if (outstanding === 0) {
      idle = new Promise<void>((resolve) => {
        resolveIdle = resolve;
      });
    }
    outstanding += 1;
    pending.push(event);
    if (!workerRunning) {
      drainQueue().catch(() => undefined);
    }
  };

  const drainBeforeDeadline = async (): Promise<boolean> => {
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<false>((resolve) => {
      timeoutHandle = setTimeout(() => resolve(false), drainTimeoutMs);
    });
    const waitUntilIdle = async (): Promise<true> => {
      await idle;
      return true;
    };
    try {
      return await Promise.race([waitUntilIdle(), timeout]);
    } finally {
      clearTimeout(timeoutHandle);
    }
  };

  const drain = async (): Promise<void> => {
    await drainBeforeDeadline();
  };

  const dispose = async (): Promise<void> => {
    accepting = false;
    const drained = await drainBeforeDeadline();
    disposed = true;
    if (!drained) {
      abortActiveAppend?.();
    }
    dropPending();
  };

  return {
    submit: (event) => Effect.sync(() => enqueue(event)),
    diagnostics: () =>
      Ref.get(diagnostics).pipe(
        Effect.map((current) => ({
          ...current,
          circuit,
          dropped: disposed && outstanding > 0 ? current.dropped + outstanding : current.dropped,
        })),
      ),
    drain,
    dispose,
  };
};

// A refused `AI_USAGE_LOG_DIR` is a typed failure of the layer; anything else stays a defect.
const resolveLogDirectory = (): Effect.Effect<string | null, LogEnvironmentError> =>
  Effect.tryPromise({ try: () => resolveWideEventLogDirectory(), catch: (error) => error }).pipe(
    Effect.catch((error) => (error instanceof LogEnvironmentError ? Effect.fail(error) : Effect.die(error))),
  );

export const makeFileWideEventSinkLayer = (
  options: Omit<FileWideEventSinkOptions, 'directory'> & {
    readonly directory?: string | null;
  } = {},
): Layer.Layer<WideEventSink, LogEnvironmentError> =>
  Layer.effect(
    WideEventSink,
    Effect.gen(function* () {
      const directory = options.directory === undefined ? yield* resolveLogDirectory() : options.directory;
      if (directory === null) {
        return noopWideEventSink;
      }
      const sink = createFileWideEventSink({ ...options, directory });
      yield* Effect.addFinalizer(() => Effect.promise(() => sink.dispose()));
      return sink;
    }),
  );
