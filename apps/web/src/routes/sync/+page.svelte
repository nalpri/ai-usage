<script lang="ts">
  import { shellLocationFor } from '#lib/features/shell/navigation.ts';
  import { useSourceControl } from '#lib/features/sources/context.svelte.ts';
  import SyncRoot from '#lib/features/sync/sync-root.svelte';
  import { page } from '$app/state';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
  const sourceControl = useSourceControl();
  const connection = $derived(sourceControl.state().connection);
</script>

<svelte:head><title>{shellLocationFor(page.url).documentTitle}</title></svelte:head>
<SyncRoot {connection} {data} />
