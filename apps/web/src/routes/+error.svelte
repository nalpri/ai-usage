<script lang="ts">
  import ErrorRouteOwner from '#lib/features/shell/error-route-owner.svelte';
  import { errorDocumentTitle } from '#lib/features/shell/navigation.ts';
  import { page } from '$app/state';
</script>

<svelte:head><title>{errorDocumentTitle(page.status)}</title></svelte:head>
<ErrorRouteOwner />
