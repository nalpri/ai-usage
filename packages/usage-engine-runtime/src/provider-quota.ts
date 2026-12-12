import {
  collectCodexRolloutQuotaBatch,
  createCodexAppServerBatchSource,
  type ProviderQuotaBatchSource,
} from '@ai-usage/local-collectors';
import type { LocalHistoryError } from '@ai-usage/local-machine/errors';
import {
  LocalHistoryStorage,
  type LocalHistoryStorage as LocalHistoryStorageService,
} from '@ai-usage/local-machine/local-history';
import { ensureMachineConfig } from '@ai-usage/local-machine/machine-config';
import type { UsageMachine } from '@ai-usage/report-core/snapshot';
import {
  clearProviderQuotaCursors,
  importProviderQuotaBatch,
  queryLatestProviderQuotaObservations,
  queryProviderQuotaSourceState,
  queryProviderQuotaSourceStates,
  recordProviderQuotaSourceAttempt,
  type UsageStoreError,
  usageStorePath,
} from '@ai-usage/usage-store/writer';
import { Effect } from 'effect';
import {
  CODEX_QUOTA_SOURCE_IDENTITY,
  createProviderQuotaRefresh,
  type ProviderQuotaRefreshAborted,
  type ProviderQuotaRefreshResult,
  type ProviderQuotaSourceIdentity,
  type ResolvedProviderQuotaRefreshInput,
} from './provider-quota-refresh';

const LIVE_CADENCE_MS = 5 * 60 * 1000;

export interface ProviderQuotaRuntimeOptions {
  backfillSource?: ProviderQuotaBatchSource | null;
  /** Defaults to Codex. Pass another identity to refresh a different provider's windows. */
  identity?: ProviderQuotaSourceIdentity;
  liveCadenceMs?: number;
  liveSource?: ProviderQuotaBatchSource;
  now?: () => Date;
}

export interface ProviderQuotaRefreshInput {
  dbPath?: string;
  machine?: UsageMachine;
  options?: ProviderQuotaRuntimeOptions;
  signal?: AbortSignal;
}

export type { ProviderQuotaRefreshResult } from './provider-quota-refresh';
export { ProviderQuotaRefreshAborted } from './provider-quota-refresh';

const productionBackfillSource = (storage: LocalHistoryStorageService): ProviderQuotaBatchSource => ({
  collect: (request) =>
    collectCodexRolloutQuotaBatch(request).pipe(Effect.provideService(LocalHistoryStorage, storage)),
});

const runProviderQuotaRefresh = createProviderQuotaRefresh<UsageStoreError>({
  clearCursors: clearProviderQuotaCursors,
  importBatch: importProviderQuotaBatch,
  queryBackfillStates: queryProviderQuotaSourceStates,
  queryLatest: queryLatestProviderQuotaObservations,
  queryLiveState: queryProviderQuotaSourceState,
  recordAttempt: recordProviderQuotaSourceAttempt,
});

export const refreshLocalProviderQuotas = (
  input: ProviderQuotaRefreshInput = {},
): Effect.Effect<
  ProviderQuotaRefreshResult,
  LocalHistoryError | ProviderQuotaRefreshAborted | UsageStoreError,
  LocalHistoryStorageService
> =>
  Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    const machine = input.machine ?? (yield* ensureMachineConfig);
    const resolved: ResolvedProviderQuotaRefreshInput = {
      backfillSource:
        input.options?.backfillSource === undefined ? productionBackfillSource(storage) : input.options.backfillSource,
      dbPath: input.dbPath ?? usageStorePath(storage.home),
      identity: input.options?.identity ?? CODEX_QUOTA_SOURCE_IDENTITY,
      liveCadenceMs: input.options?.liveCadenceMs ?? LIVE_CADENCE_MS,
      liveSource: input.options?.liveSource ?? createCodexAppServerBatchSource(),
      machine,
      now: input.options?.now?.() ?? new Date(),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    };
    return yield* runProviderQuotaRefresh(resolved);
  });
