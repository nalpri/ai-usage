import { randomUUID } from 'node:crypto';
import {
  type FailureCauseRules,
  makeAiUsageWideEventResource,
  type TaggedErrorPolicy,
  type WideEventResourceService,
  type WideEventSink,
} from '@ai-usage/effect-runtime';
import { makeSilentWideEventSinkLayer, makeWebWideEventSinkLayer } from '@ai-usage/effect-runtime/node';
import { Effect, Exit, Layer, Scope } from 'effect';
import {
  type WebReadObservabilityRuntime,
  webReadObservabilityRuntimeRegistry,
} from '../lib/server/observability/web-read-runtime-registry.server';
import { getServerRuntimeMode } from './runtime-mode.server';
import { projectWebWideEvent } from './wide-event-presentation.server';

type WebReadServices = WideEventResourceService | WideEventSink;

export type { WebReadObservabilityRuntime } from '../lib/server/observability/web-read-runtime-registry.server';

const BUILTIN_ERROR_NAMES = [
  'AbortError',
  'AggregateError',
  'Error',
  'RangeError',
  'SyntaxError',
  'TimeoutError',
  'TypeError',
] as const;

/**
 * How web failures project into wide events (ADR 0014): keys are exact `_tag` or `name` values,
 * and every named field holds a code-owned union (never a path or a message). A new web error class
 * needs a row here, or it is recorded as `unclassified`.
 *
 * `ORPCError` keeps the default `name` `'Error'`, so its row is reached only through the
 * `{ _tag: 'ORPCError', code }` stand-in that procedure observation builds.
 */
export const webFailureCauseRules: FailureCauseRules = new Map([
  ['UsageStoreError', { operationField: 'operation', reasonField: 'reason' }],
  ['ServedRevisionQueryError', { reasonField: 'reason' }],
  ['UsageEngineControlError', { reasonField: 'code' }],
  ['UsageEngineContractError', { reasonField: 'reason' }],
  ['UsageEngineCommandCompletionError', { reasonField: 'code' }],
  ['UsageEngineRendezvousError', { reasonField: 'reason' }],
  ['DelegationEngineConnectionError', { reasonField: 'code' }],
  ['ReportRpcServiceError', { reasonField: 'reason' }],
  ['BoundedStdoutProcessError', { reasonField: 'kind' }],
  ['ORPCError', { reasonField: 'code' }],
  ['WorkThreadServiceUnavailableError', {}],
  ['WorkAttentionReadError', { reasonField: 'tag' }],
  ['WorkAttemptsReadError', { reasonField: 'tag' }],
  ['WorkEngineCommandError', { reasonField: 'tag' }],
  ...BUILTIN_ERROR_NAMES.map((name) => [name, {}] as const),
]);

/** The classifier policy of web boundaries: no public messages, causes projected by the web rules. */
export const WEB_ERROR_POLICY: TaggedErrorPolicy = {
  allowedTags: new Set<string>(),
  causeRules: webFailureCauseRules,
};

const makeWebReadSinkLayer = (): Layer.Layer<WebReadServices> => {
  const testRuntime = getServerRuntimeMode() === 'e2e';
  const resource = makeAiUsageWideEventResource({
    instanceId: randomUUID(),
    nodeEnvironment: process.env.NODE_ENV,
    surface: 'web',
    testRuntime,
  });
  return testRuntime
    ? makeSilentWideEventSinkLayer(resource)
    : makeWebWideEventSinkLayer({ projector: projectWebWideEvent, resource });
};

export const createWebReadObservabilityRuntime = async (
  layer: Layer.Layer<WebReadServices> = makeWebReadSinkLayer(),
): Promise<WebReadObservabilityRuntime> => {
  const scope = Effect.runSync(Scope.make());
  const context = await Effect.runPromise(Layer.buildWithScope(layer, scope)).catch(async (error: unknown) => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
    throw error;
  });
  let disposal: Promise<void> | undefined;
  return {
    dispose: () => {
      disposal ??= Effect.runPromise(Scope.close(scope, Exit.void));
      return disposal;
    },
    runEffect: (effect, options) => {
      if (disposal) {
        return Promise.reject(new Error('Web read observability has already stopped.'));
      }
      return Effect.runPromise(
        effect.pipe(Effect.provide(context)),
        options?.signal === undefined ? undefined : { signal: options.signal },
      );
    },
  };
};

export const runWebReadEffect = <Value, Failure>(
  effect: Effect.Effect<Value, Failure, WebReadServices>,
  options?: { readonly signal?: AbortSignal },
): Promise<Value> => webReadObservabilityRuntimeRegistry.runEffect(effect, options);
