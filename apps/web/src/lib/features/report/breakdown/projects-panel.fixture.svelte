<script lang="ts">
  import type { ComponentProps } from 'svelte';
  import WebQueryProvider from '../../../query/provider.svelte';
  import ProjectsPanel from './projects-panel.svelte';

  let props: ComponentProps<typeof ProjectsPanel> = $props();
</script>

<WebQueryProvider> <ProjectsPanel {...props} /> </WebQueryProvider>
