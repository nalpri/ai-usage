<script lang="ts">
  import ObservatoryPage from '#lib/features/observatory/observatory-page.svelte';
  import { shellLocationFor } from '#lib/features/shell/navigation.ts';
  import { page } from '$app/state';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
</script>

<svelte:head><title>{shellLocationFor(page.url).documentTitle}</title></svelte:head>
<ObservatoryPage {data} />
