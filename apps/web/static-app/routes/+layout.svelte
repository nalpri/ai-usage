<script lang="ts">
  import { onMount } from 'svelte';
  import { afterNavigate } from '$app/navigation';
  import Layout from '../../src/routes/+layout.svelte';
  import type { LayoutProps } from '../../src/routes/$types';

  let { children, ...props }: LayoutProps = $props();

  // The document says that it is loading until there is a page, and hears Back and Forward until the router does
  // (`vite.static.config.ts`). The first ends before the router looks for the place in the page, and the second after it.
  onMount(() => document.getElementById('opening')?.setAttribute('hidden', ''));
  afterNavigate(() => document.getElementById('opening')?.remove());
</script>

<Layout {...props}>{@render children()}</Layout>
