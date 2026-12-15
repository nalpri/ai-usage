<script lang="ts">
  import { ORPCError } from '@orpc/client';
  import { createQuery } from '@tanstack/svelte-query';
  import { untrack } from 'svelte';
  import { browser } from '$app/env';
  import type { RuntimeMode } from '../../foundation/runtime-mode';
  import { type QuotaQueryClient, quotaRailQueryOptions } from '../../query/options/quota';
  import { createRetainedQueryFailure } from '../../query/retained-failure.svelte';
  import { useOptionalWebQueryRpcContext } from '../../query/rpc-context.svelte';
  import { createReportClient } from '../../rpc/report-client';
  import {
    type ProviderQuotaLinks,
    providerQuotaRailEntriesForQuery,
    providerQuotaRailQueryView,
  } from './provider-quota-rail';
  import UnavailableRegion from './unavailable-region.svelte';

  let {
    links,
    runtimeMode,
    quotaE2eFailure = false,
  }: { links: ProviderQuotaLinks; runtimeMode: RuntimeMode; quotaE2eFailure?: boolean } = $props();
  const fixtureEnabled = untrack(() => runtimeMode === 'e2e' && quotaE2eFailure);
  let failOnce = fixtureEnabled;
  const rpc = useOptionalWebQueryRpcContext()?.rpc;
  const client: QuotaQueryClient = {
    getProviderQuotaHistory: async (...parameters) => {
      if (failOnce) {
        failOnce = false;
        throw new ORPCError('Unavailable');
      }
      if (!rpc) {
        throw new Error('The shared browser RPC context is unavailable.');
      }
      return await createReportClient(rpc).getProviderQuotaHistory(...parameters);
    },
  };
  const query = createQuery(() =>
    quotaRailQueryOptions(client, {
      browser,
      enabled: runtimeMode === 'live' || fixtureEnabled,
    }),
  );
  const entries = $derived(providerQuotaRailEntriesForQuery(query));
  // With no reading yet, Query clears the failure while a poll, a focus refetch or a Retry asks again;
  // the unavailable region and its focused Retry stay until an answer settles.
  const failure = createRetainedQueryFailure(() => query);
  const view = $derived(
    providerQuotaRailQueryView({ failed: failure.current !== null, hasReadings: query.data !== undefined }),
  );
  const retry = async (): Promise<void> => {
    await query.refetch({ throwOnError: true });
  };
</script>

{@render links(entries)}
{#if view === 'unavailable'}
  <UnavailableRegion compact label="Provider quota" onRetry={retry} />
{:else if view === 'readings-refresh-failed'}
  <UnavailableRegion compact label="Provider quota refresh" onRetry={retry} />
{/if}
