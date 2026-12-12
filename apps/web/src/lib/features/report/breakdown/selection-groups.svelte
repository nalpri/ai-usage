<script lang="ts">
  import {
    focusedTimelineDimensionLabel,
    MAX_SELECTION_GROUPS,
    type SelectionGroup,
  } from '@ai-usage/report-core/focused-report-query';
  import { isSessionOrigin } from '@ai-usage/report-core/session-query';
  import { createQuery } from '@tanstack/svelte-query';
  import { browser } from '$app/env';
  import type { DashboardSearch } from '../../../foundation/dashboard/dashboard-search';
  import type { SearchNavigationIntent } from '../../../foundation/navigation/search-intent';
  import { groupLabel, type SelectionSource, selectionQuery } from './selection';
  import { selectionPalette } from './styles';

  let {
    search,
    source,
    navigate,
  }: { search: DashboardSearch; source: SelectionSource; navigate: SearchNavigationIntent<DashboardSearch> } = $props();
  const query = createQuery(() => selectionQuery(source, search, search.group ?? [], browser));
  const top = $derived(query.data?.filter((row) => row.dimension === search.group?.[0]) ?? []);
  const children = $derived(query.data?.filter((row) => row.dimension === search.group?.[1]) ?? []);
  const max = $derived(top[0]?.sessions ?? 1);
  const focus = (groups: SelectionGroup[]) =>
    navigate(
      (current) => {
        const next = { ...current, filters: { ...current.filters } };
        for (const { dimension, key } of groups) {
          if (!key) {
            continue;
          }
          if (dimension === 'origin') {
            if (isSessionOrigin(key)) {
              next.origin = [key];
            }
          } else if (dimension === 'harness' || dimension === 'machine') {
            next[dimension] = [key];
          } else {
            next.filters[dimension] = key;
          }
        }
        return next;
      },
      { resetScroll: false, keepFocus: true },
    );
</script>
{#snippet group(
  row: SelectionGroup,
  parent?: SelectionGroup,
)}
  <button
    disabled={!row.key || (parent !== undefined && !parent.key)}
    onclick={() => focus(parent ? [parent, row] : [row])}
    title={row.key ? `Filter to ${groupLabel(row)}` : 'No recorded value'}
    type="button"
  >
    <span>{groupLabel(row)}</span><i aria-hidden="true" style:width={`${(100 * row.sessions) / max}%`}></i>
    <strong>{row.sessions.toLocaleString()} {row.sessions === 1 ? 'session' : 'sessions'}</strong>
  </button>
{/snippet}
<details class={['groups', selectionPalette]} data-selection-groups open>
  <summary>{search.group?.map(focusedTimelineDimensionLabel).join(' → ')} <span> · Sessions</span></summary>
  {#if query.isError}
    <p role="alert">Groups unavailable. <button onclick={() => query.refetch()} type="button">Retry</button></p>
  {:else if !query.data}
    <p role="status">Loading groups…</p>
  {:else if !top.length}
    <p>No sessions in this selection.</p>
  {:else}
    <div class="list">
      {#each top.slice(0, MAX_SELECTION_GROUPS) as item (item.key)}
        {@render group(item)}
        {#each children.slice(0, MAX_SELECTION_GROUPS).filter((row) => row.parent === item.key) as sub (sub.key)}
          <div class="sub">{@render group(sub, item)}</div>
        {/each}
      {/each}
    </div>
    {#if top.length > MAX_SELECTION_GROUPS || children.length > MAX_SELECTION_GROUPS}
      <p>Showing the top {MAX_SELECTION_GROUPS} groups per level. Select a group to narrow the results.</p>
    {/if}
    {#if search.group?.includes('model')}
      <p>A session can appear under several models. The total counts each session once.</p>
    {/if}
  {/if}
</details>
<style>
  .groups {
    min-width: 0;
    margin-block: 8px;
    font-size: 13px;
    color: var(--analysis-ink);
  }
  summary {
    padding: 7px 0;
    font-weight: 600;
    cursor: pointer;
  }
  summary span,
  p,
  .sub {
    color: var(--analysis-muted);
  }
  .list {
    max-height: 230px;
    padding-inline: 3px 10px;
    overflow: auto;
    scrollbar-width: thin;
  }
  button {
    font: inherit;
    color: inherit;
    cursor: pointer;
  }
  .list button {
    display: grid;
    grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr) 112px;
    gap: 14px;
    align-items: center;
    width: 100%;
    min-height: 34px;
    text-align: left;
    border-bottom: 1px solid var(--analysis-line);
  }
  .list button:hover:not(:disabled) {
    color: var(--analysis-accent);
  }
  .list button:disabled {
    cursor: default;
  }
  button span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  button strong {
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    text-align: right;
  }
  i {
    height: 3px;
    background: var(--analysis-accent);
    border-radius: 2px;
  }
  .sub {
    padding-left: 24px;
    font-size: 12px;
  }
  p {
    padding-block: 6px;
  }
  @media (max-width: 640px) {
    .list button {
      grid-template-columns: minmax(0, 1fr) 98px;
      min-height: 44px;
    }
    .list i {
      display: none;
    }
  }
</style>
