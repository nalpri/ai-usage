import {
  parseWorkThreadCommand,
  type WorkIntakeCommandResult,
  type WorkThreadCommand,
  type WorkThreadCommandResult,
  type WorkThreadTaskCommand,
} from '@ai-usage/report-core/work-thread';
import type {
  WorkThreadDetailDataset,
  WorkThreadListDataset,
  WorkThreadListQuery,
} from '@ai-usage/report-core/work-thread-view';
import { queryWorkThreadDetail, queryWorkThreadList } from '@ai-usage/report-data/work-thread-read';
import { usageStoreErrorReasonFrom } from '@ai-usage/usage-store/reader';
import { Effect } from 'effect';
import type { RuntimeMode } from '../lib/foundation/runtime-mode';
import { WorkThreadServiceUnavailableError } from '../lib/server/rpc/work-threads';
import { validateTrustedLocalRequest } from './local-request-trust.server';
import { getServerRuntimeMode } from './runtime-mode.server';
import { executeUsageEngineCommandToCompletion } from './usage-engine-command.server';
import { resolveUsageEngineControlClientForServer } from './usage-engine-control-resolver.server';
import { resolveUsageWebRuntimePaths } from './usage-runtime-paths.server';

/** The Web process reads projections and forwards commands; it never owns a live store writer. */
export interface WorkThreadServerPorts {
  /** A task command's answer names its task; only an intake decision answers without one. */
  readonly executeCommand: {
    (command: WorkThreadTaskCommand): Promise<WorkThreadCommandResult>;
    (command: WorkThreadCommand): Promise<WorkThreadCommandResult | WorkIntakeCommandResult>;
  };
  readonly readDetail: (threadId: string) => Promise<WorkThreadDetailDataset | null>;
  readonly readList: (query: WorkThreadListQuery) => Promise<WorkThreadListDataset>;
}

export interface WorkThreadServerOptions {
  readonly mode?: RuntimeMode;
  readonly ports?: WorkThreadServerPorts;
  readonly signal?: AbortSignal;
}

const STORE_NOT_UPGRADED_MESSAGE =
  'The usage store has not been upgraded for this version yet; the engine upgrades it when it next starts.';

const readFromStore = async <Data>(operation: Effect.Effect<Data, unknown>): Promise<Data> => {
  const result = await Effect.runPromise(Effect.result(operation));
  if (result._tag === 'Success') {
    return result.success;
  }
  throw new WorkThreadServiceUnavailableError(
    usageStoreErrorReasonFrom(result.failure) === 'schema-too-old'
      ? STORE_NOT_UPGRADED_MESSAGE
      : 'Tasks could not be read from the usage store.',
    { cause: result.failure },
  );
};

/**
 * Live mode reads threads through read-only connections and sends every change to the usage
 * engine, the store's only writer (ADR 0009). A refused change (stale revision, unknown thread)
 * is an answer of the engine, not an error; an engine that cannot be reached is.
 */
export const bindLiveWorkThreadPorts = (
  dbPath: string = resolveUsageWebRuntimePaths().databasePath,
  resolveControl: typeof resolveUsageEngineControlClientForServer = resolveUsageEngineControlClientForServer,
): WorkThreadServerPorts => {
  function executeCommand(command: WorkThreadTaskCommand): Promise<WorkThreadCommandResult>;
  function executeCommand(command: WorkThreadCommand): Promise<WorkThreadCommandResult | WorkIntakeCommandResult>;
  async function executeCommand(
    command: WorkThreadCommand,
  ): Promise<WorkThreadCommandResult | WorkIntakeCommandResult> {
    const control = await resolveControl().catch((error: unknown) => {
      throw new WorkThreadServiceUnavailableError('The usage engine is not running; the task was not changed.', {
        cause: error,
      });
    });
    const completion = await executeUsageEngineCommandToCompletion(control, { command: 'work-thread', input: command });
    if (completion.state === 'succeeded' && completion.command === 'work-thread') {
      return completion.output.result;
    }
    throw new WorkThreadServiceUnavailableError(
      completion.state === 'failed' ? completion.error.message : 'The usage engine returned an unexpected answer.',
    );
  }
  return {
    executeCommand,
    readDetail: (threadId) => readFromStore(queryWorkThreadDetail({ dbPath, threadId })),
    readList: (query) => readFromStore(queryWorkThreadList({ dbPath, query })),
  };
};

const portsFor = async (options: WorkThreadServerOptions): Promise<WorkThreadServerPorts> => {
  if (options.ports) {
    return options.ports;
  }
  const mode = options.mode ?? getServerRuntimeMode();
  if (mode === 'live') {
    return bindLiveWorkThreadPorts();
  }
  const fixture = await import('../../e2e/fixtures/work-threads-e2e-fixture.server');
  return fixture.getSyntheticWorkThreadPorts(mode);
};

/**
 * A read answers its data; an unknown task answers `null`. Every failure throws a
 * `WorkThreadServiceUnavailableError` whose message the page shows: the store's own, or a generic
 * one for anything else, with the original kept as its cause. Aborts still propagate.
 */
const read = async <Data>(
  operation: (ports: WorkThreadServerPorts) => Promise<Data>,
  options: WorkThreadServerOptions,
): Promise<Data> => {
  options.signal?.throwIfAborted();
  try {
    const ports = await portsFor(options);
    options.signal?.throwIfAborted();
    const data = await operation(ports);
    options.signal?.throwIfAborted();
    return data;
  } catch (error) {
    options.signal?.throwIfAborted();
    if (
      (error instanceof DOMException && error.name === 'AbortError') ||
      error instanceof WorkThreadServiceUnavailableError
    ) {
      throw error;
    }
    throw new WorkThreadServiceUnavailableError('Tasks could not be read. Try again.', { cause: error });
  }
};

export const readWorkThreadListForServer = (
  input: WorkThreadListQuery,
  options: WorkThreadServerOptions = {},
): Promise<WorkThreadListDataset> => read((ports) => ports.readList(input), options);

/** `null` when no such task exists: the page says so, it is not a failure. */
export const readWorkThreadDetailForServer = (
  input: { readonly threadId: string },
  options: WorkThreadServerOptions = {},
): Promise<WorkThreadDetailDataset | null> => read((ports) => ports.readDetail(input.threadId), options);

export const executeWorkThreadCommandForServer = async (
  input: WorkThreadCommand,
  options: WorkThreadServerOptions = {},
): Promise<WorkThreadCommandResult | WorkIntakeCommandResult> => {
  options.signal?.throwIfAborted();
  const command = parseWorkThreadCommand(input);
  if (command === null) {
    throw new TypeError('The task command is invalid.');
  }
  const ports = await portsFor(options);
  options.signal?.throwIfAborted();
  const result = await ports.executeCommand(command);
  options.signal?.throwIfAborted();
  return result;
};

export const executeWorkThreadCommandFromRequestForServer = async (
  request: Request,
  input: WorkThreadCommand,
  options: WorkThreadServerOptions = {},
): Promise<WorkThreadCommandResult | WorkIntakeCommandResult> => {
  const trustFailure = validateTrustedLocalRequest(request);
  if (trustFailure) {
    throw trustFailure;
  }
  return await executeWorkThreadCommandForServer(input, { ...options, signal: request.signal });
};
