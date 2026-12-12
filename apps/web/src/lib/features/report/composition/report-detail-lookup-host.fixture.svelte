<script lang="ts">
  // Tests: the component context a live destination gives its detail lookup (the query client), so the
  // lookup's own queries, memories and route effect run as they do in the browser.
  import { type QueryClient, setQueryClientContext } from '@tanstack/svelte-query';
  import { untrack } from 'svelte';
  import { createReportDetailLookup } from './report-detail-lookup.svelte';

  type LookupOptions = Parameters<typeof createReportDetailLookup>[0];

  const {
    lookup,
    onLookup,
    queryClient,
  }: {
    lookup: LookupOptions;
    onLookup: (created: ReturnType<typeof createReportDetailLookup>) => void;
    queryClient: QueryClient;
  } = $props();

  // Created once, at initialisation, as the destination creates it.
  untrack(() => {
    setQueryClientContext(queryClient);
    onLookup(createReportDetailLookup(lookup));
  });
</script>
