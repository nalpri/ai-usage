import {
  parseWorkThreadsCommandOutput,
  parseWorkThreadsDetailOutput,
  parseWorkThreadsListOutput,
  type WorkThreadsCommandInput,
  type WorkThreadsCommandOutput,
  type WorkThreadsDetailInput,
  type WorkThreadsDetailOutput,
  type WorkThreadsListInput,
  type WorkThreadsListOutput,
  workThreadsContract,
} from '@ai-usage/web-contract/work-threads';
import { implement, ORPCError } from '@orpc/server';

/**
 * A Work thread read or command that failed for a reason the server already worded for the browser
 * (the store could not be read, the engine is not running). The message is public; the cause stays
 * on the server, in the procedure's wide event.
 */
export class WorkThreadServiceUnavailableError extends Error {
  override readonly name = 'WorkThreadServiceUnavailableError';
  readonly tag = 'Unavailable';
}

export interface WorkThreadsRpcDependencies {
  readonly command: (input: WorkThreadsCommandInput, signal: AbortSignal | undefined) => Promise<unknown>;
  /** The task's detail, or `null` when no such task exists: an answer, not a failure. */
  readonly detail: (input: WorkThreadsDetailInput, signal: AbortSignal | undefined) => Promise<unknown>;
  readonly list: (input: WorkThreadsListInput, signal: AbortSignal | undefined) => Promise<unknown>;
}
const aborted = (error: unknown, signal: AbortSignal | undefined) => {
  signal?.throwIfAborted();
  if (error instanceof DOMException && error.name === 'AbortError') {
    throw error;
  }
};

/** The procedure's own `Unavailable` constructor: the error it builds is a defined one (it carries data). */
type UnavailableError = (options: {
  readonly cause: unknown;
  readonly data: { readonly reason?: string };
  readonly message: string;
}) => Error;

// A worded failure of the reader keeps its message. Any other throw means the reader itself broke, or
// its answer does not fit the contract: the message says which, and the server output keeps the cause.
const read = async <Output>(
  request: () => Promise<unknown>,
  parse: (value: unknown) => Output,
  unavailable: UnavailableError,
  signal: AbortSignal | undefined,
): Promise<Output> => {
  let result: unknown;
  try {
    result = await request();
  } catch (error) {
    aborted(error, signal);
    if (error instanceof WorkThreadServiceUnavailableError) {
      throw unavailable({ cause: error, data: {}, message: error.message });
    }
    console.error('Work threads read failed', error);
    throw unavailable({
      cause: error,
      data: {},
      message:
        'The web server failed while reading tasks; its output names the cause. Retry, or restart it if this persists.',
    });
  }
  try {
    return parse(result);
  } catch (error) {
    console.error('Work threads read answered outside the contract', error);
    throw unavailable({
      cause: error,
      data: {},
      message: 'The task data does not fit what this version can display; its output names the cause.',
    });
  }
};

export const createWorkThreadsRpcRouter = (dependencies: WorkThreadsRpcDependencies) => {
  const threads = implement(workThreadsContract);
  return {
    list: threads.list.handler(
      ({ errors, input, signal }): Promise<WorkThreadsListOutput> =>
        read(() => dependencies.list(input, signal), parseWorkThreadsListOutput, errors.Unavailable, signal),
    ),
    detail: threads.detail.handler(
      ({ errors, input, signal }): Promise<WorkThreadsDetailOutput> =>
        read(() => dependencies.detail(input, signal), parseWorkThreadsDetailOutput, errors.Unavailable, signal),
    ),
    command: threads.command.handler(async ({ input, signal }): Promise<WorkThreadsCommandOutput> => {
      try {
        return parseWorkThreadsCommandOutput(await dependencies.command(input, signal));
      } catch (error) {
        aborted(error, signal);
        console.error('Work threads command could not be recorded', error);
        throw new ORPCError('Unavailable', { status: 503, message: 'The task command could not be recorded.' });
      }
    }),
  };
};
