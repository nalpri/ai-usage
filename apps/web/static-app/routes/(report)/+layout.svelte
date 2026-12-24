<script lang="ts">
  import Layout from '../../../src/routes/(report)/+layout.svelte';
  import type { LayoutProps } from '../../../src/routes/(report)/$types';

  let { children, ...props }: LayoutProps = $props();
</script>

<Layout {...props}>{@render children()}</Layout>
