import {
  type WorkAttemptsListErrorTag,
  type WorkAttemptsListInput,
  type WorkAttemptsListOutput,
  type WorkAttemptsReleaseInput,
  type WorkAttemptsReleaseOutput,
  type WorkAttemptsStartInput,
  type WorkAttemptsStartOutput,
  type WorkAttemptsStopInput,
  type WorkAttemptsStopOutput,
  workAttemptsContract,
  workAttemptsListOutputSchema,
  workAttemptsReleaseOutputSchema,
  workAttemptsStartOutputSchema,
  workAttemptsStopOutputSchema,
} from '@ai-usage/web-contract/work-attempts';
import { implement } from '@orpc/server';
import { parse } from 'valibot';

/**
 * A `workAttempts.list` read that failed for a reason the server already worded for the browser: the
 * tag names the procedure's declared error, the message is public (never a path), and the cause stays
 * on the server, in the procedure's wide event.
 */
export class WorkAttemptsReadError extends Error {
  override readonly name = 'WorkAttemptsReadError';
  readonly tag: WorkAttemptsListErrorTag;

  constructor(tag: WorkAttemptsListErrorTag, message: string, options?: ErrorOptions) {
    super(message, options);
    this.tag = tag;
  }
}

/** The declared codes a Work engine command fails with: the demo boundary, or no engine answer. */
export type WorkEngineCommandErrorTag = 'EngineUnavailable' | 'ForbiddenDemo';

/**
 * A Work engine command (`workAttempts.start`, `release`, `stop`, `workRouting.qualify`) that could
 * not run, worded by the server for the browser. The tag is a code every one of those procedures
 * declares; a refusal the engine decided is never one of these, it is the command's answer.
 */
export class WorkEngineCommandError extends Error {
  override readonly name = 'WorkEngineCommandError';
  readonly tag: WorkEngineCommandErrorTag;

  constructor(tag: WorkEngineCommandErrorTag, message: string, options?: ErrorOptions) {
    super(message, options);
    this.tag = tag;
  }
}

export interface WorkAttemptsRpcDependencies {
  /** Resolves the runtime mode and reads the attempts; throws `WorkAttemptsReadError` for a worded failure. */
  readonly list: (input: WorkAttemptsListInput, signal: AbortSignal | undefined) => Promise<unknown>;
  /** Forwards the operator's release of a held reservation; throws `WorkEngineCommandError` when it cannot run. */
  readonly release: (input: WorkAttemptsReleaseInput, signal: AbortSignal | undefined) => Promise<unknown>;
  /** Forwards the engine command; answers its data or refusal, throws `WorkEngineCommandError` when it cannot run. */
  readonly start: (input: WorkAttemptsStartInput, signal: AbortSignal | undefined) => Promise<unknown>;
  readonly stop: (input: WorkAttemptsStopInput, signal: AbortSignal | undefined) => Promise<unknown>;
}

const isAbortError = (error: unknown, signal: AbortSignal | undefined): boolean =>
  signal?.aborted === true || (error instanceof DOMException && error.name === 'AbortError');

/** The declared-error constructors a Work engine command's handler receives from oRPC. */
interface WorkEngineCommandErrors {
  readonly EngineUnavailable: (options: { cause: unknown; data: object; message: string }) => Error;
  readonly ForbiddenDemo: (options: { cause: unknown; data: object; message: string }) => Error;
}

/**
 * Runs one Work engine command and answers what the contract accepts. A worded failure keeps its
 * declared code and message; an unexpected throw, or an answer the contract refuses, is
 * `EngineUnavailable` with the procedure's fixed message. The cause never reaches the answer.
 * Aborts still propagate.
 */
export const runWorkEngineCommand = async <Output>(
  command: () => Promise<unknown>,
  parseOutput: (value: unknown) => Output,
  context: { readonly errors: WorkEngineCommandErrors; readonly fallback: string; readonly signal?: AbortSignal },
): Promise<Output> => {
  const { errors, fallback, signal } = context;
  let answer: unknown;
  try {
    answer = await command();
  } catch (error) {
    signal?.throwIfAborted();
    if (isAbortError(error, signal)) {
      throw error;
    }
    if (error instanceof WorkEngineCommandError) {
      throw errors[error.tag]({ cause: error, data: {}, message: error.message });
    }
    throw errors.EngineUnavailable({ cause: error, data: {}, message: fallback });
  }
  try {
    return parseOutput(answer);
  } catch (error) {
    throw errors.EngineUnavailable({ cause: error, data: {}, message: fallback });
  }
};

const LIST_UNAVAILABLE_MESSAGE = 'Review attempts are unavailable.';

/**
 * `workAttempts.*` answer their data (and `start` its refusal); every failure is one of the
 * procedure's declared errors, so Query or the caller owns it (ADR 0076). Nothing here decides
 * anything; the engine does.
 */
export const createWorkAttemptsRpcRouter = (dependencies: WorkAttemptsRpcDependencies) => {
  const workAttempts = implement(workAttemptsContract);
  return {
    stop: workAttempts.stop.handler(
      async ({ errors, input, signal }): Promise<WorkAttemptsStopOutput> =>
        await runWorkEngineCommand(
          () => dependencies.stop(input, signal),
          (value) => parse(workAttemptsStopOutputSchema, value),
          { errors, fallback: 'The stop request did not complete.', ...(signal === undefined ? {} : { signal }) },
        ),
    ),
    list: workAttempts.list.handler(async ({ errors, input, signal }): Promise<WorkAttemptsListOutput> => {
      let answer: unknown;
      try {
        answer = await dependencies.list(input, signal);
      } catch (error) {
        signal?.throwIfAborted();
        if (isAbortError(error, signal)) {
          throw error;
        }
        if (error instanceof WorkAttemptsReadError) {
          throw errors[error.tag]({ cause: error, data: {}, message: error.message });
        }
        throw errors.Unavailable({ cause: error, data: {}, message: LIST_UNAVAILABLE_MESSAGE });
      }
      try {
        return parse(workAttemptsListOutputSchema, answer);
      } catch (error) {
        throw errors.Unavailable({ cause: error, data: {}, message: LIST_UNAVAILABLE_MESSAGE });
      }
    }),
    release: workAttempts.release.handler(
      async ({ errors, input, signal }): Promise<WorkAttemptsReleaseOutput> =>
        await runWorkEngineCommand(
          () => dependencies.release(input, signal),
          (value) => parse(workAttemptsReleaseOutputSchema, value),
          { errors, fallback: 'The release could not be recorded.', ...(signal === undefined ? {} : { signal }) },
        ),
    ),
    start: workAttempts.start.handler(
      async ({ errors, input, signal }): Promise<WorkAttemptsStartOutput> =>
        await runWorkEngineCommand(
          () => dependencies.start(input, signal),
          (value) => parse(workAttemptsStartOutputSchema, value),
          { errors, fallback: 'The review could not be started.', ...(signal === undefined ? {} : { signal }) },
        ),
    ),
  };
};

export type WorkAttemptsRpcRouter = ReturnType<typeof createWorkAttemptsRpcRouter>;
