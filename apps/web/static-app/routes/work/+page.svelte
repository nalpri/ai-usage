<script lang="ts">
  import Page from '../../../src/routes/work/+page.svelte';
  import type { PageProps } from '../../../src/routes/work/$types';

  let props: PageProps = $props();
</script>

<Page {...props} />
