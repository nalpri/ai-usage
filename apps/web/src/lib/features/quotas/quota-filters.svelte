<script lang="ts">
  import type { FocusedDateDomain } from '@ai-usage/report-core/focused-report-query';
  import { page } from '$app/state';
  import type { DashboardSearch } from '../../foundation/dashboard/dashboard-search';
  import type { SearchNavigationIntent } from '../../foundation/navigation/search-intent';
  import { dashboardUrlFor } from '../../foundation/navigation/svelte/dashboard-url';
  import ActiveFilters from '../report/breakdown/active-filters.svelte';
  import FilterBar from '../report/breakdown/filter-bar.svelte';
  import { createBreakdownNavigation } from '../report/breakdown/navigation';
  import type { FilterChoice } from '../report/breakdown/selection';
  import { dashboardSearchCodec, quotaFocus } from '../shell/navigation';
  import { useShellNavigationOwner } from '../shell/navigation-owner-context';
  import { zone } from './display';

  let {
    search,
    generatedAt,
    dateDomain,
    choices,
  }: { search: DashboardSearch; generatedAt: string; dateDomain: FocusedDateDomain | null; choices: FilterChoice[] } =
    $props();
  const owner = useShellNavigationOwner();
  let failure = $state(false);
  // Session-level filters have no meaning for provider allowances. They travel
  // with the URL but the local choices expose only the two recorded dimensions.
  const local = $derived({
    ...dashboardSearchCodec.defaults,
    range: search.range,
    harness: search.harness,
    machine: search.machine,
  });
  const navigate: SearchNavigationIntent<DashboardSearch> = (update, options) => {
    const { harness, machine, range } = update(local);
    const url = dashboardUrlFor(new URL(page.url.href), { ...search, harness, machine, range }, dashboardSearchCodec);
    url.searchParams.delete('period');
    const focus = quotaFocus(url);
    if (focus !== quotaFocus(new URL(page.url.href))) {
      url.searchParams.set('provider', focus);
      url.searchParams.delete('window');
    }
    if (url.href === page.url.href) {
      return false;
    }
    failure = false;
    owner.goto(url, { reset: false, replace: options?.replace ?? false, preserveScroll: true }).catch(() => {
      failure = true;
    });
    return true;
  };
  const navigation = createBreakdownNavigation(navigate);
  const presentMachineLabel = (value: string) =>
    choices.find((choice) => choice.dimension === 'machine' && choice.key === value)?.label ?? value;
</script>
<FilterBar
  {navigate}
  {navigation}
  period={{ dateDomain, generatedAt, range: search.range }}
  {presentMachineLabel}
  search={local}
  source={{ choices, generatedAt, timeZone: zone }}
>
  {#if local.harness.length || local.machine.length}
    <ActiveFilters hidden={0} hideCounts {navigation} {presentMachineLabel} search={local} total={0} visible={0} />
  {/if}
</FilterBar>
{#if failure}
  <p role="alert">Could not change the selection.</p>
{/if}
