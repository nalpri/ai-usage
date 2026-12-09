import {
  parseWorkAttentionOutput,
  type WorkAttentionErrorTag,
  type WorkAttentionInput,
  type WorkAttentionOutput,
  workContract,
} from '@ai-usage/web-contract/work';
import { implement } from '@orpc/server';

/**
 * A `work.attention` read that failed for a reason the server already worded for the browser: the
 * tag names the procedure's declared error, the message is public (never a path), and the cause stays
 * on the server, in the procedure's wide event.
 */
export class WorkAttentionReadError extends Error {
  override readonly name = 'WorkAttentionReadError';
  readonly tag: WorkAttentionErrorTag;

  constructor(tag: WorkAttentionErrorTag, message: string, options?: ErrorOptions) {
    super(message, options);
    this.tag = tag;
  }
}

export interface WorkRpcDependencies {
  /** Resolves the runtime mode and reads the dataset; throws `WorkAttentionReadError` for a worded failure. */
  readonly readAttention: (input: WorkAttentionInput, signal: AbortSignal | undefined) => Promise<unknown>;
}

const isAbortError = (error: unknown, signal: AbortSignal | undefined): boolean =>
  signal?.aborted === true || (error instanceof DOMException && error.name === 'AbortError');

const UNAVAILABLE_MESSAGE = 'Work attention is unavailable.';

/**
 * `work.attention` answers the dataset; every failure is one of the procedure's declared errors.
 * A worded failure keeps its tag and message; an unexpected throw, or a dataset the contract refuses,
 * is `Unavailable` with a fixed message. The cause never reaches the answer. Aborts still propagate.
 */
export const createWorkRpcRouter = (dependencies: WorkRpcDependencies) => {
  const work = implement(workContract);
  return {
    attention: work.attention.handler(async ({ errors, input, signal }): Promise<WorkAttentionOutput> => {
      let result: unknown;
      try {
        result = await dependencies.readAttention(input, signal);
      } catch (error) {
        signal?.throwIfAborted();
        if (isAbortError(error, signal)) {
          throw error;
        }
        if (error instanceof WorkAttentionReadError) {
          throw errors[error.tag]({ cause: error, data: {}, message: error.message });
        }
        throw errors.Unavailable({ cause: error, data: {}, message: UNAVAILABLE_MESSAGE });
      }
      // A refused dataset throws, and so does a decoder that throws: both are the same Unavailable.
      try {
        return parseWorkAttentionOutput(result);
      } catch (error) {
        throw errors.Unavailable({ cause: error, data: {}, message: UNAVAILABLE_MESSAGE });
      }
    }),
  };
};

export type WorkRpcRouter = ReturnType<typeof createWorkRpcRouter>;
