import {
  parseWorkAttentionOutput,
  parseWorkJournalOutput,
  parseWorkJournalSessionOutput,
  type WorkAttentionErrorTag,
  type WorkAttentionInput,
  type WorkAttentionOutput,
  type WorkJournalOutput,
  type WorkJournalSessionInput,
  type WorkJournalSessionOutput,
  workContract,
} from '@ai-usage/web-contract/work';
import { implement } from '@orpc/server';
import { isRequestAbort } from './request-abort';

/**
 * A `work.attention` or `work.journalSession` read that failed for a reason the server already worded for the browser: the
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
  /**
   * Reads the Journal live from the harness files (ADR 0120); a source that cannot be read is inside
   * the answer, so a throw here is a failure of the whole read.
   */
  readonly readJournal: (signal: AbortSignal | undefined) => Promise<unknown>;
  /** Reads one session's card from the usage store; throws `WorkAttentionReadError` for a worded failure. */
  readonly readJournalSession: (input: WorkJournalSessionInput, signal: AbortSignal | undefined) => Promise<unknown>;
}

const UNAVAILABLE_MESSAGE = 'Work attention is unavailable.';
const JOURNAL_UNAVAILABLE_MESSAGE = 'The Work Journal could not be read.';
const JOURNAL_SESSION_UNAVAILABLE_MESSAGE = 'The session could not be read from the usage store.';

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
        if (isRequestAbort(error, signal)) {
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
    // A whole-read failure, or an answer the contract refuses, is `Unavailable` with a fixed message.
    journal: work.journal.handler(async ({ errors, signal }): Promise<WorkJournalOutput> => {
      try {
        return parseWorkJournalOutput(await dependencies.readJournal(signal));
      } catch (error) {
        signal?.throwIfAborted();
        if (isRequestAbort(error, signal)) {
          throw error;
        }
        throw errors.Unavailable({ cause: error, data: {}, message: JOURNAL_UNAVAILABLE_MESSAGE });
      }
    }),
    // The same rule as `attention`: a worded failure keeps its tag, anything else is `Unavailable`.
    journalSession: work.journalSession.handler(
      async ({ errors, input, signal }): Promise<WorkJournalSessionOutput> => {
        let result: unknown;
        try {
          result = await dependencies.readJournalSession(input, signal);
        } catch (error) {
          signal?.throwIfAborted();
          if (isRequestAbort(error, signal)) {
            throw error;
          }
          if (error instanceof WorkAttentionReadError) {
            throw errors[error.tag]({ cause: error, data: {}, message: error.message });
          }
          throw errors.Unavailable({ cause: error, data: {}, message: JOURNAL_SESSION_UNAVAILABLE_MESSAGE });
        }
        try {
          return parseWorkJournalSessionOutput(result);
        } catch (error) {
          throw errors.Unavailable({ cause: error, data: {}, message: JOURNAL_SESSION_UNAVAILABLE_MESSAGE });
        }
      },
    ),
  };
};

export type WorkRpcRouter = ReturnType<typeof createWorkRpcRouter>;
