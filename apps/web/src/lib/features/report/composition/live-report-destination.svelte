<script lang="ts" module>
  import { css } from '@ai-usage/design-system/css';

  const detailRouteStatus = css({
    display: 'flex',
    flexWrap: 'wrap',
    gap: '10px',
    alignItems: 'center',
    m: '12px 0',
    p: '10px 12px',
    border: '1px solid token(colors.line)',
    borderRadius: 'sm',
    bg: 'surfaceMuted',
    color: 'ink',
    fontSize: '13px',
  });
  const visuallyHidden = css({ srOnly: true });
</script>

<script lang="ts">
  import { ghostButton } from '@ai-usage/design-system/report';
  import type {
    FocusedDateDomain,
    FocusedOverviewSessionItem,
    FocusedTimelineSeries,
  } from '@ai-usage/report-core/focused-report-query';
  import type { ProjectGroupConfig } from '@ai-usage/report-core/project-group';
  import type { UsageReportWarning } from '@ai-usage/report-core/report-data';
  import {
    type LocalTimeCell,
    parseSessionQueryRequest,
    type SessionPresentationRow,
    type SessionQueryRequest,
  } from '@ai-usage/report-core/session-query';
  import type { ReportRevisionBootstrapResult } from '@ai-usage/web-contract/report';
  import { createMutation, createQuery, type QueryClient } from '@tanstack/svelte-query';
  import { onMount, untrack } from 'svelte';
  import {
    campaignDisplayLabelFor,
    campaignLabelFor,
    indexCampaignLabelOverrides,
    presentCampaignTimelineSeries,
    presentFocusedOverviewSessionItem,
    presentServedCampaignDisplayRow,
  } from '../../../foundation/campaign-label-overrides';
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
  import type { TimelineDimension, TimelineValue } from '../../../foundation/overview-model';
  import type { RuntimeMode } from '../../../foundation/runtime-mode';
  import {
    sessionAnalysisTargetForOverviewRow,
    sessionAnalysisTargetForSession,
  } from '../../../foundation/session/session-analysis-target';
  import {
    campaignLabelOverridesQueryOptions,
    fetchReportBreakdown,
    saveProjectGroupsMutationOptions,
    setCampaignLabelOverrideMutationOptions,
  } from '../../../query/options/report';
  import {
    isReportBootstrapReadFailure,
    refreshReportDestination,
    reportDestinationQueryOptions,
  } from '../../../query/options/report-destination';
  import { optionalSessionLookupQueryOptions, optionalSessionPageQueryOptions } from '../../../query/options/session';
  import {
    increaseSessionWindowDepth,
    initialSessionWindowIntent,
    type SessionWindowIntent,
    sessionWindowIntentFingerprint,
    sessionWindowSatisfiesIntent,
    sessionWindowView,
  } from '../../../query/options/session-window';
  import { resetReportRegionQueries } from '../../../query/report-region-recovery';
  import { reportSurfaceRead, type SurfaceRead } from '../../../query/retained-failure.svelte';
  import type { ReportClient } from '../../../rpc/report-client';
  import type { SessionClientAdapter } from '../../../rpc/session-client';
  import { resolveDetailSelection, routeForSelection } from '../../sessions/detail/detail-selection';
  import SessionDetailQuerySlot from '../../sessions/detail/session-detail-query-slot.svelte';
  import type { SessionRoute } from '../../sessions/detail/session-route';
  import type { SessionSelectionInput } from '../../sessions/detail/types';
  import { useSessionWindowAnchorOwner } from '../../shell/session-window-anchor-context';
  import { useSourceControl } from '../../sources/context.svelte';
  import { campaignRenameMutation, campaignResetMutation } from '../actions/campaign';
  import CampaignLabelEditor from '../actions/campaign-label-editor.svelte';
  import type { CampaignLabelEditorState } from '../actions/campaign-label-editor-state';
  import {
    type CampaignSessionControlsBinding,
    campaignSessionSelectionQuery,
  } from '../actions/campaign-session-controls-binding';
  import { projectGroupsAfterWarningCleanup, saveProjectGroupsAtRevision } from '../actions/project';
  import QuotaHistoryOwner from '../actions/quota-history-owner.svelte';
  import { reportMutationsEnabled } from '../actions/report-mutation-availability';
  import ActiveFilters from '../breakdown/active-filters.svelte';
  import { createBreakdownNavigation } from '../breakdown/navigation';
  import ReportFreshness from '../core/report-freshness.svelte';
  import { installReportIntentResolver } from '../core/report-intent';
  import ReportWarnings from '../core/report-warnings.svelte';
  import { overviewResultScope } from '../overview/overview-result-scope';
  import { buildProjectGroupReferenceCommand } from '../project-group-control';
  import { buildProviderStatusViews, providerHistoryAvailable } from '../provider-status-model';
  import type { TimelineGranularityPreference } from '../range/report-range-model';
  import { reportEmptyStateFor } from '../report-empty-state';
  import type { WebReportPayloadWithoutRows } from '../web-report-payload';
  import { activeTimelineSeriesKeys } from './active-timeline-series';
  import { importReportLazyModule } from './lazy-module-e2e-fixture';
  import { createLazyModuleLoader } from './lazy-module-loader';
  import {
    destinationFingerprint,
    type FocusedReportDestination,
    INITIAL_REPORT_TIMELINE,
    initialFocusedReportDescriptor,
  } from './report-destination';
  import ReportDestinationPresentation from './report-destination-presentation.svelte';
  import { reportRegionStaleness, reportVisibleRequestPending } from './report-region-staleness';
  import { initialReportTimelineFor, queryForDescriptor, reportDestinationForSearch } from './report-search';
  import {
    reportPreservesSessionRevision,
    reportSessionIntentFor,
    reportTabTargetFor,
    reportTimelineForSearch,
  } from './report-tab-target';

  type DashboardBreakdownModule = typeof import('../breakdown/dashboard-breakdown.svelte');
  type SessionsDestinationModule = typeof import('./sessions-destination.svelte');

  let {
    bootstrapFailure = null,
    bootstrapResult,
    detailRoute,
    modelsHref,
    navigate,
    onDetailRouteChange,
    onOpenRowChange = () => undefined,
    onRefreshRead = () => undefined,
    queryClient,
    reportClient,
    runtimeMode,
    search,
    sessionClient,
    omittedSupportItemCount,
    warnings,
  }: {
    /** The bootstrap failure the owner shows with its Retry; `null` once the bootstrap answers. */
    bootstrapFailure?: Error | null;
    bootstrapResult: Extract<ReportRevisionBootstrapResult, { readonly ok: true }>;
    modelsHref: string;
    navigate: SearchNavigationIntent<DashboardSearch>;
    queryClient: QueryClient;
    reportClient: ReportClient;
    runtimeMode: RuntimeMode;
    search: DashboardSearch;
    sessionClient: SessionClientAdapter;
    omittedSupportItemCount: number;
    warnings: readonly UsageReportWarning[];
    detailRoute: SessionRoute | null;
    onDetailRouteChange: (route: SessionRoute | null, closingRowId: string | null) => void;
    onOpenRowChange?: (rowId: string | null) => void;
    /** Hands the owner this destination's refresh read, whose failure it shows in its one region. */
    onRefreshRead?: (read: SurfaceRead | null) => void;
  } = $props();

  const sessionWindowAnchorOwner = useSessionWindowAnchorOwner();
  let dimension = $state<TimelineDimension>(INITIAL_REPORT_TIMELINE.dimension);
  let granularityPreference = $state<TimelineGranularityPreference>('auto');
  let knownDateDomain = $state<FocusedDateDomain | null>(null);
  let timelineValue = $state<TimelineValue>('cost');
  // Headline value of the window currently under the pointer, so the hero tracks the brush instead
  // of waiting for the release-triggered round trip. Null whenever the brush is not being dragged.
  let draggedWindowPreview = $state<{ apiValue: number; lowerBound: boolean } | null>(null);
  const initialDescriptor = untrack(() => initialFocusedReportDescriptor(bootstrapResult));
  const initialDestination = untrack(() =>
    reportDestinationForSearch(
      search,
      bootstrapResult.bootstrap.support.generatedAt,
      initialReportTimelineFor(search.range, bootstrapResult.bootstrap.support.generatedAt),
    ),
  );
  let detailContext = $state.raw<{
    readonly revision: string | undefined;
    readonly rows: readonly SessionPresentationRow[];
  }>({ revision: undefined, rows: [] });
  let sessionDrawerClosing = false;
  let quotaHistoryOpen = $state(false);
  let servedSessionCount = $state<number>();
  let cleaningProjectWarningGroupId = $state<string>();
  let projectWarningCleanupError = $state<string>();
  let campaignSessionControls = $state<CampaignSessionControlsBinding | null>(null);
  let dashboardBreakdownModule = $state<DashboardBreakdownModule>();
  let dashboardBreakdownLoadFailed = $state(false);
  let sessionsDestinationModule = $state<SessionsDestinationModule>();
  let sessionsDestinationLoadFailed = $state(false);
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
  const sessionsDestinationLoader = createLazyModuleLoader({
    importModule: () =>
      importReportLazyModule({
        enabled: runtimeMode === 'e2e',
        importModule: () => import('./sessions-destination.svelte'),
        target: 'sessions',
      }),
    onFailureChange: (failed) => (sessionsDestinationLoadFailed = failed),
    onLoaded: (module) => (sessionsDestinationModule = module),
  });
  const sourceControl = useSourceControl();
  const defaultSessionWindowIntent = initialSessionWindowIntent();
  let sessionWindowState = $state.raw<{
    readonly destinationFingerprint: string;
    readonly intent: SessionWindowIntent;
  }>({
    destinationFingerprint:
      initialDestination.focused?.kind === 'sessions' ? destinationFingerprint(initialDestination.focused) : '',
    intent: defaultSessionWindowIntent,
  });
  const campaignLabelsQuery = createQuery(() =>
    campaignLabelOverridesQueryOptions(reportClient, { browser: typeof globalThis.location !== 'undefined' }),
  );
  const campaignLabelMutation = createMutation(() =>
    setCampaignLabelOverrideMutationOptions(reportClient, queryClient),
  );
  const projectGroupsMutation = createMutation(() => saveProjectGroupsMutationOptions(reportClient, queryClient));
  const navigation = createBreakdownNavigation((update, options) => navigate(update, options));
  const timeline = $derived(
    reportTimelineForSearch(search, bootstrapResult.bootstrap.support.generatedAt, {
      dimension,
      granularityPreference,
      knownDateDomain,
    }),
  );
  const granularity = $derived(timeline.granularity);
  const destination = $derived(
    reportDestinationForSearch(search, bootstrapResult.bootstrap.support.generatedAt, timeline),
  );
  const focusedDestination = $derived.by(() => {
    if (destination.focused === null) {
      throw new Error('The live report requires one focused destination.');
    }
    return destination.focused;
  });
  const activeSessionWindowIntent = $derived.by(() => reportSessionIntentFor(focusedDestination, sessionWindowState));
  const destinationDependencies = untrack(() => ({ queryClient, reportClient, sessionClient }));
  let pendingRevisionApply = $state(false);
  const preserveSessionRevision = $derived(
    reportPreservesSessionRevision(
      focusedDestination,
      activeSessionWindowIntent,
      detailRoute !== null,
      pendingRevisionApply,
    ),
  );
  onMount(() =>
    installReportIntentResolver((url) =>
      reportTabTargetFor(url, {
        generatedAt: bootstrapResult.bootstrap.support.generatedAt,
        dimension,
        granularityPreference,
        knownDateDomain,
        sessionWindowState,
        pendingRevisionApply,
      }),
    ),
  );
  const destinationQuery = createQuery(() =>
    reportDestinationQueryOptions(
      destinationDependencies,
      focusedDestination,
      { browser: typeof globalThis.location !== 'undefined', preserveSessionRevision },
      activeSessionWindowIntent,
    ),
  );
  const commit = $derived(destinationQuery.data);
  // The owner shows the refresh failure in its one region; a failed bootstrap read is its own failure.
  reportSurfaceRead({
    ownedByOwner: isReportBootstrapReadFailure,
    ownerFailure: () => bootstrapFailure,
    query: () => destinationQuery,
    report: (read) => onRefreshRead(read),
    retry: () => retryReportDestination(),
  });
  const sessionWindow = $derived(
    commit?.sessions === undefined ? undefined : sessionWindowView(commit.sessions, activeSessionWindowIntent, false),
  );
  const servedRevision = $derived(commit?.descriptor.revision);
  const detailRows = $derived.by(() => {
    if (detailContext.revision === servedRevision) {
      return detailContext.rows;
    }
    return commit?.overview.view.topSessions.map((item) => item.row) ?? [];
  });
  const acquiredDetailRows = $derived([
    ...detailRows,
    ...(commit?.overview.view.topSessions.map((item) => item.row) ?? []),
  ]);
  // Acquired rows answer the route first. Only unresolved identities need a bounded exact lookup.
  const acquiredDetailSelection = $derived(
    resolveDetailSelection({
      campaignLookup: undefined,
      contextRows: acquiredDetailRows,
      lookupRow: undefined,
      revision: servedRevision,
      route: detailRoute,
      window: sessionWindow,
    }),
  );
  const lookupRoute = $derived(
    detailRoute?.kind === 'session' && acquiredDetailSelection.kind === 'loading' ? detailRoute : null,
  );
  const lookupQuery = createQuery(() =>
    optionalSessionLookupQueryOptions(
      sessionClient,
      lookupRoute && servedRevision !== undefined ? { revision: servedRevision, rowId: lookupRoute.rowId } : undefined,
      { browser: typeof globalThis.location !== 'undefined' },
    ),
  );
  // A campaign route resolves from the served revision even when the Overview
  // is the background: the lookup uses the destination's session scope, not a
  // mounted Sessions window.
  const campaignLookupBase = $derived.by((): SessionQueryRequest | undefined => {
    if (sessionWindow) {
      return sessionWindow.query;
    }
    return servedRevision === undefined
      ? undefined
      : parseSessionQueryRequest({ ...destination.sessions, cursor: null, revision: servedRevision });
  });
  const campaignLookupRoute = $derived(
    detailRoute?.kind === 'campaign' && acquiredDetailSelection.kind === 'loading' ? detailRoute : null,
  );
  const campaignLookupQuery = createQuery(() =>
    optionalSessionPageQueryOptions(
      sessionClient,
      campaignLookupRoute && campaignLookupBase
        ? { ...campaignSessionSelectionQuery(campaignLookupBase, campaignLookupRoute.campaignKey), pageSize: 1 }
        : undefined,
      { browser: typeof globalThis.location !== 'undefined' },
    ),
  );
  const detailSelectionState = $derived(
    resolveDetailSelection({
      campaignLookup: campaignLookupQuery.data?.ok ? (campaignLookupQuery.data.data.items[0] ?? null) : undefined,
      ...(campaignLookupQuery.data?.ok ? { campaignLookupRevision: campaignLookupQuery.data.revision } : {}),
      contextRows: acquiredDetailRows,
      lookupRow: lookupQuery.data?.ok ? lookupQuery.data.data.row : undefined,
      ...(lookupQuery.data?.ok ? { lookupRevision: lookupQuery.data.revision } : {}),
      revision: servedRevision,
      route: detailRoute,
      window: sessionWindow,
    }),
  );
  // A lookup that failed or reported an expired revision must not read as loading forever.
  const detailLookupFailed = $derived(
    detailSelectionState.kind === 'loading' &&
      (detailSelectionState.lookup === 'session'
        ? lookupQuery.isError || lookupQuery.data?.ok === false
        : campaignLookupQuery.isError || campaignLookupQuery.data?.ok === false),
  );
  const detailLookupResult = $derived.by(() => {
    if (detailSelectionState.kind !== 'loading') {
      return;
    }
    return detailSelectionState.lookup === 'campaign' ? campaignLookupQuery.data : lookupQuery.data;
  });
  const detailLookupExpired = $derived(
    detailLookupResult?.ok === false && detailLookupResult.error.tag === 'RevisionExpired',
  );
  const retryDetailLookup = async (): Promise<void> => {
    await (detailSelectionState.kind === 'loading' && detailSelectionState.lookup === 'campaign'
      ? campaignLookupQuery.refetch()
      : lookupQuery.refetch());
  };
  const selection = $derived(detailSelectionState.kind === 'open' ? detailSelectionState.selection : null);
  const selectedRowId = $derived(selection?.row.rowId ?? null);
  $effect(() => {
    onOpenRowChange(selectedRowId);
  });
  const changeSelection = (next: SessionSelectionInput | null): void => {
    if (next === null) {
      onDetailRouteChange(null, selection?.row.rowId ?? null);
      return;
    }
    onDetailRouteChange(routeForSelection(next, sessionWindow), null);
  };
  const newerSessionRevision = $derived(
    preserveSessionRevision &&
      commit !== undefined &&
      sourceControl.state().publication?.revision !== undefined &&
      sourceControl.state().publication?.revision !== commit.descriptor.revision,
  );
  $effect(() => {
    if (newerSessionRevision && focusedDestination.kind === 'sessions') {
      // Preserve the Sessions exploration after closing its detail. Overview resumes live updates.
      pendingRevisionApply = true;
    } else if (focusedDestination.kind !== 'sessions') {
      pendingRevisionApply = false;
    }
  });
  const applyNewSessionRevision = async (): Promise<void> => {
    try {
      await refreshReportDestination(destinationDependencies, focusedDestination, activeSessionWindowIntent);
      pendingRevisionApply = false;
    } catch {
      // The destination Query exposes the failure and retains the inspected revision.
    }
  };
  $effect(() => {
    const domain = commit?.overview.dateDomain;
    if (domain) {
      knownDateDomain = domain;
    }
  });
  const increaseSessionDepth = (
    family: 'campaign-children' | 'campaign-sessions' | 'top-level',
    campaignKey?: string,
  ): void => {
    if (focusedDestination.kind !== 'sessions') {
      return;
    }
    sessionWindowState = {
      destinationFingerprint: destinationFingerprint(focusedDestination),
      intent: increaseSessionWindowDepth(activeSessionWindowIntent, family, campaignKey),
    };
  };
  const refreshIdentityFor = (
    focused: FocusedReportDestination,
    publicationRevision: string | undefined,
    sessionIntent: SessionWindowIntent,
    preserveRevision = false,
  ): string =>
    JSON.stringify({
      destination: destinationFingerprint(focused),
      publicationRevision,
      preserveRevision,
      sessionWindow: focused.kind === 'sessions' ? sessionWindowIntentFingerprint(sessionIntent) : undefined,
    });
  let requestedRefreshIdentity = untrack(() => {
    if (initialDestination.focused === null) {
      return '';
    }
    return refreshIdentityFor(
      initialDestination.focused,
      sourceControl.state().publication?.revision,
      activeSessionWindowIntent,
      preserveSessionRevision,
    );
  });
  let visibleCommitIdentity = '';
  $effect(() => {
    const publicationRevision = sourceControl.state().publication?.revision;
    const refreshIdentity = refreshIdentityFor(
      focusedDestination,
      publicationRevision,
      activeSessionWindowIntent,
      preserveSessionRevision,
    );
    if (refreshIdentity === requestedRefreshIdentity) {
      return;
    }
    requestedRefreshIdentity = refreshIdentity;
    const visible = destinationQuery.data;
    const sessionWindowIsCurrent =
      focusedDestination.kind !== 'sessions' ||
      (visible?.sessions !== undefined && sessionWindowSatisfiesIntent(visible.sessions, activeSessionWindowIntent));
    if (
      preserveSessionRevision &&
      visible !== undefined &&
      destinationFingerprint(focusedDestination) === destinationFingerprint(visible.destination) &&
      sessionWindowIsCurrent
    ) {
      return;
    }
    if (
      visible !== undefined &&
      publicationRevision === visible.descriptor.revision &&
      destinationFingerprint(focusedDestination) === destinationFingerprint(visible.destination) &&
      sessionWindowIsCurrent
    ) {
      return;
    }
    refreshReportDestination(
      destinationDependencies,
      focusedDestination,
      activeSessionWindowIntent,
      preserveSessionRevision,
    ).catch(() => undefined);
  });
  $effect(() => {
    const nextCommit = commit;
    if (nextCommit === undefined) {
      return;
    }
    const identity = `${nextCommit.descriptor.revision}:${destinationFingerprint(nextCommit.destination)}`;
    if (identity === visibleCommitIdentity) {
      return;
    }
    visibleCommitIdentity = identity;
    draggedWindowPreview = null;
  });
  const primary = $derived(primaryDashboardTabFor(search.tab));
  // The URL changes immediately, while the newly requested exact-revision data commits atomically.
  // Keep rendering the last complete destination during that gap instead of replacing it with a
  // page-sized loading message. The navigation still reflects the user's requested destination.
  const visiblePrimary = $derived(commit?.destination.kind ?? primary);
  // A refetch of the destination the reader is already looking at — a newer engine revision
  // published while the range and filters are unchanged — revalidates in place: the visible
  // figures still answer the request, so they keep full strength until the fresh commit lands.
  // Only a request the visible commit does not answer (range or filter change) marks it stale.
  const regionStaleness = $derived(reportRegionStaleness(commit?.destination, focusedDestination));
  const retryReportRegion = async (region: 'overview' | 'panel'): Promise<void> => {
    if (commit) {
      await resetReportRegionQueries(destinationDependencies, commit, activeSessionWindowIntent, region);
    }
    await retryReportDestination(true);
  };
  $effect(() => {
    if (primary === 'breakdown' && !dashboardBreakdownModule) {
      dashboardBreakdownLoader.start();
    } else if (primary === 'sessions' && !sessionsDestinationModule) {
      sessionsDestinationLoader.start();
    }
  });
  const retryReportDestination = async (throwOnError = false): Promise<void> => {
    if (primary === 'breakdown' && dashboardBreakdownLoadFailed) {
      await dashboardBreakdownLoader.retry();
      return;
    }
    if (primary === 'sessions' && sessionsDestinationLoadFailed) {
      await sessionsDestinationLoader.retry();
      return;
    }
    await destinationQuery.refetch({ throwOnError });
  };
  const activeDestinationLoadFailed = $derived(
    (visiblePrimary === 'breakdown' && dashboardBreakdownLoadFailed) ||
      (visiblePrimary === 'sessions' && sessionsDestinationLoadFailed),
  );
  const bootstrap = $derived(commit?.descriptor.bootstrap ?? initialDescriptor.bootstrap);
  const machineSnapshot = $derived(machineFreshnessSnapshotFromFocused(bootstrap.machineFreshness));
  const machinePresentations = $derived(
    new Map(
      bootstrap.filterOptions.machine.map(({ label, value }) => [
        value,
        machineLabelPresentationForSnapshot({ id: value, label }, machineSnapshot),
      ]),
    ),
  );
  const campaignIndex = $derived(indexCampaignLabelOverrides(campaignLabelsQuery.data ?? []));
  const providers = $derived(
    buildProviderStatusViews(bootstrap.support, bootstrap.providerRows, bootstrap.support.generatedAt),
  );
  // Only offer the history drawer when a provider can plausibly have stored observations behind it;
  // a live or local-history source is what the quota store writes from.
  const quotaHistoryAvailable = $derived(
    providerHistoryAvailable(
      undefined,
      providers.some(({ provider }) => provider.source === 'live-api' || provider.source === 'local-history'),
    ),
  );
  const totalSessions = $derived(bootstrap.support.analytics.sessionCount);
  const reportEmptyState = $derived(
    commit
      ? reportEmptyStateFor({
          matchingSessionCount: commit.overview.summary.sessionCount,
          totalSessionCount: totalSessions,
        })
      : null,
  );
  const visibleSessions = $derived(
    visiblePrimary === 'sessions'
      ? (servedSessionCount ?? totalSessions)
      : (commit?.overview.summary.sessionCount ?? totalSessions),
  );
  const activeSeriesKeys = $derived(activeTimelineSeriesKeys(search, dimension));
  const mutationsEnabled = $derived(reportMutationsEnabled(runtimeMode, sourceControl.state().connection));
  const mutateCampaignLabel = async (
    campaignKey: string,
    derivedLabel: string,
    label: string | null,
  ): Promise<string | null> => {
    if (campaignLabelMutation.isPending) {
      return null;
    }
    try {
      const overrides = await campaignLabelMutation.mutateAsync(
        label === null ? campaignResetMutation(campaignKey) : campaignRenameMutation(campaignKey, label),
      );
      return campaignLabelFor(indexCampaignLabelOverrides(overrides), campaignKey, label ?? derivedLabel);
    } catch {
      return null;
    }
  };
  const campaignLabelLoadStatus = (): CampaignLabelEditorState['loadStatus'] => {
    if (campaignLabelsQuery.data) {
      return 'ready';
    }
    return campaignLabelsQuery.isError ? 'error' : 'loading';
  };
  const campaignLabelMutationStatus = (): CampaignLabelEditorState['mutationStatus'] => {
    if (campaignLabelMutation.isPending) {
      return 'saving';
    }
    return campaignLabelMutation.isError ? 'error' : 'idle';
  };
  const selectedCampaignEditor = $derived.by(() => {
    const row = selection?.row;
    if (!row?.campaignKey) {
      return;
    }
    const index = campaignIndex;
    const campaignKey = row.campaignKey;
    return {
      campaignKey,
      effectiveLabel: campaignLabelFor(index, campaignKey, row.sessionLabel),
      hasOverride: index.has(campaignKey),
      loadError: campaignLabelsQuery.error?.message ?? null,
      loadStatus: campaignLabelLoadStatus(),
      mutationError: campaignLabelMutation.error?.message ?? null,
      mutationStatus: campaignLabelMutationStatus(),
      onRename: async (label: string) => await mutateCampaignLabel(campaignKey, row.sessionLabel, label),
      onReset: async () => await mutateCampaignLabel(campaignKey, row.sessionLabel, null),
      onRetry: async () => (await campaignLabelsQuery.refetch()).isSuccess,
    } satisfies CampaignLabelEditorState;
  });
  const projectPayload = $derived<Pick<WebReportPayloadWithoutRows, 'projectGroupConfigs' | 'projectGroups'>>({
    ...(commit?.breakdown?.context.projectGroupConfigs
      ? { projectGroupConfigs: commit.breakdown.context.projectGroupConfigs }
      : {}),
    ...(commit?.breakdown?.context.projectGroups ? { projectGroups: commit.breakdown.context.projectGroups } : {}),
  });

  const presentMachineLabel = (value: string): string =>
    machinePresentations.get(value)?.label ??
    bootstrap.filterOptions.machine.find((option) => option.value === value)?.label ??
    value;
  const presentMachineSeries = (key: string, label: string) =>
    machineLabelPresentationForSnapshot({ id: key, label }, machineSnapshot);
  const presentCampaignSeries = (series: FocusedTimelineSeries): FocusedTimelineSeries =>
    presentCampaignTimelineSeries(series, campaignIndex);
  const presentSessionItem = (item: FocusedOverviewSessionItem): FocusedOverviewSessionItem =>
    presentFocusedOverviewSessionItem(item, (campaignKey, derivedLabel) =>
      campaignDisplayLabelFor(campaignIndex, campaignKey, derivedLabel),
    );
  const presentSessionRow = (row: SessionPresentationRow): SessionPresentationRow =>
    presentServedCampaignDisplayRow(row, campaignIndex);
  const selectOverviewSession = (item: FocusedOverviewSessionItem): void => {
    if (sessionDrawerClosing) {
      return;
    }
    const presented = presentSessionItem(item);
    detailContext = {
      revision: servedRevision,
      rows: commit?.overview.view.topSessions.map((candidate) => presentSessionItem(candidate).row) ?? [presented.row],
    };
    changeSelection({
      ...(commit?.overview.revision === undefined ? {} : { revision: commit.overview.revision }),
      row: presented.row,
      target: sessionAnalysisTargetForOverviewRow(presented.row),
    });
  };
  const selectCampaignSession = (row: SessionPresentationRow): void => {
    if (sessionDrawerClosing) {
      return;
    }
    const revision = selection?.query?.revision ?? selection?.revision;
    if (revision === undefined) {
      return;
    }
    detailContext = { revision, rows: [row] };
    changeSelection({ revision, row, target: sessionAnalysisTargetForSession(row) });
  };
  const selectDay = (date: string): void =>
    navigate((current) => ({ ...current, range: { from: date, mode: 'custom', to: date }, tab: 'sessions' }));
  const selectTimeCell = (cell: LocalTimeCell): void =>
    navigate((current) => ({ ...current, timeCell: serializeDashboardTimeCell(cell) }));
  const updateOverviewOptions = (options: {
    dimension: TimelineDimension;
    granularity: TimelineGranularityPreference;
    value: TimelineValue;
  }): void => {
    dimension = options.dimension;
    granularityPreference = options.granularity;
    timelineValue = options.value;
  };
  const currentRevision = (): string => commit?.descriptor.revision ?? initialDescriptor.revision;
  const persistProjectGroups = async (
    groups: readonly ProjectGroupConfig[],
    revision = currentRevision(),
  ): Promise<void> => {
    if (!mutationsEnabled) {
      throw new Error('Project groups can only be saved while source control is live.');
    }
    await saveProjectGroupsAtRevision(
      groups,
      revision,
      () => currentRevision(),
      async (next, current) => {
        const command = await buildProjectGroupReferenceCommand(next, current);
        await projectGroupsMutation.mutateAsync(command);
      },
    );
  };
  const loadProjectGroupConfigs = async (): Promise<{
    readonly groups: readonly ProjectGroupConfig[];
    readonly revision: string;
  }> => {
    const committed = commit?.breakdown?.context.projectGroupConfigs;
    if (committed !== undefined && commit?.breakdown !== undefined) {
      return { groups: committed, revision: commit.breakdown.revision };
    }
    const revision = currentRevision();
    const request = {
      query: queryForDescriptor({ filters: destination.sessions.filters, range: destination.sessions.range }, revision),
    };
    const result = await fetchReportBreakdown(queryClient, reportClient, request);
    return {
      groups: result.context.projectGroupConfigs ?? [],
      revision,
    };
  };
  const cleanupProjectWarning = (warning: UsageReportWarning, refresh: () => Promise<void>): void => {
    const groupId = warning.groupId;
    if (!groupId || cleaningProjectWarningGroupId !== undefined) {
      return;
    }
    cleaningProjectWarningGroupId = groupId;
    projectWarningCleanupError = undefined;
    const run = async (): Promise<void> => {
      const loaded = await loadProjectGroupConfigs();
      await persistProjectGroups(projectGroupsAfterWarningCleanup(loaded.groups, warning), loaded.revision);
      await refresh();
    };
    run()
      .catch((error: unknown) => {
        projectWarningCleanupError = error instanceof Error ? error.message : 'Failed to clean up the project group.';
      })
      .finally(() => {
        cleaningProjectWarningGroupId = undefined;
      });
  };
</script>

{#snippet campaignLabelSlot()}
  {#if selectedCampaignEditor}
    <CampaignLabelEditor editor={selectedCampaignEditor} />
  {/if}
{/snippet}
{#snippet activeFilterSummary(
  _filterPending: boolean,
)}
  <ActiveFilters
    hidden={Math.max(0, totalSessions - visibleSessions)}
    {navigation}
    pending={_filterPending && destinationQuery.isFetching}
    {presentMachineLabel}
    {search}
    stale={_filterPending}
    total={totalSessions}
    visible={visibleSessions}
  />
{/snippet}

<ReportWarnings
  cleanupDisabled={!mutationsEnabled}
  {omittedSupportItemCount}
  {presentMachineLabel}
  {...cleaningProjectWarningGroupId === undefined ? {} : { cleaningProjectWarningGroupId }}
  onCleanupProjectWarning={(warning) =>
    cleanupProjectWarning(warning, async () => {
      await destinationQuery.refetch();
    })}
  {warnings}
/>
{#if projectWarningCleanupError}
  <p aria-live="polite" role="status">{projectWarningCleanupError}</p>
{/if}
{#snippet summary()}
  {@render activeFilterSummary(regionStaleness.overview)}
{/snippet}
{#snippet sessions()}
  {#if sessionsDestinationModule}
    {@const SessionsDestination = sessionsDestinationModule.default}
    <SessionsDestination
      destinationScope={commit?.destination.kind === 'sessions' ? commit.destination.sessions : destination.sessions}
      emptyState={reportEmptyState}
      initialSessionWindowAnchor={sessionWindowAnchorOwner.available()}
      {navigate}
      onCampaignControlsChange={(binding) => (campaignSessionControls = binding)}
      onIncreaseQueryDepth={increaseSessionDepth}
      onInitialSessionWindowAnchor={sessionWindowAnchorOwner.consume}
      onRowsChange={(rows) => (detailContext = { revision: servedRevision, rows })}
      onSelectionChange={(nextSelection) => {
        if (sessionDrawerClosing) {
          return;
        }
        changeSelection(nextSelection);
      }}
      onSessionCountChange={(sessionCount) => (servedSessionCount = sessionCount)}
      pending={destinationQuery.isFetching}
      presentRow={presentSessionRow}
      queryData={commit?.sessions}
      queryIntent={activeSessionWindowIntent}
      {search}
      selectedCampaignKey={selection?.row.campaignKey}
      {selectedRowId}
    />
  {/if}
{/snippet}
{#snippet breakdownDestination()}
  {#if commit?.breakdown && dashboardBreakdownModule}
    {@const DashboardBreakdown = dashboardBreakdownModule.default}
    <DashboardBreakdown
      data={{
        generatedAt: bootstrap.support.generatedAt,
        harnesses: commit.breakdown.groups.harnesses,
        harnessProviders: commit.breakdown.groups.harnessProviders,
        machineCount: bootstrap.filterOptions.truncated ? null : bootstrap.filterOptions.machine.length,
        models: commit.breakdown.groups.models,
        projects: commit.breakdown.groups.projects,
      }}
      emptyState={reportEmptyState}
      navigation={{
        onSortChange: navigation.setBreakdownSort,
        onTabChange: navigation.setBreakdownTab,
        sort: search.breakdownSort,
        tab: search.tab,
      }}
      onFieldFilter={navigation.setFieldFilter}
      onHarnessFilter={(value) =>
        navigation.setHarness(
          search.harness.includes(value) ? search.harness.filter((item) => item !== value) : [...search.harness, value],
        )}
      projectEditor={{
        disabled: !mutationsEnabled,
        onSave: async (groups) => {
          await persistProjectGroups(groups);
          await destinationQuery.refetch();
        },
        payload: projectPayload,
      }}
    />
  {/if}
{/snippet}
<ReportFreshness
  detailOpen={detailRoute !== null}
  displayedRevision={commit?.descriptor.revision ?? initialDescriptor.revision}
  fetching={destinationQuery.isFetching}
  generatedAt={bootstrap.support.generatedAt}
  onApply={applyNewSessionRevision}
  updateAvailable={newerSessionRevision}
/>
<ReportDestinationPresentation
  activeView={visiblePrimary}
  breakdown={breakdownDestination}
  breakdownReady={commit?.breakdown !== undefined && dashboardBreakdownModule !== undefined}
  fetching={destinationQuery.isFetching}
  filters={{
    freshnessStatus: machineFreshnessStatusLabel(machineSnapshot),
    freshnessUnavailable: machineSnapshot.kind === 'unavailable',
    harnessOptions: bootstrap.filterOptions.harness,
    isDemo: false,
    machineAttention: machineSnapshot.kind === 'unavailable',
    machineOptions: bootstrap.filterOptions.machine.map(({ value }) => value),
    navigation,
    presentMachineLabel,
    search,
  }}
  hasOutput={visiblePrimary === 'sessions' || commit !== undefined}
  loadFailed={activeDestinationLoadFailed}
  onRetry={retryReportDestination}
  onRetryRegion={retryReportRegion}
  overview={visiblePrimary === 'overview' && commit?.destination.kind === 'overview'
    ? {
        activity: {
          activeSeriesKeys,
          dateDomain: commit.overview.dateDomain,
          dimension,
          generatedAt: bootstrap.support.generatedAt,
          granularity,
          granularityPreference,
          machineFreshnessStatus: machineFreshnessStatusLabel(machineSnapshot),
          navigate,
          onDimensionFilter: navigation.setTimelineDimensionFilter,
          onOptionsChange: updateOverviewOptions,
          onRangeChange: navigation.setDateRange,
          onWindowPreview: (preview) => (draggedWindowPreview = preview),
          presentCampaignSeries,
          presentMachineSeries,
          range: search.range,
          revision: commit.overview.revision,
          timeline: commit.overview.timeline,
          value: timelineValue,
        },
        draggedWindowPreview,
        modelsHref,
        onClearFilters: navigation.clearAllFilters,
        onOpenModels: () => navigation.setBreakdownTab('models'),
        ...(quotaHistoryAvailable ? { onOpenQuotaHistory: () => (quotaHistoryOpen = true) } : {}),
        onSelectDay: selectDay,
        onSelectSession: selectOverviewSession,
        onSelectTimeCell: selectTimeCell,
        presentSessionItem,
        providers,
        result: commit.overview,
        // The destination Query keeps the last committed result while another one loads or after
        // its refresh failed: the result is described by the query it answers, not by the URL.
        resultScope: overviewResultScope({
          answered: commit.destination.query,
          queryGeneratedAt: bootstrapResult.bootstrap.support.generatedAt,
          requested: { range: focusedDestination.query.range, selection: search.range },
          revisionDateDomain: commit.descriptor.bootstrap.dateDomain,
        }),
        totalSessionCount: totalSessions,
      }
    : null}
  pending={reportVisibleRequestPending(
    commit !== undefined,
    destinationQuery.isFetching,
    destinationQuery.error !== null,
    regionStaleness,
  )}
  range={commit?.overview
    ? {
        hidden: false,
        props: {
          dateDomain: commit.overview.dateDomain,
          generatedAt: bootstrap.support.generatedAt,
          navigate,
          onRangeChange: navigation.setDateRange,
          range: search.range,
        },
      }
    : null}
  {sessions}
  sessionsReady={sessionsDestinationModule !== undefined}
  staleRegions={regionStaleness}
  {summary}
/>
{#if detailSelectionState.kind === 'missing'}
  <p class={detailRouteStatus} data-session-route-status="missing" role="status">
    {detailSelectionState.route.kind === 'campaign'
      ? 'This campaign is not part of the current report revision.'
      : 'This session is not part of the current report revision.'}
    <button class={ghostButton} onclick={() => changeSelection(null)} type="button">Close</button>
  </p>
{:else if detailSelectionState.kind === 'loading' && detailLookupExpired}
  <p class={detailRouteStatus} data-session-route-status="expired" role="status">
    This report revision has expired. Close this detail and refresh the report to read the current revision.
    <button class={ghostButton} onclick={() => changeSelection(null)} type="button">Close</button>
  </p>
{:else if detailSelectionState.kind === 'loading' && detailLookupFailed}
  <p class={detailRouteStatus} data-session-route-status="failed" role="status">
    The selected row could not be looked up in the current report revision.
    <button class={ghostButton} onclick={() => retryDetailLookup()} type="button">Retry</button>
    <button class={ghostButton} onclick={() => changeSelection(null)} type="button">Close</button>
  </p>
{:else if detailSelectionState.kind === 'loading'}
  <p class={visuallyHidden} data-session-route-status="loading" role="status">Loading session details</p>
{/if}
<SessionDetailQuerySlot
  {campaignLabelSlot}
  client={sessionClient}
  memberRows={campaignSessionControls?.query.revision === (selection?.query?.revision ?? selection?.revision)
    ? (campaignSessionControls?.collection.items ?? [])
    : []}
  onClosingChange={(closing) => (sessionDrawerClosing = closing)}
  onFieldFilter={(key, value) => navigation.setFieldFilter(key, value)}
  onSelectionChange={(nextSelection) => {
    if (sessionDrawerClosing && nextSelection !== null) {
      return;
    }
    changeSelection(nextSelection);
  }}
  onSelectMember={selectCampaignSession}
  {queryClient}
  rows={detailRows}
  {selection}
/>
<QuotaHistoryOwner
  client={reportClient}
  generation={commit?.descriptor.revision ?? initialDescriptor.revision}
  onClose={() => (quotaHistoryOpen = false)}
  open={quotaHistoryOpen}
  {runtimeMode}
/>
