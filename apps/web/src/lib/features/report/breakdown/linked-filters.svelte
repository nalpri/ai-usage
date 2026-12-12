<script lang="ts">
  import { type FocusedDateDomain, projectFocusedBreakdown } from '@ai-usage/report-core/focused-report-query';
  import { page } from '$app/state';
  import { campaignMapFixtureRows } from '../../../foundation/campaign-map-fixture';
  import { type DashboardSearch, hasDashboardCriteria } from '../../../foundation/dashboard/dashboard-search';
  import type { SearchNavigationIntent } from '../../../foundation/navigation/search-intent';
  import { dashboardUrlFor, parseDashboardSearchUrl } from '../../../foundation/navigation/svelte/dashboard-url';
  import { demoReportPayload } from '../../../foundation/report-data';
  import type { RuntimeMode } from '../../../foundation/runtime-mode';
  import type { ReportClient } from '../../../rpc/report-client';
  import { dashboardSearchCodec } from '../../shell/navigation';
  import { useShellNavigationOwner } from '../../shell/navigation-owner-context';
  import ActiveFilters from './active-filters.svelte';
  import FilterBar from './filter-bar.svelte';
  import { createBreakdownNavigation } from './navigation';
  import { readSelection, type SelectionSource } from './selection';

  let {
    activityRevision,
    awaitingRevision = false,
    client,
    generatedAt,
    revision,
    mode,
    dateDomain = null,
    timeZone = demoReportPayload.timeZone,
    machines = [],
  }: {
    activityRevision?: string | undefined;
    awaitingRevision?: boolean;
    client: ReportClient;
    generatedAt: string;
    revision: string;
    mode: RuntimeMode;
    dateDomain?: FocusedDateDomain | null;
    timeZone?: string | undefined;
    machines?: readonly { value: string; label: string }[];
  } = $props();
  const owner = useShellNavigationOwner();
  let failure = $state(false);
  const search = $derived(parseDashboardSearchUrl(new URL(page.url.href), dashboardSearchCodec));
  const source = $derived<SelectionSource>({
    awaitingRevision,
    generatedAt,
    revision,
    timeZone,
    read:
      mode === 'live'
        ? readSelection(client)
        : (request) =>
            Promise.resolve(
              projectFocusedBreakdown(campaignMapFixtureRows, { ...demoReportPayload, generatedAt }, request),
            ),
  });
  const navigate: SearchNavigationIntent<DashboardSearch> = (update, options) => {
    const next = update(search);
    const url = dashboardUrlFor(new URL(page.url.href), next, dashboardSearchCodec);
    if (url.href === page.url.href) {
      return false;
    }
    if (next.group === search.group) {
      url.searchParams.delete('selectedCampaign');
      url.searchParams.delete('selectedSession');
    }
    failure = false;
    owner.goto(url, { reset: false, replace: options?.replace ?? false }).catch(() => {
      failure = true;
    });
    return true;
  };
  const navigation = createBreakdownNavigation(navigate);
  const presentMachineLabel = (value: string) => machines.find((item) => item.value === value)?.label ?? value;
</script>
<FilterBar
  {activityRevision}
  {navigate}
  {navigation}
  period={{ dateDomain, generatedAt, range: search.range }}
  {presentMachineLabel}
  {search}
  {source}
>
  {#if hasDashboardCriteria(search)}
    <ActiveFilters hidden={0} hideCounts {navigation} {presentMachineLabel} {search} total={0} visible={0} />
  {/if}
</FilterBar>
{#if failure}
  <p role="alert">Could not update the selection. Try again.</p>
{/if}
