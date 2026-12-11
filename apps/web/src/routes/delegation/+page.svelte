<script lang="ts">
  import DelegationPage from '#lib/features/delegation/delegation-page.svelte';
  import { destinationHref, shellLocationFor } from '#lib/features/shell/navigation.ts';
  import { page } from '$app/state';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
</script>

<svelte:head><title>{shellLocationFor(page).documentTitle}</title></svelte:head>
<DelegationPage {data} linkTo={(destination) => destinationHref(page, destination)} />
