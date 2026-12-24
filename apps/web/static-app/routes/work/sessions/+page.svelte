<script lang="ts">
  import Page from '../../../../src/routes/work/sessions/+page.svelte';
  import type { PageProps } from '../../../../src/routes/work/sessions/$types';

  let props: PageProps = $props();
</script>

<Page {...props} />
