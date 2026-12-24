<script lang="ts">
  import { onMount } from 'svelte';
  import Layout from '../../src/routes/+layout.svelte';
  import type { LayoutProps } from '../../src/routes/$types';

  let { children, ...props }: LayoutProps = $props();

  // The document says that it is loading until there is a page (`vite.static.config.ts`).
  onMount(() => document.getElementById('opening')?.remove());
</script>

<Layout {...props}>{@render children()}</Layout>
