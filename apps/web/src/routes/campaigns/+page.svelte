<script lang="ts">
  import CampaignsPage from '#lib/features/campaigns/campaigns-page.svelte';
  import { shellLocationFor } from '#lib/features/shell/navigation.ts';
  import { page } from '$app/state';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
</script>

<svelte:head><title>{shellLocationFor(page.url).documentTitle}</title></svelte:head>
<CampaignsPage {data} />
