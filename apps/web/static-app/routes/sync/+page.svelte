<script lang="ts">
  import Page from '../../../src/routes/sync/+page.svelte';
  import type { PageProps } from '../../../src/routes/sync/$types';

  let props: PageProps = $props();
</script>

<Page {...props} />
