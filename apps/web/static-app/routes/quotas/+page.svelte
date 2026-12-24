<script lang="ts">
  import Page from '../../../src/routes/quotas/+page.svelte';
  import type { PageProps } from '../../../src/routes/quotas/$types';

  let props: PageProps = $props();
</script>

<Page {...props} />
