import { queryOptions } from '@tanstack/svelte-query';
import type { WorkJournalClient } from '../../rpc/work-journal-client';
import type { WebQueryRuntime } from '../composition';
import { type LiveLocalReadQueryKey, liveLocalReadKey } from '../keys';
import { webQueryPolicies } from '../policies';

export interface WorkJournalQueryContext {
  readonly browser: boolean;
  readonly enabled: boolean;
}

/** The Journal's one identity: a live read of this machine's harness files, no parameters. */
export const workJournalKey = (): LiveLocalReadQueryKey => liveLocalReadKey('work-journal');

/** The Journal on the live-local-read policy: re-read every ten seconds while visible (ADR 0120). */
export const workJournalQueryOptions = (client: Pick<WorkJournalClient, 'read'>, context: WorkJournalQueryContext) =>
  queryOptions({
    ...webQueryPolicies.liveLocalRead,
    enabled: context.browser && context.enabled,
    queryFn: ({ signal }) => client.read({ signal }),
    queryKey: workJournalKey(),
  });

/**
 * Reads the Journal into the runtime's cache during the document load; rejects when the read fails, so
 * the route load can carry the failure as page data instead of dehydrating it.
 */
export const prefetchWorkJournal = async (
  runtime: WebQueryRuntime,
  client: Pick<WorkJournalClient, 'read'>,
): Promise<void> => {
  await runtime.queryClient.query(workJournalQueryOptions(client, { browser: false, enabled: true }));
};
