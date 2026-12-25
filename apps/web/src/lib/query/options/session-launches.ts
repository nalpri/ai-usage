import type { SessionLaunchesRequest } from '@ai-usage/report-core/session-launch-query';
import { queryOptions } from '@tanstack/svelte-query';
import type { SessionLaunchesClient } from '../../rpc/session-launches-client';
import { collectionSwrKey } from '../keys';
import { webQueryPolicies } from '../policies';

/**
 * Launches are facts beside the rows: collection stores them without publishing a revision, so no revision says
 * when to read them again. They follow the collection cadence, and the last answer stays drawn meanwhile.
 */
export const sessionLaunchesQueryOptions = (
  client: SessionLaunchesClient,
  request: SessionLaunchesRequest,
  execution: { readonly browser: boolean },
) =>
  queryOptions({
    ...webQueryPolicies.collectionFactsSwr,
    enabled: execution.browser,
    queryFn: async ({ signal }) => ({ request, result: await client.launches(request, signal) }),
    queryKey: collectionSwrKey('session-launches', JSON.stringify(request)),
  });
