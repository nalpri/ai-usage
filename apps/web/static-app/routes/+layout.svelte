<script lang="ts">
  import Layout from '../../src/routes/+layout.svelte';
  import type { LayoutProps } from '../../src/routes/$types';

  let { children, ...props }: LayoutProps = $props();
</script>

<Layout {...props}>{@render children()}</Layout>
