<script lang="ts">
  import { shellLocationFor } from '#lib/features/shell/navigation.ts';
  import WorkJournalPage from '#lib/features/work/journal/work-journal-page.svelte';
  import { page } from '$app/state';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
</script>

<svelte:head><title>{shellLocationFor(page).documentTitle}</title></svelte:head>
<WorkJournalPage {data} />
