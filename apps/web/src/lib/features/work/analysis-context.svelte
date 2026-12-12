<script lang="ts">
  import { css } from '@ai-usage/design-system/css';

  const contextStyle = css({
    color: 'muted',
    fontSize: '13px',
    py: '6px',
    '& a': { color: 'accent', textDecoration: 'underline', textUnderlineOffset: '3px' },
    _print: { display: 'none' },
  });

  import { page } from '$app/state';
  import { hasActiveDashboardFilters, serializeDashboardDateRange } from '../../foundation/dashboard/dashboard-search';
  import { parseDashboardSearchUrl } from '../../foundation/navigation/svelte/dashboard-url';
  import { dashboardSearchCodec, destinationHref, selectionSourceUrl } from '../shell/navigation';

  const selection = $derived(
    parseDashboardSearchUrl(selectionSourceUrl(page.route.id, new URL(page.url.href)), dashboardSearchCodec),
  );
  const count = $derived(
    [
      selection.q,
      selection.timeCell,
      ...selection.machine,
      ...selection.harness,
      ...selection.origin,
      ...Object.values(selection.filters).flat(),
    ].filter(Boolean).length,
  );
</script>
{#if hasActiveDashboardFilters(selection) || selection.group?.length}
  <p class={contextStyle}>
    <a href={destinationHref(page, '/')}
      >Analysis · {serializeDashboardDateRange(selection.range)}{count
        ? ` · ${count}${count === 1 ? ' filter' : ' filters'}`
        : ''}</a
    >
    · Saved for reports and waves only
  </p>
{/if}
