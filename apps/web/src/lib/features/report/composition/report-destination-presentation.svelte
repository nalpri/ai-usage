<script lang="ts" module>
  import { css } from '@ai-usage/design-system/css';

  const reportToolbar = css({ display: 'grid', gap: '10px' });
</script>

<script lang="ts">
  import type { ComponentProps, Snippet } from 'svelte';
  import UnavailableRegion from '../../shell/unavailable-region.svelte';
  import FilterBar from '../breakdown/filter-bar.svelte';
  import ReportRegion from '../core/report-region.svelte';
  import ReportWorkspace from '../core/report-workspace.svelte';
  import OverviewPage from '../overview/overview-page.svelte';
  import ReportPeriodControl from '../range/report-period-control.svelte';
  import type { ReportRegionStaleness } from './report-region-staleness';

  interface RangePresentation {
    hidden: boolean;
    props: ComponentProps<typeof ReportPeriodControl>;
  }

  let {
    activeView,
    breakdown,
    breakdownReady,
    filters,
    hasOutput,
    moduleFailed,
    onRetry,
    onRetryModule,
    overview = null,
    pending,
    fetching = pending,
    range = null,
    refreshError = null,
    sessions,
    sessionsReady,
    summary,
    staleRegions = { overview: pending, panel: pending },
    onRetryRegion = () => onRetry(),
  }: {
    activeView: 'overview' | 'breakdown' | 'sessions';
    breakdown: Snippet;
    breakdownReady: boolean;
    filters: ComponentProps<typeof FilterBar>;
    hasOutput: boolean;
    /** The requested or the shown view's module failed to load: a failure of its own, beside any read failure. */
    moduleFailed: boolean;
    /** Asks the read again (the data Retry); never a module. */
    onRetry: () => Promise<void>;
    /** Asks the failed module again; never a read. */
    onRetryModule: () => Promise<void>;
    overview?: ComponentProps<typeof OverviewPage> | null;
    pending: boolean;
    fetching?: boolean;
    range?: RangePresentation | null;
    refreshError?: string | null;
    sessions: Snippet;
    sessionsReady: boolean;
    summary: Snippet;
    staleRegions?: ReportRegionStaleness;
    onRetryRegion?: (region: 'overview' | 'panel') => Promise<void>;
  } = $props();

  const workspaceProps = $derived({
    hasOutput,
    onRetry,
    pending,
    refreshError,
  });
  // A recovered view takes the focus its Retry held, as a recovered report does.
  const reportResults = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-dashboard-panel]');
</script>

<div class={reportToolbar} data-report-toolbar>
  <FilterBar {...filters} />
  {#if range}
    <div hidden={range.hidden}>
      <ReportPeriodControl {...range.props} />
    </div>
  {/if}
</div>
{@render summary()}
<!-- One region while the module failure lasts, whichever view the results show beside it. -->
{#if moduleFailed}
  <UnavailableRegion label="Report view" onRetry={onRetryModule} recoveredFocus={reportResults} />
{/if}
<ReportWorkspace {...workspaceProps}>
  {#if activeView === 'overview' && overview}
    <ReportRegion
      kind="overview"
      onRetry={() => onRetryRegion('overview')}
      pending={fetching}
      stale={staleRegions.overview}
    >
      <OverviewPage {...overview} />
    </ReportRegion>
  {:else if activeView === 'breakdown' && breakdownReady}
    <ReportRegion kind="panel" onRetry={() => onRetryRegion('panel')} pending={fetching} stale={staleRegions.panel}>
      {@render breakdown()}
    </ReportRegion>
  {:else if activeView === 'sessions' && sessionsReady}
    <ReportRegion kind="panel" onRetry={() => onRetryRegion('panel')} pending={fetching} stale={staleRegions.panel}>
      {@render sessions()}
    </ReportRegion>
  {:else if !moduleFailed}
    <p aria-live="polite" role="status">Loading report…</p>
  {/if}
</ReportWorkspace>
