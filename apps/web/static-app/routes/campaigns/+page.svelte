<script lang="ts">
  import Page from '../../../src/routes/campaigns/+page.svelte';
  import type { PageProps } from '../../../src/routes/campaigns/$types';

  let props: PageProps = $props();
</script>

<Page {...props} />
