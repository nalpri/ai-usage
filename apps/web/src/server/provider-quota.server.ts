import {
  type ProviderQuotaHistoryRequest,
  type ProviderQuotaHistoryResult,
  parseProviderQuotaHistoryRequest,
} from '@ai-usage/report-core/provider-quota';
import { Effect } from 'effect';

interface QuotaHistoryOptions {
  readonly dbPath?: string;
  readonly now?: () => Date;
  readonly signal?: AbortSignal;
}

export type ProviderQuotaHistoryReader = (
  request: ProviderQuotaHistoryRequest,
  options?: { readonly signal?: AbortSignal },
) => Promise<ProviderQuotaHistoryResult>;

// Keep the store and runtime paths out of demo and E2E, and load them only after input validation.
const loadLiveProviderQuotaHistoryReader = async ({
  dbPath,
  now,
}: QuotaHistoryOptions): Promise<ProviderQuotaHistoryReader> => {
  const [{ queryProviderQuotaHistory }, { resolveUsageWebRuntimePaths }] = await Promise.all([
    import('@ai-usage/report-data/provider-quota-history'),
    import('./usage-runtime-paths.server'),
  ]);
  return async (request, { signal } = {}) => {
    signal?.throwIfAborted();
    const read = () =>
      Effect.runPromise(
        Effect.result(
          queryProviderQuotaHistory({
            ...request,
            dbPath: dbPath ?? resolveUsageWebRuntimePaths().databasePath,
            ...(now === undefined ? {} : { now }),
          }),
        ),
        signal === undefined ? undefined : { signal },
      );
    let result: Awaited<ReturnType<typeof read>>;
    try {
      result = await read();
    } catch (error) {
      signal?.throwIfAborted();
      throw error;
    }
    signal?.throwIfAborted();
    if (result._tag === 'Failure') {
      throw new Error('Provider quota history is unavailable.');
    }
    return result.success;
  };
};

export const getProviderQuotaHistoryForServer = async (
  request: ProviderQuotaHistoryRequest,
  options: QuotaHistoryOptions = {},
  loadLiveReader: () => Promise<ProviderQuotaHistoryReader> = () => loadLiveProviderQuotaHistoryReader(options),
): Promise<ProviderQuotaHistoryResult> => {
  const parsed = parseProviderQuotaHistoryRequest(request);
  const { signal } = options;
  signal?.throwIfAborted();
  const readLive = await loadLiveReader();
  const result = await readLive(parsed, signal ? { signal } : {});
  signal?.throwIfAborted();
  return result;
};
