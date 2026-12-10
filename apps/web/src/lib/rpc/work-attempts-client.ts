import {
  parseWorkAttemptsListOutput,
  parseWorkAttemptsReleaseOutput,
  parseWorkAttemptsStartOutput,
  parseWorkAttemptsStopOutput,
  type WorkAttemptsContractClient,
  type WorkAttemptsListInput,
  type WorkAttemptsListOutput,
  type WorkAttemptsReleaseInput,
  type WorkAttemptsReleaseOutput,
  type WorkAttemptsStartInput,
  type WorkAttemptsStartOutput,
  type WorkAttemptsStopInput,
  type WorkAttemptsStopOutput,
} from '@ai-usage/web-contract/work-attempts';
import { ORPCError } from '@orpc/client';

export type WorkAttemptsRpcTransport = Pick<WorkAttemptsContractClient, 'list' | 'release' | 'start' | 'stop'>;

export interface WorkAttemptsClientCallOptions {
  readonly signal?: AbortSignal;
}

export interface WorkAttemptsClient {
  readonly list: (
    input: WorkAttemptsListInput,
    options?: WorkAttemptsClientCallOptions,
  ) => Promise<WorkAttemptsListOutput>;
  readonly release: (
    input: WorkAttemptsReleaseInput,
    options?: WorkAttemptsClientCallOptions,
  ) => Promise<WorkAttemptsReleaseOutput>;
  readonly start: (
    input: WorkAttemptsStartInput,
    options?: WorkAttemptsClientCallOptions,
  ) => Promise<WorkAttemptsStartOutput>;
  readonly stop: (
    input: WorkAttemptsStopInput,
    options?: WorkAttemptsClientCallOptions,
  ) => Promise<WorkAttemptsStopOutput>;
}

/**
 * A Work request (review attempts, routing) that failed before the server could answer with one of
 * the procedure's declared errors: an undeclared error, an unreachable server, or an answer the
 * contract refuses. Its message is the request's fixed public text; the original error stays its cause.
 */
export class WorkRequestError extends Error {
  override readonly name = 'WorkRequestError';
  readonly tag = 'Unavailable';
}

/**
 * Answers the request's data; every failure rejects, so Query or the caller owns it (ADR 0076). A
 * defined oRPC error is the server's own answer and passes through with its code and message; anything
 * else is a `WorkRequestError` with `fallback`. Cancellation is re-thrown.
 */
export const workRequest = async <Output>(
  request: () => Promise<unknown>,
  parse: (value: unknown) => Output,
  fallback: string,
  signal: AbortSignal | undefined,
): Promise<Output> => {
  let answer: unknown;
  try {
    signal?.throwIfAborted();
    answer = await request();
    signal?.throwIfAborted();
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    if (error instanceof ORPCError && error.defined) {
      throw error;
    }
    throw new WorkRequestError(fallback, { cause: error });
  }
  try {
    return parse(answer);
  } catch (error) {
    throw new WorkRequestError(fallback, { cause: error });
  }
};

const callOptions = (options: WorkAttemptsClientCallOptions) =>
  options.signal === undefined ? undefined : { signal: options.signal };

/**
 * The browser-side client: each call answers its data (and `start` the engine's refusal); a failure
 * rejects with the procedure's declared error or a `WorkRequestError`; cancellation is re-thrown.
 */
export const createWorkAttemptsClient = (transport: WorkAttemptsRpcTransport): WorkAttemptsClient => ({
  stop: (input, options = {}) =>
    workRequest(
      () => transport.stop(input, callOptions(options)),
      parseWorkAttemptsStopOutput,
      'The stop request did not complete.',
      options.signal,
    ),
  list: (input, options = {}) =>
    workRequest(
      () => transport.list(input, callOptions(options)),
      parseWorkAttemptsListOutput,
      'Review attempts are unavailable.',
      options.signal,
    ),
  release: (input, options = {}) =>
    workRequest(
      () => transport.release(input, callOptions(options)),
      parseWorkAttemptsReleaseOutput,
      'The release could not be recorded.',
      options.signal,
    ),
  start: (input, options = {}) =>
    workRequest(
      () => transport.start(input, callOptions(options)),
      parseWorkAttemptsStartOutput,
      'The review could not be started.',
      options.signal,
    ),
});
