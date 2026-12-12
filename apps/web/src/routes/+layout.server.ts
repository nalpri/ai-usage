import { ORPCError } from '@orpc/client';
import { loadOptionalActivityRange } from '#lib/features/shell/activity-range-load.ts';
import { loadOptionalQuotaRail } from '#lib/features/shell/quota-load.ts';
import type { WebQueryHydrationState } from '#lib/query/client.ts';
import { createInProcessWebRpcClient } from '#lib/server/rpc/in-process-client.server.ts';
import type { LayoutServerLoad } from './$types';

const emptyQueryState: WebQueryHydrationState = { dehydratedState: { mutations: [], queries: [] } };

export const load: LayoutServerLoad = async ({ depends, isDataRequest, locals, request }) => {
  depends('ai-usage:provider-quota');
  const runtimeMode = locals.runtimeMode;
  if (isDataRequest || runtimeMode === 'demo') {
    return { activityRangeQueryState: emptyQueryState, quotaQueryState: emptyQueryState, runtimeMode };
  }
  // Both optional shell reads share the document request's in-process client; each still fails alone.
  let rpc: ReturnType<typeof createInProcessWebRpcClient> | undefined;
  const createRpc = (): ReturnType<typeof createInProcessWebRpcClient> => {
    rpc ??= createInProcessWebRpcClient(request);
    return rpc;
  };
  const [quotaQueryState, activityRangeQueryState] = await Promise.all([
    loadOptionalQuotaRail({
      createRpc: () => (locals.quotaE2eFailure ? Promise.reject(new ORPCError('Unavailable')) : createRpc()),
    }),
    loadOptionalActivityRange({ createRpc }),
  ]);
  return {
    activityRangeQueryState,
    quotaQueryState,
    runtimeMode,
    ...(locals.quotaE2eFailure ? { quotaE2eFailure: true } : {}),
  };
};
