import type { WorkThreadTaskCommand } from '@ai-usage/report-core/work-thread';
import {
  parseWorkThreadsCommandOutput,
  parseWorkThreadsDetailOutput,
  parseWorkThreadsListOutput,
  type WorkThreadsCommandInput,
  type WorkThreadsCommandOutput,
  type WorkThreadsContractClient,
  type WorkThreadsDetailInput,
  type WorkThreadsDetailOutput,
  type WorkThreadsListInput,
  type WorkThreadsListOutput,
} from '@ai-usage/web-contract/work-threads';
import { ORPCError } from '@orpc/client';
import { NETWORK_FAILURE_PATTERN } from '../features/shell/prefetch-errors';

export interface WorkThreadsClientCallOptions {
  readonly signal?: AbortSignal;
}
export interface WorkThreadsClient {
  readonly command: (
    input: WorkThreadsCommandInput,
    options?: WorkThreadsClientCallOptions,
  ) => Promise<WorkThreadsCommandOutput>;
  readonly detail: (
    input: WorkThreadsDetailInput,
    options?: WorkThreadsClientCallOptions,
  ) => Promise<WorkThreadsDetailOutput>;
  readonly list: (
    input: WorkThreadsListInput,
    options?: WorkThreadsClientCallOptions,
  ) => Promise<WorkThreadsListOutput>;
}
export class WorkThreadsUnavailableError extends Error {
  readonly tag = 'Unavailable';
  constructor() {
    super('The task command could not be recorded. Retry this action to check its outcome.');
    this.name = 'WorkThreadsUnavailableError';
  }
}
type WithoutCommandId<T> = T extends { readonly commandId: string } ? Omit<T, 'commandId'> : never;
export type WorkThreadCommandActionInput = WithoutCommandId<WorkThreadsCommandInput>;
export type WorkThreadTaskCommandActionInput = WithoutCommandId<WorkThreadTaskCommand>;
/** Call once at the user gesture. Keep this object when retrying an uncertain response. */
export const createWorkThreadCommandAction = <Input extends WorkThreadCommandActionInput>(
  input: Input,
): Input & { readonly commandId: string } => ({
  ...input,
  commandId: crypto.randomUUID(),
});

const aborted = (error: unknown, signal: AbortSignal | undefined) => {
  signal?.throwIfAborted();
  if (error instanceof DOMException && error.name === 'AbortError') {
    throw error;
  }
};
/**
 * A task read that failed before the server could answer with one of its declared errors. Its message
 * says what broke, so the page can name it: the server is gone, it failed, it refused the request, or
 * it sent an answer this page cannot decode. The original error stays its cause.
 */
export class WorkThreadsReadError extends Error {
  override readonly name = 'WorkThreadsReadError';
  readonly tag = 'Unavailable';
}

// A defined error is the server's own answer and keeps its message. A 5xx on these reads keeps its
// cause out of the body, and the web server logs that cause (server/rpc/handler.server.ts and
// server/rpc/work-threads.ts).
const transportFailure = (error: unknown): Error => {
  if (error instanceof ORPCError) {
    if (error.defined) {
      return error;
    }
    return new WorkThreadsReadError(
      error.status >= 500
        ? `The web server failed while answering (HTTP ${error.status}). Its output names the cause.`
        : `The web server refused this request (HTTP ${error.status}); reload the page, or open Work again from the navigation if this persists.`,
      { cause: error },
    );
  }
  if (error instanceof TypeError && NETWORK_FAILURE_PATTERN.test(error.message)) {
    return new WorkThreadsReadError(
      'The web server could not be reached; it may have stopped. Restart it, then retry.',
      { cause: error },
    );
  }
  return new WorkThreadsReadError('The web server sent an answer this page cannot read; reload the page.', {
    cause: error,
  });
};

/** Answers the read's data; every failure rejects, so Query owns it (ADR 0076). Aborts still propagate. */
const read = async <Output>(
  request: () => Promise<unknown>,
  parse: (value: unknown) => Output,
  signal: AbortSignal | undefined,
): Promise<Output> => {
  let result: unknown;
  try {
    signal?.throwIfAborted();
    result = await request();
    signal?.throwIfAborted();
  } catch (error) {
    aborted(error, signal);
    throw transportFailure(error);
  }
  try {
    return parse(result);
  } catch (error) {
    throw new WorkThreadsReadError('The web server answered in a shape this page does not read; reload the page.', {
      cause: error,
    });
  }
};

export const createWorkThreadsClient = (transport: WorkThreadsContractClient): WorkThreadsClient => ({
  list: (input, options = {}) => read(() => transport.list(input, options), parseWorkThreadsListOutput, options.signal),
  detail: (input, options = {}) =>
    read(() => transport.detail(input, options), parseWorkThreadsDetailOutput, options.signal),
  command: async (input, options = {}) => {
    try {
      options.signal?.throwIfAborted();
      const result = await transport.command(input, options);
      options.signal?.throwIfAborted();
      return parseWorkThreadsCommandOutput(result);
    } catch (error) {
      aborted(error, options.signal);
      throw new WorkThreadsUnavailableError();
    }
  },
});
