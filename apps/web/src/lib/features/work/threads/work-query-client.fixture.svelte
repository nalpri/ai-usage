<script lang="ts">
  import { QueryClientProvider } from '@tanstack/svelte-query';
  import type { Component } from 'svelte';
  import { createWebQueryClient } from '../../../query/client';

  // The Work forms send their commands as Query mutations, so a server render needs the client in
  // context, as the root layout gives it in the app. Nothing here adds markup around the view.
  let { view: View, props }: { view: Component<Record<string, unknown>>; props: Record<string, unknown> } = $props();
  const queryClient = createWebQueryClient();
</script>

<QueryClientProvider client={queryClient}><View {...props} /></QueryClientProvider>
