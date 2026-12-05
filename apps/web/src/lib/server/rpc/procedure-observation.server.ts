import {
  type BoundaryClassification,
  classifyExit,
  type LogValue,
  projectFailureCause,
  runBoundaryEffect,
  type SanitizedTaggedError,
} from '@ai-usage/effect-runtime';
import { ORPCError } from '@orpc/server';
import { Cause, Effect, Exit, Option } from 'effect';
import { WEB_ERROR_POLICY, webFailureCauseRules } from '../../../server/web-read-observability.server';
import {
  type WebReadObservabilityRuntimeRegistry,
  webReadObservabilityRuntimeRegistry,
} from '../observability/web-read-runtime-registry.server';
import { rpcPolicyForPath } from './request-policy-handler';

export type RpcProcedureCaller = 'http' | 'in-process';

export interface ProcedureObservationDependencies {
  readonly registry?: WebReadObservabilityRuntimeRegistry;
}

interface ObservedProcedureCall<Output> {
  readonly next: () => Promise<Output>;
  readonly path: readonly string[];
  readonly signal?: AbortSignal | undefined;
}

// SvelteKit answers an unknown error with 500 unless `handleError` returns a status; ours returns none.
const UNEXPECTED_ERROR_STATUS = 500;
const ORPC_ERROR_TAG = 'ORPCError';

const ownField = (value: unknown, key: string): unknown => {
  if (typeof value !== 'object' || value === null) {
    return;
  }
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor !== undefined && 'value' in descriptor ? descriptor.value : undefined;
};

// `ORPCError` keeps the default `name`, so it projects through a `_tag` stand-in; the same stand-in
// checks any other value against the error slot's reason pattern instead of restating it here.
const projectOrpcCode = (code: unknown): SanitizedTaggedError =>
  projectFailureCause({ _tag: ORPC_ERROR_TAG, code }, webFailureCauseRules);

const closedReason = (value: unknown): string | undefined => projectOrpcCode(value).code;

// Procedures map service rejections to a declared error that carries the rejection as its `cause`; a
// cause the rules do not classify leaves the declared error's own code, as a wrapper keeps its tag.
const projectOrpcFailure = (error: ORPCError<string, unknown>): SanitizedTaggedError => {
  const own = projectOrpcCode(error.code);
  const cause = ownField(error, 'cause');
  if (cause === undefined) {
    return own;
  }
  const projected = projectFailureCause(cause, webFailureCauseRules);
  return projected.tag === 'unclassified' ? own : projected;
};

const orpcFailureAnnotations = (error: ORPCError<string, unknown>): Record<string, LogValue> => {
  const code = closedReason(error.code);
  const reason = closedReason(ownField(error.data, 'reason'));
  return {
    status: error.status,
    ...(code === undefined ? {} : { rpcErrorCode: code }),
    ...(reason === undefined ? {} : { rpcErrorReason: reason }),
  };
};

const classifyProcedureExit = (
  exit: Exit.Exit<unknown, unknown>,
  signal: AbortSignal | undefined,
): BoundaryClassification => {
  const failure = Exit.isFailure(exit) ? Cause.findErrorOption(exit.cause) : Option.none();
  if (Option.isNone(failure)) {
    return classifyExit(exit, WEB_ERROR_POLICY);
  }
  // The caller left: the logger skips it for the same reason, and it is not a server failure.
  if (signal?.aborted) {
    return { error: null, outcome: 'interrupted' };
  }
  const error = failure.value;
  if (!(error instanceof ORPCError)) {
    return {
      annotations: { status: 500 },
      error: projectFailureCause(error, webFailureCauseRules),
      outcome: 'failure',
    };
  }
  return {
    annotations: orpcFailureAnnotations(error),
    error: projectOrpcFailure(error),
    outcome: error.defined || error.status < 500 ? 'degraded' : 'failure',
  };
};

/**
 * One `web.rpc` event per procedure call, as an oRPC interceptor for both callers (ADR 0014). The
 * procedure's own result or failure passes through unchanged, so oRPC answers exactly as without it.
 */
export const observeRpcProcedure = (
  caller: RpcProcedureCaller,
  dependencies: ProcedureObservationDependencies = {},
) => {
  const registry = dependencies.registry ?? webReadObservabilityRuntimeRegistry;
  return async <Output>({ next, path, signal }: ObservedProcedureCall<Output>): Promise<Output> => {
    if (!registry.hasRuntime()) {
      return await next();
    }
    const policy = rpcPolicyForPath(`/${path.join('/')}`);
    let ran = false;
    // oRPC's `next` treats an argument as replacement options, so it is called with none.
    const procedure = Effect.tryPromise({
      catch: (cause) => cause,
      try: () => {
        ran = true;
        return next();
      },
    });
    try {
      return await registry.runEffect(
        runBoundaryEffect(
          {
            annotations: { caller, procedure: policy?.path ?? 'unknown', transport: policy?.transport ?? 'unknown' },
            boundary: 'web.rpc',
            classify: (exit) => classifyProcedureExit(exit, signal),
          },
          procedure,
        ),
      );
    } catch (error) {
      // After the procedure ran, the rejection is its own failure; before, the runtime stopped.
      if (ran) {
        throw error;
      }
      return await next();
    }
  };
};

export interface UnexpectedServerErrorInput {
  readonly error: unknown;
  readonly event: {
    readonly request: { readonly method: string };
    readonly route: { readonly id: string | null };
  };
  readonly kind: string;
}

/**
 * One `web.unexpected-error` event for an error SvelteKit could not attribute (`kind: 'unknown'`):
 * the route pattern, never the URL or a message. It never throws, so the error page still renders.
 */
export const observeUnexpectedServerError = async (
  { error, event, kind }: UnexpectedServerErrorInput,
  dependencies: ProcedureObservationDependencies = {},
): Promise<void> => {
  const registry = dependencies.registry ?? webReadObservabilityRuntimeRegistry;
  if (kind !== 'unknown' || !registry.hasRuntime()) {
    return;
  }
  try {
    await registry.runEffect(
      runBoundaryEffect(
        {
          annotations: {
            method: event.request.method,
            routeId: event.route.id ?? 'unmatched',
            status: UNEXPECTED_ERROR_STATUS,
          },
          boundary: 'web.unexpected-error',
          classify: () => ({ error: projectFailureCause(error, webFailureCauseRules), outcome: 'failure' }),
        },
        Effect.void,
      ),
    );
  } catch {
    // A lost event is acceptable; a failing error hook would replace the error page.
  }
};

export interface ServerErrorConsoleInput {
  readonly error: unknown;
  readonly issues?: unknown;
  readonly kind: string;
}

/**
 * SvelteKit's default server `handleError` output, which a custom hook replaces: validation issues,
 * and for an unknown error every `stack` of its cause chain, then a non-Error tail as a string.
 */
export const printServerErrorLikeSvelteKit = ({ error, issues, kind }: ServerErrorConsoleInput): void => {
  if (kind === 'validation') {
    console.error('Remote function schema validation failed:', issues);
    return;
  }
  if (kind !== 'unknown') {
    return;
  }
  let current: unknown = error;
  while (current instanceof Error) {
    if (current.stack) {
      console.error(current.stack);
    }
    current = current.cause;
  }
  if (current) {
    console.error(String(current));
  }
};
