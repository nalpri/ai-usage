<script lang="ts">
  import { useQueryClient } from '@tanstack/svelte-query';
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import { dev } from '$app/env';
  import { afterNavigate } from '$app/navigation';
  import { navigating, page } from '$app/state';
  import type { DashboardSearch } from '../../../foundation/dashboard/dashboard-search';
  import type { SearchNavigationIntent } from '../../../foundation/navigation/search-intent';
  import {
    createDashboardSearchNavigation,
    dashboardUrlFor,
    parseDashboardSearchUrl,
  } from '../../../foundation/navigation/svelte/dashboard-url';
  import {
    createNavigationHeading,
    createSvelteNavigationPort,
  } from '../../../foundation/navigation/svelte/navigation';
  import type { RuntimeMode } from '../../../foundation/runtime-mode';
  import type { AvailableReportBootstrap } from '../../../query/options/report';
  import { createSurfaceRefusal, type SurfaceRead } from '../../../query/retained-failure.svelte';
  import { useOptionalWebQueryRpcContext } from '../../../query/rpc-context.svelte';
  import { createReportClient } from '../../../rpc/report-client';
  import { createSessionClientAdapter } from '../../../rpc/session-client';
  import { ssrUnavailableClient } from '../../../rpc/ssr-placeholder';
  import {
    isReportPathname,
    panelOpenedFromReport,
    type SessionRoute,
    sessionListUrl,
    sessionPanelHistoryState,
    sessionRouteFor,
    sessionRouteUrl,
  } from '../../sessions/detail/session-route';
  import { dashboardSearchCodec } from '../../shell/navigation';
  import { useShellNavigationOwner } from '../../shell/navigation-owner-context';
  import ReportBootstrapOverview from '../core/report-bootstrap-overview.svelte';
  import ReportStatus, { provideSurfaceRefusal } from '../core/report-status.svelte';
  import type { ReportShellModel } from '../core/report-view-model';
  import ReportWarnings from '../core/report-warnings.svelte';
  import ReportWorkspace from '../core/report-workspace.svelte';
  import LiveReportDestination from './live-report-destination.svelte';
  import { createReportNavigation } from './report-navigation';
  import SyntheticReportDestination from './synthetic-report-destination.svelte';

  let {
    liveError = null,
    liveResult,
    mode,
    model,
    onRetryBootstrap = () => Promise.resolve(),
  }: {
    /** The last bootstrap refresh failure. A report already shown stays mounted beside it. */
    liveError?: Error | null;
    liveResult: AvailableReportBootstrap | undefined;
    mode: RuntimeMode;
    model: ReportShellModel;
    onRetryBootstrap?: () => Promise<void>;
  } = $props();

  // A kept report has one refusal region. It names the failure of the first failing read, the bootstrap
  // and then the destination's own, and its Retry asks that read again. It stays the same element while
  // the failure it names changes, so focus, the busy Retry and what is announced follow it. Both reads are
  // read while the region renders: the destination hands over its read once, when it is created, and
  // that object reads its query on every render.
  let destinationRead = $state.raw<SurfaceRead | null>(null);
  const refusal = createSurfaceRefusal(() => [
    ['bootstrap', { failure: liveError, retry: onRetryBootstrap }],
    ['destination', destinationRead],
  ]);
  // The pending text of the destination's workspace would contradict the failure this region names.
  provideSurfaceRefusal(() => refusal.shown !== null);
  // A recovered report takes back the focus its Retry held, as a recovered region does.
  const reportResults = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-dashboard-panel]');

  const queryClient = useQueryClient();
  const shellNavigation = useShellNavigationOwner();
  // SvelteKit 3 types `page.url` as read-only; the shared URL helpers take a URL.
  const pageUrl = $derived(new URL(page.url.href));
  // Every request the report sends, and every address it renders, is built on where the page is
  // heading: a request made while another is on its way keeps that one's change.
  let headingGeneration = $state(0);
  const navigationHeading = createNavigationHeading({
    currentUrl: () => pageUrl,
    navigatingUrl: () => navigating.to?.url ?? null,
    onChange: () => {
      headingGeneration += 1;
    },
    staysOnPage: (url) => isReportPathname(url.pathname),
  });
  // The generation is what this derivation follows of the remembered target; the router target and
  // the current address are followed through the reads themselves. Server rendering and hydration
  // have nothing on its way: both name the current address.
  const headingAt = (_generation: number): URL | null => navigationHeading.headingUrl();
  const headingUrl = $derived(headingAt(headingGeneration));
  // The address the report's links and requests are built on: the current one while the page leaves.
  const baseUrl = $derived(headingUrl ?? pageUrl);
  const gotoReport = navigationHeading.track(
    createReportNavigation({
      currentState: () => page.state,
      currentUrl: () => pageUrl,
      goto: shellNavigation.goto,
    }),
  );
  let navigationFailure = $state<string | null>(null);
  let browserNavigate: SearchNavigationIntent<DashboardSearch> = () => false;
  const navigate: SearchNavigationIntent<DashboardSearch> = (update, options) => browserNavigate(update, options);
  const search = $derived(parseDashboardSearchUrl(pageUrl, dashboardSearchCodec));
  // The detail panel's identity is the pathname: `/sessions/<rowId>` or `/campaigns/<key>` over the
  // same mounted report. Opening pushes one entry marked as opened from the report; browsing with
  // j/k replaces it; closing travels back to the list entry when it exists, or navigates to the list
  // URL after a direct load. History carries identity only, never row data.
  const detailRoute = $derived(sessionRouteFor(page.url.pathname));
  // Closing is a navigation, and SvelteKit resets focus after one. The reader
  // must land back where they opened the panel: the control that had focus
  // when it opened, or the row the panel was showing.
  let panelTrigger: Element | null = null;
  let pendingFocusRestore: { readonly rowId: string | null } | null = null;
  // The row the open panel shows, reported by the destination, so browser Back
  // restores focus the same way an explicit close does.
  let openRowId: string | null = null;
  let previousRoute: SessionRoute | null = null;
  let focusRestoreGeneration = 0;
  onDestroy(() => {
    focusRestoreGeneration += 1;
  });
  const rowTrigger = (rowId: string | null): HTMLElement | null => {
    if (rowId === null) {
      return null;
    }
    for (const candidate of document.querySelectorAll<HTMLElement>('[data-session-row-id]')) {
      if (candidate.dataset.sessionRowId !== rowId || candidate.getClientRects().length === 0) {
        continue;
      }
      if (candidate.matches('[data-session-index]')) {
        return candidate;
      }
      const inner = candidate.querySelector<HTMLElement>('[data-session-index]');
      if (inner && inner.getClientRects().length > 0) {
        return inner;
      }
    }
    return null;
  };
  afterNavigate(() => {
    // A completed navigation ends the failure it may have followed.
    navigationFailure = null;
    const generation = ++focusRestoreGeneration;
    const currentRoute = sessionRouteFor(page.url.pathname);
    const closed = previousRoute !== null && currentRoute === null;
    previousRoute = currentRoute;
    const restore = pendingFocusRestore;
    pendingFocusRestore = null;
    if (currentRoute !== null || page.url.pathname !== '/' || !(restore || closed)) {
      return;
    }
    const openingTrigger = panelTrigger;
    const rowId = restore?.rowId ?? openRowId;
    panelTrigger = null;
    tick()
      .then(() => {
        if (generation !== focusRestoreGeneration || sessionRouteFor(page.url.pathname) !== null) {
          return;
        }
        // The virtual window may have replaced its rows while the detail was
        // open. Resolve the target after rendering; the stable viewport is the
        // fallback and focusing it must not move the reader's current anchor.
        const trigger =
          openingTrigger instanceof HTMLElement &&
          openingTrigger.isConnected &&
          openingTrigger.getClientRects().length > 0
            ? openingTrigger
            : (rowTrigger(rowId) ??
              document.querySelector<HTMLElement>('[data-session-surface]') ??
              document.querySelector<HTMLElement>('main h1'));
        if (trigger) {
          if (!trigger.hasAttribute('tabindex')) {
            trigger.setAttribute('tabindex', '-1');
          }
          trigger.focus({ preventScroll: true });
        }
      })
      .catch(reportNavigationFailure);
  });
  const reportNavigationFailure = (cause: unknown): void => {
    navigationFailure = cause instanceof Error ? cause.message : 'Report navigation failed.';
  };
  const changeDetailRoute = (route: SessionRoute | null, rowId: string | null = null): void => {
    if (route === null) {
      if (detailRoute === null) {
        return;
      }
      pendingFocusRestore = { rowId };
      if (panelOpenedFromReport(page.state)) {
        window.history.back();
        return;
      }
      const heading = navigationHeading.headingUrl();
      const listUrl = heading === null ? null : sessionListUrl(heading);
      if (heading !== null && listUrl !== null && listUrl.href !== heading.href) {
        gotoReport(listUrl, { reset: false }).catch(reportNavigationFailure);
      }
      return;
    }
    if (detailRoute === null) {
      const active = document.activeElement;
      panelTrigger = active === document.body ? null : active;
    }
    const heading = navigationHeading.headingUrl();
    const routeUrl = heading === null ? null : sessionRouteUrl(heading, route);
    if (routeUrl === null || routeUrl.href === heading?.href) {
      return;
    }
    const replacing = detailRoute !== null;
    gotoReport(routeUrl, {
      replace: replacing,
      reset: false,
      state: replacing && !panelOpenedFromReport(page.state) ? page.state : sessionPanelHistoryState(page.state),
    }).catch(reportNavigationFailure);
  };
  const modelsHref = $derived.by((): string => {
    const modelsSearch: DashboardSearch = { ...parseDashboardSearchUrl(baseUrl, dashboardSearchCodec), tab: 'models' };
    const url = dashboardUrlFor(baseUrl, modelsSearch, dashboardSearchCodec);
    return `${url.pathname}${url.search}${url.hash}`;
  });
  const browserRpc = useOptionalWebQueryRpcContext()?.rpc;
  // Built eagerly rather than in onMount so the report renders during SSR too. Report owners only
  // store these clients at construction; every call site sits behind an effect or an event handler,
  // and neither runs on the server — hence the placeholder that rejects loudly if that ever changes.
  const runtime = untrack(() => {
    if (mode !== 'live') {
      return;
    }
    if (typeof globalThis.location === 'undefined') {
      return {
        reportClient: ssrUnavailableClient<ReturnType<typeof createReportClient>>('report'),
        sessionClient: ssrUnavailableClient<ReturnType<typeof createSessionClientAdapter>>('session'),
      };
    }
    if (!browserRpc) {
      throw new Error('The shared browser RPC context is unavailable.');
    }
    return {
      reportClient: createReportClient(browserRpc),
      sessionClient: createSessionClientAdapter(browserRpc.session),
    };
  });

  onMount(() => {
    const port = createSvelteNavigationPort({
      getCurrentUrl: () => pageUrl,
      goto: gotoReport,
      headingUrl: navigationHeading.headingUrl,
      history: window.history,
      onFailure: ({ cause }) => {
        navigationFailure = cause instanceof Error ? cause.message : 'Report navigation failed.';
      },
    });
    browserNavigate = createDashboardSearchNavigation(port, dashboardSearchCodec, ({ cause }) => {
      navigationFailure = cause instanceof Error ? cause.message : 'Report navigation failed.';
    });
  });
</script>

{#if navigationFailure}
  <p aria-live="polite" role="status">{navigationFailure}</p>
{/if}

{#if mode === 'live' && liveResult && runtime}
  <ReportStatus
    onRetry={refusal.retry}
    pending={false}
    recoveredFocus={reportResults}
    refreshError={refusal.shown?.failure.message ?? null}
  />
  <LiveReportDestination
    bootstrapFailure={liveError}
    bootstrapResult={liveResult}
    {detailRoute}
    {modelsHref}
    {navigate}
    omittedSupportItemCount={model.omittedSupportItemCount}
    onDetailRouteChange={changeDetailRoute}
    onOpenRowChange={(rowId) => (openRowId = rowId)}
    onRefreshRead={(read) => (destinationRead = read)}
    {queryClient}
    reportClient={runtime.reportClient}
    runtimeMode={mode}
    {search}
    sessionClient={runtime.sessionClient}
    warnings={model.warnings}
  />
{:else if dev && mode !== 'live'}
  <!--
    `dev` is SvelteKit's compile-time constant: demo and e2e run on the Vite development server, so a
    production build drops this branch, the synthetic destination and its fixtures from the first
    load. The report load refuses a synthetic mode in a production build before this renders.
  -->
  <ReportWarnings omittedSupportItemCount={model.omittedSupportItemCount} warnings={model.warnings} />
  <SyntheticReportDestination
    {detailRoute}
    {mode}
    {modelsHref}
    {navigate}
    onDetailRouteChange={changeDetailRoute}
    onOpenRowChange={(rowId) => (openRowId = rowId)}
    {queryClient}
    {search}
  />
{:else}
  <ReportWarnings omittedSupportItemCount={model.omittedSupportItemCount} warnings={model.warnings} />
  <ReportWorkspace
    hasOutput={model.hasReportData}
    onRetry={onRetryBootstrap}
    pending={mode === 'live' && liveResult === undefined && liveError === null}
    refreshError={liveError?.message ?? null}
  >
    {#snippet children()}
      <ReportBootstrapOverview
        items={model.overviewItems}
        publicationLabel={model.publicationLabel}
        revision={model.revision}
      />
    {/snippet}
  </ReportWorkspace>
{/if}
