<script lang="ts">
  import Layout from '../../../src/routes/skills/+layout.svelte';
  import type { LayoutProps } from '../../../src/routes/skills/$types';

  let { children, ...props }: LayoutProps = $props();
</script>

<Layout {...props}>{@render children()}</Layout>
