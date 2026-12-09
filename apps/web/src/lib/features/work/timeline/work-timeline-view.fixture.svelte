<script lang="ts">
  import { QueryClientProvider } from '@tanstack/svelte-query';
  import { type Component, untrack } from 'svelte';
  import { createWebQueryClient } from '../../../query/client';

  // The timeline view takes its dataset from Query: a server render shows the answer seeded here,
  // as a cached answer would be shown in the app. Nothing here adds markup around the view.
  let {
    view: View,
    props,
    seed,
  }: {
    view: Component<Record<string, unknown>>;
    props: Record<string, unknown>;
    seed: { readonly data: unknown; readonly key: readonly unknown[] };
  } = $props();
  const seeded = (answer: typeof seed) => {
    const client = createWebQueryClient();
    client.setQueryData(answer.key, answer.data);
    return client;
  };
  // Seeded once, as the app seeds its client once: a later seed is a new render.
  const queryClient = untrack(() => seeded(seed));
</script>

<QueryClientProvider client={queryClient}><View {...props} /></QueryClientProvider>
