import {
  parseWorkRoutingContext,
  parseWorkRoutingQualifyOutput,
  type WorkRoutingQualifyInput,
  type WorkRoutingQualifyOutput,
  workRoutingContract,
} from '@ai-usage/web-contract/work-routing';
import { implement } from '@orpc/server';
import { runWorkEngineCommand } from './work-attempts';

export interface WorkRoutingRpcDependencies {
  readonly isDemo: (signal: AbortSignal | undefined) => Promise<boolean>;
  /** Forwards one `qualify-review-routing` engine command (ADR 0057); throws `WorkEngineCommandError` when it cannot run. */
  readonly qualify: (input: WorkRoutingQualifyInput, signal: AbortSignal | undefined) => Promise<unknown>;
  readonly readContext: (signal: AbortSignal | undefined) => Promise<unknown>;
}

const isAbortError = (error: unknown, signal: AbortSignal | undefined): boolean =>
  signal?.aborted === true || (error instanceof DOMException && error.name === 'AbortError');

export const createWorkRoutingRpcRouter = (dependencies: WorkRoutingRpcDependencies) => {
  const workRouting = implement(workRoutingContract);
  return {
    context: workRouting.context.handler(async ({ errors, signal }) => {
      if (await dependencies.isDemo(signal)) {
        throw errors.ForbiddenDemo({
          data: { reason: 'demo-read-only' },
          message: 'Review routing declarations are unavailable in demo mode.',
        });
      }
      try {
        return parseWorkRoutingContext(await dependencies.readContext(signal));
      } catch (error) {
        signal?.throwIfAborted();
        if (isAbortError(error, signal)) {
          throw error;
        }
        // Config and store problems stay server-side; paths and values never reach the browser.
        throw errors.Unavailable({
          cause: error,
          data: { reason: 'work-routing-context-unavailable' },
          message: 'Review routing context could not be read safely.',
        });
      }
    }),
    // The engine's decision is the answer; a demo or engine failure, or an answer the contract refuses,
    // is a declared error (`ForbiddenDemo`, `EngineUnavailable`). Aborts still propagate.
    qualify: workRouting.qualify.handler(
      async ({ errors, input, signal }): Promise<WorkRoutingQualifyOutput> =>
        await runWorkEngineCommand(() => dependencies.qualify(input, signal), parseWorkRoutingQualifyOutput, {
          errors,
          fallback: 'The routing could not be qualified.',
          ...(signal === undefined ? {} : { signal }),
        }),
    ),
  };
};

export type WorkRoutingRpcRouter = ReturnType<typeof createWorkRoutingRpcRouter>;
