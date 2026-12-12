import type { WorkAttentionDataset } from '@ai-usage/report-core/work-attention';
import { queryWorkAttention } from '@ai-usage/report-data/work-attention-read';
import { usageStoreErrorReasonFrom } from '@ai-usage/usage-store/reader';
import type { WorkAttentionInput } from '@ai-usage/web-contract/work';
import { Effect, type Result } from 'effect';
import type { RuntimeMode } from '../lib/foundation/runtime-mode';
import { WorkAttentionReadError } from '../lib/server/rpc/work';
import { getServerRuntimeMode } from './runtime-mode.server';
import { resolveUsageWebRuntimePaths } from './usage-runtime-paths.server';

/**
 * The server side of `work.attention` (ADR 0050). Live mode reads the usage store read-only
 * through the one read model in `report-data`; e2e mode serves the same read model over a
 * disposable store seeded once per process; demo mode exposes nothing. A failure throws a
 * `WorkAttentionReadError` naming one of the procedure's declared errors, with a public message that
 * never carries a path; the store's failure stays its cause.
 */

export interface WorkAttentionServerOptions {
  /** Overrides the runtime database path; tests point it at a disposable store. */
  readonly dbPath?: string;
  readonly mode?: RuntimeMode;
  readonly now?: () => Date;
  readonly signal?: AbortSignal;
}

const INCOMPATIBLE_STORE_REASONS = new Set(['corrupt', 'schema-too-new', 'schema-too-old']);

export const readWorkAttentionFromStore = async (input: {
  readonly dbPath: string;
  readonly now?: () => Date;
  readonly request: WorkAttentionInput;
  readonly signal?: AbortSignal;
}): Promise<WorkAttentionDataset> => {
  input.signal?.throwIfAborted();
  let result: Result.Result<WorkAttentionDataset, unknown>;
  try {
    result = await Effect.runPromise(
      Effect.result(
        queryWorkAttention({
          dbPath: input.dbPath,
          ...(input.request.scope === undefined ? {} : { scope: input.request.scope }),
          ...(input.request.sinceDays === undefined ? {} : { sinceDays: input.request.sinceDays }),
          ...(input.request.limit === undefined ? {} : { limit: input.request.limit }),
          ...(input.request.machineId === undefined || input.request.machineId === null
            ? {}
            : { machineId: input.request.machineId }),
          ...(input.now === undefined ? {} : { now: input.now() }),
        }),
      ),
      input.signal === undefined ? undefined : { signal: input.signal },
    );
  } catch (error) {
    input.signal?.throwIfAborted();
    throw error;
  }
  input.signal?.throwIfAborted();
  if (result._tag === 'Success') {
    return result.success;
  }
  const cause = { cause: result.failure };
  const reason = usageStoreErrorReasonFrom(result.failure);
  if (reason === 'schema-too-old') {
    throw new WorkAttentionReadError(
      'IncompatibleStore',
      'The usage store has not been upgraded for this version yet; the engine upgrades it when it next starts.',
      cause,
    );
  }
  if (reason !== undefined && INCOMPATIBLE_STORE_REASONS.has(reason)) {
    throw new WorkAttentionReadError(
      'IncompatibleStore',
      'The usage store is not compatible with this version of the application.',
      cause,
    );
  }
  throw new WorkAttentionReadError('Unavailable', 'Work attention could not be read from the usage store.', cause);
};

export const readWorkAttentionForServer = async (
  request: WorkAttentionInput,
  options: WorkAttentionServerOptions = {},
): Promise<WorkAttentionDataset> => {
  const mode = options.mode ?? getServerRuntimeMode();
  if (mode === 'demo') {
    throw new WorkAttentionReadError('ForbiddenDemo', 'Work attention is unavailable in demo mode.');
  }
  if (mode === 'e2e') {
    const fixture = await import('./work-attention-e2e-fixture.server');
    return await fixture.readE2EWorkAttention(request);
  }
  return await readWorkAttentionFromStore({
    dbPath: options.dbPath ?? resolveUsageWebRuntimePaths().databasePath,
    ...(options.now === undefined ? {} : { now: options.now }),
    request,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
};
