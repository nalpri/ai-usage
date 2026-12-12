<script lang="ts">
  import type { ComponentProps } from 'svelte';
  import WebQueryProvider from '../../../query/provider.svelte';
  import WorkAttempts from './work-attempts.svelte';

  let { attempts }: { attempts: ComponentProps<typeof WorkAttempts> } = $props();
</script>

<!-- A Retry region reads the query client, as it does on the page. -->
<WebQueryProvider>
  <WorkAttempts {...attempts} />
</WebQueryProvider>
