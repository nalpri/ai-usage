<script lang="ts">
  import { QueryClientProvider } from '@tanstack/svelte-query';
  import { type Component, untrack } from 'svelte';
  import { createWebQueryClient } from '../../../query/client';

  // The Work forms send their commands as Query mutations, so a server render needs the client in
  // context, as the root layout gives it in the app. A view that takes its dataset from Query shows
  // the optional seeded answer, as a cached answer would be shown in the app. Nothing here adds
  // markup around the view.
  let {
    view: View,
    props,
    seed,
  }: {
    view: Component<Record<string, unknown>>;
    props: Record<string, unknown>;
    seed?: { readonly data: unknown; readonly key: readonly unknown[] };
  } = $props();
  const createClient = (answer: typeof seed) => {
    const client = createWebQueryClient();
    if (answer !== undefined) {
      client.setQueryData(answer.key, answer.data);
    }
    return client;
  };
  // Created once, as the app creates its client once: a later seed is a new render.
  const queryClient = untrack(() => createClient(seed));
</script>

<QueryClientProvider client={queryClient}><View {...props} /></QueryClientProvider>
