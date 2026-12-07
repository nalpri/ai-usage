<script lang="ts">
  import { shellLocationFor } from '#lib/features/shell/navigation.ts';
  import SourcesPage from '#lib/features/sources/sources-page.svelte';
  import { page } from '$app/state';
</script>

<svelte:head><title>{shellLocationFor(page.url).documentTitle}</title></svelte:head>
<SourcesPage />
