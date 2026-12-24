<script lang="ts">
  import Page from '../../../src/routes/observatory/+page.svelte';
  import type { PageProps } from '../../../src/routes/observatory/$types';

  let props: PageProps = $props();
</script>

<Page {...props} />
