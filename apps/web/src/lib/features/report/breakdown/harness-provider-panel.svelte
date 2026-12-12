<script lang="ts">
  import { css } from '@ai-usage/design-system/css';
  import {
    actionRow,
    groupCount,
    groupHeader,
    groupPanel,
    groupRow,
    groupRows,
    groupTitle,
    SegmentedControl,
    searchInput,
    unavailableText,
  } from '@ai-usage/design-system/svelte';
  import { analyticsBreakdownCsv, reportCsvFilename } from '@ai-usage/report-core/csv';
  import type { FocusedBreakdownGroup } from '@ai-usage/report-core/focused-report-query';
  import type { BreakdownSort } from '../../../foundation/dashboard/dashboard-search';
  import { fmtNum } from '../../../foundation/presentation/format';
  import ReportSharingActions from '../actions/report-sharing-actions.svelte';
  import BreakdownRow from './breakdown-row.svelte';
  import { harnessProviderView, providerPairCountLabel } from './harness-provider-model';
  import { projectBreakdownRow } from './model';

  let {
    generatedAt,
    groups,
    harnessProviderGroups,
    onHarnessFilter,
    onProviderFilter,
    onSortChange,
    sort,
  }: {
    generatedAt: string;
    groups: readonly FocusedBreakdownGroup[];
    harnessProviderGroups: readonly FocusedBreakdownGroup[];
    onHarnessFilter: (value: string) => void;
    onProviderFilter: (value: string) => void;
    onSortChange: (sort: BreakdownSort) => void;
    sort: BreakdownSort;
  } = $props();

  const findInTable = css({
    '& summary': { cursor: 'pointer', color: 'muted', fontSize: '13px', py: '8px' },
    '& input': { maxW: 'full' },
  });
  let query = $state('');
  let expandedHarnesses: readonly string[] = $state([]);
  const view = $derived(harnessProviderView(groups, harnessProviderGroups, query, sort, expandedHarnesses));
  const maxKnownCost = $derived(Math.max(0, ...view.parents.map(({ group }) => group.costSum)));
  const sortItems = [
    { label: 'Value', value: 'value' },
    { label: 'Tokens', value: 'tokens' },
    { label: 'Sessions', value: 'sessions' },
  ] as const satisfies readonly { readonly label: string; readonly value: BreakdownSort }[];
  const changeSort = (value: string): void => {
    if (value === 'value' || value === 'tokens' || value === 'sessions') {
      onSortChange(value);
    }
  };
  const toggleHarness = (harness: string): void => {
    expandedHarnesses = expandedHarnesses.includes(harness)
      ? expandedHarnesses.filter((value) => value !== harness)
      : [...expandedHarnesses, harness];
  };
  const createExport = async (): Promise<{ csv: string; filename: string }> => ({
    csv: analyticsBreakdownCsv(view.exportRows),
    filename: reportCsvFilename('harnesses', generatedAt),
  });
  const hierarchyBlock = css({
    borderBottom: '1px solid token(colors.line)',
    _last: { borderBottom: '0' },
  });
  const hierarchyChildren = css({ minW: 0, border: '0', m: 0, p: 0 });
</script>

<section class={groupPanel} data-breakdown-panel="harness-providers">
  <header class={groupHeader}>
    <h2 class={groupTitle}>Harnesses & providers</h2>
    <span
      class={groupCount}
      title={`${fmtNum(view.parents.length)} harnesses · ${providerPairCountLabel(view.pairCount)}`}
      >{fmtNum(view.parents.length)}
      harnesses · {providerPairCountLabel(view.pairCount)}</span
    >
    <div class={actionRow} style:grid-column="1 / -1">
      <details class={findInTable}>
        <summary>Find in harnesses{query ? ' · active' : ''}</summary>
        <input
          aria-label="Find in harnesses"
          class={searchInput}
          placeholder="Find in harnesses"
          type="search"
          bind:value={query}
        >
      </details>
      <SegmentedControl
        ariaLabel="Sort breakdown"
        defaultValue="value"
        items={sortItems}
        onValueChange={changeSort}
        value={sort}
      />
      <ReportSharingActions {createExport} />
    </div>
  </header>
  <div class={groupRows}>
    {#if view.parents.length === 0}
      <div class={groupRow} role="status"><div class={unavailableText}>No breakdown rows match this search</div></div>
    {:else}
      {#each view.parents as parent (parent.group.key)}
        {@const parentView = projectBreakdownRow(parent.group, parent.group.key, maxKnownCost)}
        <section class={hierarchyBlock} data-harness-total={parent.group.harness}>
          <BreakdownRow
            {...parent.expandable ? { controlsId: parent.controlsId } : {}}
            expanded={parent.expanded}
            hierarchy
            onFilter={() => onHarnessFilter(parent.group.key)}
            {...parent.expandable && !view.searchActive ? { onToggle: () => toggleHarness(parent.group.key) } : {}}
            {...parent.soleProvider === null ? {} : { soleProvider: parent.soleProvider }}
            view={parentView}
          />
          {#if parent.children.length > 0}
            <fieldset aria-label={`Providers for ${parent.group.key}`} class={hierarchyChildren} id={parent.controlsId}>
              {#each parent.children as child (child.group.provider)}
                <BreakdownRow
                  child
                  hierarchy
                  onFilter={() => onProviderFilter(child.group.provider)}
                  view={projectBreakdownRow(child.group, child.label, maxKnownCost)}
                />
              {/each}
            </fieldset>
          {/if}
        </section>
      {/each}
    {/if}
  </div>
</section>
