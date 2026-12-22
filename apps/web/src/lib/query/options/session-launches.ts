import type { SessionLaunchesRequest } from '@ai-usage/report-core/session-launch-query';
import { queryOptions } from '@tanstack/svelte-query';
import type { SessionLaunchesClient } from '../../rpc/session-launches-client';
import { immutableRevisionKey } from '../keys';
import { webQueryPolicies } from '../policies';

/**
 * Launches are facts beside the rows, imported by the collection that publishes a revision. Keying them on the
 * revision whose sessions they connect re-reads them exactly when the drawn sessions can have changed.
 */
export const sessionLaunchesQueryOptions = (
  client: SessionLaunchesClient,
  revision: string,
  request: SessionLaunchesRequest,
  execution: { readonly browser: boolean },
) =>
  queryOptions({
    ...webQueryPolicies.immutableRevision,
    enabled: execution.browser,
    queryFn: async ({ signal }) => ({ request, result: await client.launches(request, signal) }),
    queryKey: immutableRevisionKey('session-launches', revision, JSON.stringify(request), 'launches'),
  });
