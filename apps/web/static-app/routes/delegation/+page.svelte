<script lang="ts">
  import Page from '../../../src/routes/delegation/+page.svelte';
  import type { PageProps } from '../../../src/routes/delegation/$types';

  let props: PageProps = $props();
</script>

<Page {...props} />
