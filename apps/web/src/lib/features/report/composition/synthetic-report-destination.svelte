<script lang="ts">
  import { applyCampaignLabelOverrideMutation, type CampaignLabelOverride } from '@ai-usage/report-core/campaign-label';
  import {
    buildFocusedDateDomain,
    type FocusedOverviewSessionItem,
    type FocusedTimelineSeries,
    matchesFocusedReportQuery,
    projectFocusedBreakdown,
    projectFocusedOverview,
    projectFocusedSupport,
  } from '@ai-usage/report-core/focused-report-query';
  import {
    enrichSessionPresentationRow,
    type SessionPresentationRow,
    sessionQueryFingerprint,
  } from '@ai-usage/report-core/session-query';
  import type { QueryClient } from '@tanstack/svelte-query';
  import { onDestroy, untrack } from 'svelte';
  import { browser } from '$app/env';
  import {
    campaignDisplayLabelFor,
    campaignLabelFor,
    focusedCampaignLabelContext,
    indexCampaignLabelOverrides,
    presentCampaignTimelineSeries,
    presentFocusedOverviewSessionItem,
    presentServedCampaignDisplayRow,
  } from '../../../foundation/campaign-label-overrides';
  import { buildCampaignTableRows, buildCampaignViews } from '../../../foundation/dashboard/dashboard-model';
  import {
    type DashboardSearch,
    primaryDashboardTabFor,
    serializeDashboardTimeCell,
  } from '../../../foundation/dashboard/dashboard-search';
  import {
    machineFreshnessSnapshotFromFocused,
    machineFreshnessStatusLabel,
    machineLabelPresentationForSnapshot,
  } from '../../../foundation/machine-freshness-presentation';
  import type { SearchNavigationIntent } from '../../../foundation/navigation/search-intent';
  import type { TimelineValue } from '../../../foundation/overview-model';
  import { withSessionDisplayTitle } from '../../../foundation/presentation/display-title';
  import { demoReportPayload } from '../../../foundation/report-data';
  import type { RuntimeMode } from '../../../foundation/runtime-mode';
  import { sessionAnalysisTargetForOverviewRow } from '../../../foundation/session/session-analysis-target';
  import {
    columnVisibilityFromDiff,
    columnVisibilitySearchForVisibility,
    sortFromSortingState,
  } from '../../../foundation/session/session-table-schema';
  import { applyStateUpdate } from '../../../foundation/table/state';
  import type { SessionClientAdapter } from '../../../rpc/session-client';
  import { routeForRow } from '../../sessions/detail/detail-selection';
  import SessionDetailQuerySlot from '../../sessions/detail/session-detail-query-slot.svelte';
  import type { SessionRoute } from '../../sessions/detail/session-route';
  import type { SessionSelectionInput } from '../../sessions/detail/types';
  import { reportUnexpectedPrefetchFailure } from '../../shell/prefetch-errors';
  import { useSessionWindowAnchorOwner } from '../../shell/session-window-anchor-context';
  import CampaignLabelEditor from '../actions/campaign-label-editor.svelte';
  import type { CampaignLabelEditorState } from '../actions/campaign-label-editor-state';
  import CampaignSessionControls from '../actions/campaign-session-controls.svelte';
  import QuotaHistoryOwner from '../actions/quota-history-owner.svelte';
  import ActiveFilters from '../breakdown/active-filters.svelte';
  import { createBreakdownNavigation } from '../breakdown/navigation';
  import { overviewResultScope } from '../overview/overview-result-scope';
  import { buildProviderStatusViews, providerHistoryAvailable } from '../provider-status-model';
  import {
    reportRangeProjection,
    resolveTimelineGranularity,
    type TimelineGranularityPreference,
  } from '../range/report-range-model';
  import { reportEmptyStateFor } from '../report-empty-state';
  import { activeTimelineSeriesKeys } from './active-timeline-series';
  import { createFocusedReportE2EFixture } from './focused-report-e2e-fixture';
  import { importReportLazyModule } from './lazy-module-e2e-fixture';
  import { createLazyModuleLoader } from './lazy-module-loader';
  import { E2E_PROVIDER_QUOTA_FIXTURE_POINT_COUNT } from './provider-quota-e2e-fixture';
  import ReportDestinationPresentation from './report-destination-presentation.svelte';
  import { reportRegionStaleness } from './report-region-staleness';
  import { reportDestinationForSearch } from './report-search';

  import SessionIdentityPublisher from './session-identity-publisher.svelte';

  type DashboardBreakdownModule = typeof import('../breakdown/dashboard-breakdown.svelte');
  type SessionTableModule = typeof import('../../sessions/table/session-table.svelte');

  let {
    detailRoute,
    mode,
    modelsHref,
    navigate,
    onDetailRouteChange,
    onOpenRowChange = () => undefined,
    queryClient,
    search,
  }: {
    detailRoute: SessionRoute | null;
    mode: Extract<RuntimeMode, 'demo' | 'e2e'>;
    modelsHref: string;
    navigate: SearchNavigationIntent<DashboardSearch>;
    onDetailRouteChange: (route: SessionRoute | null, closingRowId: string | null) => void;
    onOpenRowChange?: (rowId: string | null) => void;
    queryClient: QueryClient;
    search: DashboardSearch;
  } = $props();

  const sessionWindowAnchorOwner = useSessionWindowAnchorOwner();
  const runtimeMode = untrack(() => mode);
  const revision = untrack(() => `synthetic-${runtimeMode}`);
  const responseFixture = untrack(() => (browser && mode === 'e2e' ? createFocusedReportE2EFixture() : undefined));
  const quotaHistoryAvailable =
    runtimeMode === 'e2e' && providerHistoryAvailable(E2E_PROVIDER_QUOTA_FIXTURE_POINT_COUNT, true);
  let renderedSearch = $state<DashboardSearch>(untrack(() => search));
  let renderedSearchKey = JSON.stringify(untrack(() => search));
  let pending = $state(false);
  let refreshError = $state<string | null>(null);
  let dashboardBreakdownModule = $state<DashboardBreakdownModule>();
  let dashboardBreakdownLoadFailed = $state(false);
  let sessionTableModule = $state<SessionTableModule>();
  let sessionTableLoadFailed = $state(false);
  const dashboardBreakdownLoader = createLazyModuleLoader({
    importModule: () =>
      importReportLazyModule({
        enabled: runtimeMode === 'e2e',
        importModule: () => import('../breakdown/dashboard-breakdown.svelte'),
        target: 'breakdown',
      }),
    onFailureChange: (failed) => (dashboardBreakdownLoadFailed = failed),
    onLoaded: (module) => (dashboardBreakdownModule = module),
  });
  const sessionTableLoader = createLazyModuleLoader({
    importModule: () =>
      importReportLazyModule({
        enabled: runtimeMode === 'e2e',
        importModule: () => import('../../sessions/table/session-table.svelte'),
        target: 'sessions',
      }),
    onFailureChange: (failed) => (sessionTableLoadFailed = failed),
    onLoaded: (module) => (sessionTableModule = module),
  });
  let responseGeneration = 0;
  const acquireSearch = async (requestedSearch: DashboardSearch, requestedKey: string): Promise<void> => {
    const generation = ++responseGeneration;
    pending = true;
    refreshError = null;
    try {
      await responseFixture?.waitForResponse();
      if (generation !== responseGeneration) {
        return;
      }
      renderedSearch = requestedSearch;
      renderedSearchKey = requestedKey;
    } catch (cause) {
      if (generation === responseGeneration) {
        refreshError = cause instanceof Error ? cause.message : 'The report request failed.';
      }
      reportUnexpectedPrefetchFailure(cause);
    } finally {
      if (generation === responseGeneration) {
        pending = false;
      }
    }
  };
  $effect(() => {
    const requestedSearch = search;
    const requestedKey = JSON.stringify(requestedSearch);
    if (!responseFixture) {
      renderedSearch = requestedSearch;
      renderedSearchKey = requestedKey;
      return;
    }
    if (requestedKey === renderedSearchKey) {
      return;
    }
    acquireSearch(requestedSearch, requestedKey).catch(reportUnexpectedPrefetchFailure);
  });
  // Once the rendered payload describes the committed range, the local preview has nothing left to
  // add, so it retires here rather than on pointerup — the same contract as the live destination.
  let previewRetiredForRangeKey = '';
  $effect(() => {
    const committedRangeKey = JSON.stringify(renderedSearch.range);
    if (committedRangeKey === previewRetiredForRangeKey) {
      return;
    }
    previewRetiredForRangeKey = committedRangeKey;
    draggedWindowPreview = null;
  });
  onDestroy(() => {
    responseGeneration += 1;
  });
  const { rows: demoSerializedRows, tableRows: _tableRows, ...reportSupport } = demoReportPayload;
  const serializedRows = responseFixture?.overviewRows ?? demoSerializedRows;
  const allRows = serializedRows.map(enrichSessionPresentationRow);
  const derivedCampaignLabels = new Map(
    buildCampaignTableRows(allRows, allRows, [{ desc: true, id: 'date' }]).flatMap((row) =>
      row.campaignKey ? ([[row.campaignKey, row.sessionLabel]] as const) : [],
    ),
  );
  const harnessOptions = [...new Set(allRows.map(({ harness }) => harness))].sort();
  const machineOptions = [
    ...new Map(
      allRows.flatMap((row) =>
        row.source?.machineId
          ? [
              [
                row.source.machineId,
                { label: row.source.machineLabel ?? row.source.machineId, value: row.source.machineId },
              ],
            ]
          : [],
      ),
    ).values(),
  ];
  const support = projectFocusedSupport(
    reportSupport,
    { harness: harnessOptions, machine: machineOptions, truncated: false },
    { revision },
    { providerRows: allRows },
  );
  const totalSessionCount =
    responseFixture?.bootstrap.support.analytics.sessionCount ?? support.support.analytics.sessionCount;
  const syntheticMachineFreshness = {
    kind: 'available',
    machines: [{ id: 'fixture-machine', label: 'Fixture Machine', lastSeenAt: reportSupport.generatedAt }],
    observedAt: '2026-07-12T12:00:00.000Z',
    omittedMachines: 0,
    skippedRows: 0,
  } as const;
  const focusedMachineFreshness = runtimeMode === 'e2e' ? syntheticMachineFreshness : support.machineFreshness;
  const machineSnapshot = machineFreshnessSnapshotFromFocused(focusedMachineFreshness);
  const supportMachineSnapshot = machineFreshnessSnapshotFromFocused(support.machineFreshness);
  const machineFreshnessStatus = runtimeMode === 'e2e' ? machineFreshnessStatusLabel(machineSnapshot) : null;
  const displayedFreshnessStatus = $derived.by(() => {
    if (runtimeMode === 'demo') {
      return 'Synthetic data';
    }
    return responseFixture ? machineFreshnessStatusLabel(supportMachineSnapshot) : machineFreshnessStatus;
  });
  const displayedFreshnessUnavailable = $derived(
    responseFixture ? supportMachineSnapshot.kind === 'unavailable' : machineSnapshot.kind === 'unavailable',
  );
  const machinePresentations = new Map(
    machineOptions.map(({ label, value }) => [
      value,
      machineLabelPresentationForSnapshot({ id: value, label }, machineSnapshot),
    ]),
  );
  const providers = buildProviderStatusViews(reportSupport, allRows, reportSupport.generatedAt);
  let dimension = $state<'campaign' | 'harness' | 'machine' | 'model' | 'origin' | 'provider' | 'project'>('harness');
  let granularityPreference = $state<TimelineGranularityPreference>('auto');
  const syntheticDateDomain = buildFocusedDateDomain(
    allRows.flatMap((row) => (row.activeTime === null ? [] : [row.activeTime])),
  );
  const granularity = $derived(
    resolveTimelineGranularity(
      granularityPreference,
      reportRangeProjection(renderedSearch.range, new Date(reportSupport.generatedAt), syntheticDateDomain).dayCount,
    ),
  );
  let timelineValue = $state<TimelineValue>('cost');
  // Headline value of the window under the pointer, so the hero keeps tracking the brush now that a
  // gesture only commits on release. This payload recomputes in memory, so the committed range
  // itself is the signal to retire the preview.
  let draggedWindowPreview = $state<{ apiValue: number; lowerBound: boolean } | null>(null);
  let detailRows = $state<readonly SessionPresentationRow[]>([]);
  let sessionDrawerClosing = false;
  let quotaHistoryOpen = $state(false);
  let campaignLabelOverrides = $state<readonly CampaignLabelOverride[]>([]);
  const navigation = createBreakdownNavigation((update, options) => navigate(update, options));
  const destination = $derived(
    reportDestinationForSearch(renderedSearch, reportSupport.generatedAt, { dimension, granularity }),
  );
  const requestedDestination = $derived(
    reportDestinationForSearch(search, reportSupport.generatedAt, {
      dimension,
      granularity: resolveTimelineGranularity(
        granularityPreference,
        reportRangeProjection(search.range, new Date(reportSupport.generatedAt), syntheticDateDomain).dayCount,
      ),
    }),
  );
  const regionStaleness = $derived(
    reportRegionStaleness(destination.focused ?? undefined, requestedDestination.focused),
  );
  const syntheticSessionQuery = $derived({ ...destination.sessions, cursor: null, revision });
  const focusedQuery = $derived({
    filters: destination.sessions.filters,
    range: destination.sessions.range,
    revision,
  });
  const overview = $derived(
    projectFocusedOverview(serializedRows, reportSupport, {
      includeAdvanced: true,
      query: focusedQuery,
      timeline: { dimension, granularity },
    }),
  );
  const breakdown = $derived(projectFocusedBreakdown(serializedRows, reportSupport, { query: focusedQuery }));
  const reportEmptyState = $derived(
    reportEmptyStateFor({
      matchingSessionCount: overview.summary.sessionCount,
      // The same period the period control states, so a filtered-zero view says which one it searched.
      periodSummary: reportRangeProjection(
        renderedSearch.range,
        new Date(reportSupport.generatedAt),
        overview.dateDomain,
      ).summary,
      totalSessionCount,
    }),
  );
  const primary = $derived(primaryDashboardTabFor(renderedSearch.tab));
  $effect(() => {
    if (primary === 'breakdown' && !dashboardBreakdownModule) {
      dashboardBreakdownLoader.start();
    } else if (primary === 'sessions' && !sessionTableModule) {
      sessionTableLoader.start();
    }
  });
  const retryReportDestination = async (): Promise<void> => {
    if (refreshError && responseFixture) {
      await acquireSearch(search, JSON.stringify(search));
      return;
    }
    if (primary === 'breakdown' && dashboardBreakdownLoadFailed) {
      await dashboardBreakdownLoader.retry();
      return;
    }
    if (primary === 'sessions' && sessionTableLoadFailed) {
      await sessionTableLoader.retry();
    }
  };
  const activeDestinationLoadFailed = $derived(
    (primary === 'breakdown' && dashboardBreakdownLoadFailed) || (primary === 'sessions' && sessionTableLoadFailed),
  );
  const visibleRows = $derived(
    allRows.filter((row) => matchesFocusedReportQuery(row, focusedQuery, reportSupport.timeZone)),
  );
  const presentCampaignRow = (
    row: SessionPresentationRow,
    index: ReadonlyMap<string, string>,
  ): SessionPresentationRow => {
    const campaignKey = row.campaignKey;
    if (!campaignKey) {
      return row;
    }
    const derivedLabel = derivedCampaignLabels.get(campaignKey) ?? row.sessionLabel;
    return presentServedCampaignDisplayRow({ ...row, sessionLabel: derivedLabel }, index);
  };
  const campaignIndex = $derived(indexCampaignLabelOverrides(campaignLabelOverrides));
  const columnVisibility = $derived(columnVisibilityFromDiff(renderedSearch.cols, renderedSearch.colsBase));
  const sorting = $derived([{ ...renderedSearch.sort }]);
  const tableRows = $derived(
    buildCampaignTableRows(allRows, visibleRows, sorting).map((row) => presentCampaignRow(row, campaignIndex)),
  );
  // The panel follows the URL here too: every row is local, so a route resolves
  // against the table's campaign aggregates, the rows the reader was looking at,
  // and finally every row of the payload.
  const selection = $derived.by((): SessionSelectionInput | null => {
    const route = detailRoute;
    if (route === null) {
      return null;
    }
    const candidates: readonly SessionPresentationRow[] =
      route.kind === 'campaign'
        ? [...tableRows, ...detailRows]
        : [...detailRows, ...tableRows, ...visibleRows, ...allRows];
    const row =
      route.kind === 'campaign'
        ? candidates.find(
            (candidate) => candidate.campaignKey === route.campaignKey && candidate.campaignTotalCount !== undefined,
          )
        : candidates.find((candidate) => candidate.rowId === route.rowId && (candidate.campaignTotalCount ?? 1) <= 1);
    return row === undefined ? null : { row, target: sessionAnalysisTargetForOverviewRow(row) };
  });
  const selectedRowId = $derived(selection?.row.rowId ?? null);
  $effect(() => {
    onOpenRowChange(selectedRowId);
  });
  const changeSelection = (next: SessionSelectionInput | null): void => {
    if (next === null) {
      onDetailRouteChange(null, selection?.row.rowId ?? null);
      return;
    }
    onDetailRouteChange(routeForRow(next.row), null);
  };
  const selectedCampaignView = $derived.by(() => {
    const campaignKey = selection?.row.campaignKey;
    if (!campaignKey) {
      return;
    }
    return buildCampaignViews(allRows, visibleRows).find((campaign) => campaign.campaignKey === campaignKey);
  });
  const sessionResetKey = $derived(
    JSON.stringify({
      filters: destination.sessions.filters,
      range: destination.sessions.range,
    }),
  );
  const activeSeriesKeys = $derived(activeTimelineSeriesKeys(renderedSearch, dimension));
  const selectedCampaignEditor = $derived.by((): CampaignLabelEditorState | undefined => {
    const row = selection?.row;
    const campaignKey = row?.campaignKey;
    if (!campaignKey) {
      return;
    }
    const derivedLabel = derivedCampaignLabels.get(campaignKey) ?? row.sessionLabel;
    const mutate = (label: string | null): Promise<string> => {
      const nextOverrides = applyCampaignLabelOverrideMutation(campaignLabelOverrides, { campaignKey, label });
      const nextIndex = indexCampaignLabelOverrides(nextOverrides);
      campaignLabelOverrides = nextOverrides;
      republishSelectedCampaign(campaignKey, nextIndex);
      return Promise.resolve(campaignLabelFor(nextIndex, campaignKey, derivedLabel));
    };
    return {
      campaignKey,
      effectiveLabel: campaignLabelFor(campaignIndex, campaignKey, derivedLabel),
      hasOverride: campaignIndex.has(campaignKey),
      loadError: null,
      loadStatus: 'ready',
      mutationError: null,
      mutationStatus: 'idle',
      onRename: async (label) => await mutate(label),
      onReset: async () => await mutate(null),
      onRetry: async () => true,
    };
  });
  const presentMachineLabel = (value: string): string =>
    (runtimeMode === 'e2e' ? machinePresentations.get(value)?.label : undefined) ??
    machineOptions.find((option) => option.value === value)?.label ??
    value;
  const presentMachineSeries = (key: string, label: string) =>
    runtimeMode === 'e2e'
      ? machineLabelPresentationForSnapshot({ id: key, label }, machineSnapshot)
      : { freshness: 'unavailable' as const, label };
  const presentCampaignSeries = (series: FocusedTimelineSeries): FocusedTimelineSeries =>
    presentCampaignTimelineSeries(series, campaignIndex);
  const presentSessionItem = (item: FocusedOverviewSessionItem): FocusedOverviewSessionItem =>
    presentFocusedOverviewSessionItem(item, (campaignKey, derivedLabel) =>
      campaignDisplayLabelFor(campaignIndex, campaignKey, derivedLabel),
    );
  const unavailable = (): Promise<never> =>
    Promise.reject(new Error('Synthetic session detail transport is unavailable.'));
  const syntheticClient: SessionClientAdapter = {
    campaignChildren: unavailable,
    detail: unavailable,
    lookup: unavailable,
    neighbors: unavailable,
    page: unavailable,
    vcs: unavailable,
  };
  const republishSelectedCampaign = (campaignKey: string, index: ReadonlyMap<string, string>): void => {
    if (sessionDrawerClosing) {
      return;
    }
    const activeSelection = selection;
    if (!(activeSelection && activeSelection.row.campaignKey === campaignKey)) {
      return;
    }
    const row = presentCampaignRow(activeSelection.row, index);
    detailRows = detailRows.map((candidate) =>
      candidate.rowId === row.rowId ? row : presentCampaignRow(candidate, index),
    );
  };

  const selectOverviewSession = (item: FocusedOverviewSessionItem): void => {
    if (sessionDrawerClosing) {
      return;
    }
    const presented = presentSessionItem(item);
    const campaignContext = focusedCampaignLabelContext(presented);
    const presentedRow = campaignContext
      ? withSessionDisplayTitle({ ...presented.row, campaignKey: campaignContext.campaignKey }, presented.label)
      : presented.row;
    detailRows = visibleRows;
    changeSelection({ row: presentedRow, target: sessionAnalysisTargetForOverviewRow(presentedRow) });
  };
  const selectSessionRow = (row: SessionPresentationRow): void => {
    if (sessionDrawerClosing) {
      return;
    }
    detailRows = tableRows;
    // Top-level table rows are campaign aggregates; loaded campaign members are plain
    // sessions. The route helper tells them apart; clicking the open row closes it.
    changeSelection(selectedRowId === row.rowId ? null : { row, target: sessionAnalysisTargetForOverviewRow(row) });
  };
</script>
{#snippet campaignLabelSlot()}
  {#if selectedCampaignEditor}
    <CampaignLabelEditor editor={selectedCampaignEditor} />
  {/if}
{/snippet}
{#snippet campaignSlot()}
  {#if selectedCampaignView && selection?.row}
    <CampaignSessionControls
      campaign={selection.row}
      collection={{
        items: selectedCampaignView.allRows,
        loading: false,
        nextCursor: null,
        totalCount: selectedCampaignView.totalCount,
      }}
      onClearCampaignFilter={(campaignKey) => {
        if (renderedSearch.filters.campaign === campaignKey) {
          navigation.clearFieldFilter('campaign');
        }
      }}
      onLoadMoreCampaignSessions={() => undefined}
      onSelectSession={selectSessionRow}
      query={syntheticSessionQuery}
      rolledUpClassifierCount={Math.max(0, selectedCampaignView.visibleRows.length - selectedCampaignView.visibleCount)}
      visibleRows={selectedCampaignView.visibleRows}
    />
  {/if}
{/snippet}
{#snippet activeFilterSummary(
  _filterPending: boolean,
)}
  <ActiveFilters
    hidden={Math.max(0, totalSessionCount - overview.summary.sessionCount)}
    {navigation}
    pending={_filterPending && pending}
    {presentMachineLabel}
    {search}
    stale={_filterPending}
    total={totalSessionCount}
    visible={overview.summary.sessionCount}
  />
{/snippet}

{#snippet summary()}
  {@render activeFilterSummary(regionStaleness.overview)}
{/snippet}
{#snippet sessions()}
  {#if sessionTableModule}
    {@const SessionTable = sessionTableModule.default}
    <SessionIdentityPublisher
      requestFingerprint={sessionQueryFingerprint(syntheticSessionQuery)}
      revision={syntheticSessionQuery.revision}
    />
    <SessionTable
      {columnVisibility}
      emptyState={reportEmptyState}
      initialWindowAnchor={sessionWindowAnchorOwner.available()}
      onClearFilters={navigation.clearAllFilters}
      onColumnVisibilityChange={(updater) => {
        const next = applyStateUpdate(updater, columnVisibility);
        navigate((current) => ({ ...current, ...columnVisibilitySearchForVisibility(next) }), { replace: true });
      }}
      onFieldFilter={navigation.setFieldFilter}
      onHarnessFilter={(value) =>
        navigation.setHarness(
          renderedSearch.harness.includes(value)
            ? renderedSearch.harness.filter((item) => item !== value)
            : [...renderedSearch.harness, value],
        )}
      onInitialWindowAnchor={sessionWindowAnchorOwner.consume}
      onSelect={selectSessionRow}
      onSortingChange={(updater) => {
        const next = applyStateUpdate(updater, sorting);
        navigate((current) => ({ ...current, sort: sortFromSortingState(next, current.sort) }));
      }}
      queryResetKey={sessionResetKey}
      rows={tableRows}
      searchQuery={renderedSearch.q}
      {selectedRowId}
      {sorting}
      totalRows={visibleRows.length}
    />
  {/if}
{/snippet}
{#snippet breakdownDestination()}
  {#if dashboardBreakdownModule}
    {@const DashboardBreakdown = dashboardBreakdownModule.default}
    <DashboardBreakdown
      data={{
        generatedAt: reportSupport.generatedAt,
        harnesses: breakdown.groups.harnesses,
        harnessProviders: breakdown.groups.harnessProviders,
        machineCount: machineOptions.length,
        models: breakdown.groups.models,
        projects: breakdown.groups.projects,
      }}
      emptyState={reportEmptyState}
      navigation={{
        onSortChange: navigation.setBreakdownSort,
        onTabChange: navigation.setBreakdownTab,
        sort: renderedSearch.breakdownSort,
        tab: renderedSearch.tab,
      }}
      onFieldFilter={navigation.setFieldFilter}
      onHarnessFilter={(value) =>
        navigation.setHarness(
          renderedSearch.harness.includes(value)
            ? renderedSearch.harness.filter((item) => item !== value)
            : [...renderedSearch.harness, value],
        )}
      projectEditor={{
        disabled: true,
        onSave: () => Promise.reject(new Error('Synthetic project groups are read-only.')),
        payload: reportSupport,
      }}
    />
  {/if}
{/snippet}
<ReportDestinationPresentation
  activeView={primary}
  breakdown={breakdownDestination}
  breakdownReady={dashboardBreakdownModule !== undefined}
  filters={{
    freshnessStatus: displayedFreshnessStatus,
    freshnessUnavailable: displayedFreshnessUnavailable,
    harnessOptions,
    isDemo: mode === 'demo',
    machineAttention:
      runtimeMode === 'e2e' &&
      machineOptions.some(({ value }) => machinePresentations.get(value)?.freshness !== 'fresh'),
    machineOptions: machineOptions.map(({ value }) => value),
    navigation,
    presentMachineLabel,
    search,
  }}
  hasOutput={true}
  loadFailed={activeDestinationLoadFailed}
  onRetry={retryReportDestination}
  overview={primary === 'overview'
    ? {
        activity: {
          activeSeriesKeys,
          dateDomain: overview.dateDomain,
          dimension,
          generatedAt: reportSupport.generatedAt,
          granularity,
          granularityPreference,
          machineFreshnessStatus,
          navigate,
          onDimensionFilter: navigation.setTimelineDimensionFilter,
          onOptionsChange: (options) => {
            dimension = options.dimension;
            granularityPreference = options.granularity;
            timelineValue = options.value;
          },
          onRangeChange: navigation.setDateRange,
          onWindowPreview: (preview) => (draggedWindowPreview = preview),
          presentCampaignSeries,
          presentMachineSeries,
          range: renderedSearch.range,
          revision: overview.revision,
          timeline: overview.timeline,
          value: timelineValue,
        },
        draggedWindowPreview,
        modelsHref,
        onClearFilters: navigation.clearAllFilters,
        onOpenModels: () => navigation.setBreakdownTab('models'),
        ...(quotaHistoryAvailable ? { onOpenQuotaHistory: () => (quotaHistoryOpen = true) } : {}),
        onSelectDay: (date) =>
          navigate((current) => ({
            ...current,
            range: { from: date, mode: 'custom', to: date },
            tab: 'sessions',
          })),
        onSelectSession: selectOverviewSession,
        onSelectTimeCell: (cell) => navigate((current) => ({ ...current, timeCell: serializeDashboardTimeCell(cell) })),
        presentSessionItem,
        providers: mode === 'e2e' ? providers : [],
        result: overview,
        // The rendered search is the one the in-memory projection answers, so both scopes agree.
        resultScope: overviewResultScope({
          answered: { filters: focusedQuery.filters, range: focusedQuery.range },
          queryGeneratedAt: reportSupport.generatedAt,
          requested: { range: focusedQuery.range, selection: renderedSearch.range },
          revisionDateDomain: syntheticDateDomain,
        }),
        totalSessionCount,
      }
    : null}
  {pending}
  range={{
    hidden: false,
    props: {
      dateDomain: overview.dateDomain,
      generatedAt: reportSupport.generatedAt,
      navigate,
      onRangeChange: navigation.setDateRange,
      range: renderedSearch.range,
    },
  }}
  {refreshError}
  {sessions}
  sessionsReady={sessionTableModule !== undefined}
  staleRegions={regionStaleness}
  {summary}
/>
<SessionDetailQuerySlot
  {campaignLabelSlot}
  {campaignSlot}
  client={syntheticClient}
  memberRows={selectedCampaignView?.allRows ?? []}
  onClosingChange={(closing) => (sessionDrawerClosing = closing)}
  onFieldFilter={navigation.setFieldFilter}
  onSelectionChange={(nextSelection) => {
    if (sessionDrawerClosing && nextSelection !== null) {
      return;
    }
    changeSelection(nextSelection);
  }}
  onSelectMember={selectSessionRow}
  {queryClient}
  rows={detailRows}
  {selection}
/>
{#if mode === 'e2e'}
  <QuotaHistoryOwner
    generation={revision}
    onClose={() => (quotaHistoryOpen = false)}
    open={quotaHistoryOpen}
    runtimeMode={mode}
  />
{/if}
