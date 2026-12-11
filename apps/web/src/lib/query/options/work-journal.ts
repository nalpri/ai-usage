import { queryOptions } from '@tanstack/svelte-query';
import type { WorkJournalClient } from '../../rpc/work-journal-client';
import type { WebQueryRuntime } from '../composition';
import { type CollectionSwrQueryKey, collectionSwrKey, type LiveLocalReadQueryKey, liveLocalReadKey } from '../keys';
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

/** One session's card: a store read, so it lives on the collection cadence, keyed by the CLI session. */
export const workJournalSessionKey = (cliSessionId: string): CollectionSwrQueryKey =>
  collectionSwrKey('work-journal-session', cliSessionId);

/**
 * The card of one Journal session. Its only producer is the engine's collection cycle, so it follows
 * the collection-facts policy; it is read only while its entry is open.
 */
export const workJournalSessionQueryOptions = (
  client: Pick<WorkJournalClient, 'session'>,
  cliSessionId: string,
  context: WorkJournalQueryContext,
) =>
  queryOptions({
    ...webQueryPolicies.collectionFactsSwr,
    enabled: context.browser && context.enabled,
    queryFn: ({ signal }) => client.session(cliSessionId, { signal }),
    queryKey: workJournalSessionKey(cliSessionId),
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
