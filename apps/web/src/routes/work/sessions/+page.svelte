<script lang="ts">
  import { shellLocationFor } from '#lib/features/shell/navigation.ts';
  import WorkPage from '#lib/features/work/work-page.svelte';
  import { page } from '$app/state';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
</script>

<svelte:head><title>{shellLocationFor(page.url).documentTitle}</title></svelte:head>
<WorkPage {data} />
