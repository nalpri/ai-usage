<script lang="ts">
  import ReportRoot from '#lib/features/report/core/report-root.svelte';
  import { shellLocationFor } from '#lib/features/shell/navigation.ts';
  import { page } from '$app/state';
  import type { LayoutProps } from './$types';

  let { children, data }: LayoutProps = $props();
</script>

<!-- The one title owner of the report and its session and campaign detail routes. -->
<svelte:head><title>{shellLocationFor(page.url).documentTitle}</title></svelte:head>
<!--
  The report is a layout, not a page, so a session or campaign detail route
  below it keeps the mounted table, its filters and its scroll position. The
  child page carries only the route identity; the panel reads it from the URL.
-->
<ReportRoot {data} />
{@render children()}
