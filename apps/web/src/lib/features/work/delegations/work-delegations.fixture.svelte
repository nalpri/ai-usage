<script lang="ts">
  import { type QueryClient, QueryClientProvider } from '@tanstack/svelte-query';
  import type { ComponentProps } from 'svelte';
  import WebQueryProvider from '../../../query/provider.svelte';
  import WorkDelegations from './work-delegations.svelte';

  let {
    delegations,
    queryClient,
  }: {
    delegations: ComponentProps<typeof WorkDelegations>;
    /** A client whose cache already holds the jobs read's state (an answer, a failure); omit it for a fresh one. */
    queryClient?: QueryClient;
  } = $props();
</script>

{#if queryClient}
  <QueryClientProvider client={queryClient}> <WorkDelegations {...delegations} /> </QueryClientProvider>
{:else}
  <WebQueryProvider>
    <WorkDelegations {...delegations} />
  </WebQueryProvider>
{/if}
