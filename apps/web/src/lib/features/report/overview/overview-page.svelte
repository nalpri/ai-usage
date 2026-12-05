<script lang="ts" module>
  import { css } from '@ai-usage/design-system/css';
  import {
    advancedAnalysis,
    advancedAnalysisContent,
    advancedAnalysisHeader,
    advancedAnalysisHeaderText,
    editorialSection,
    emptyPanel,
    overviewGrid,
    sectionDivider,
    twoColumns,
  } from '@ai-usage/design-system/report';

  const investigation = css({
    display: 'grid',
    gap: { base: '24px', md: '32px' },
    borderTop: '1px solid token(colors.line)',
    pt: { base: '28px', md: '40px' },
    minW: 0,
    '& > header > h2': { fontSize: '19px', fontWeight: 500, letterSpacing: '-0.02em', m: 0 },
    '& > header > p': { color: 'muted', fontSize: '12px', mt: '6px' },
  });
</script>

<script lang="ts">
  import type { FocusedOverviewResult, FocusedOverviewSessionItem } from '@ai-usage/report-core/focused-report-query';
  import type { LocalTimeCell } from '@ai-usage/report-core/session-query';
  import type { ComponentProps } from 'svelte';
  import type { ProviderStatusView } from '../provider-status-model';
  import type ActivityExplorer from '../range/activity-explorer.svelte';
  import ActivityHeatmap from './activity-heatmap.svelte';
  import ExecutiveOverview from './executive-overview.svelte';
  import { buildExecutiveOverviewModel } from './executive-overview-model';
  import { executivePeriodFor, type OverviewResultScope } from './overview-result-scope';
  import ProviderStatus from './provider-status.svelte';
  import Punchcard from './punchcard.svelte';
  import Records from './records.svelte';
  import SessionShape from './session-shape.svelte';
  import type { TimelineWindowPreview } from './timeline-window';
  import TokenAnatomy from './token-anatomy.svelte';

  interface Props {
    activity?: ComponentProps<typeof ActivityExplorer>;
    /** Headline value of the window being dragged, or null when the brush is settled. */
    draggedWindowPreview?: TimelineWindowPreview | null;
    modelsHref: string;
    onClearFilters?: () => void;
    onOpenModels: () => void;
    onOpenQuotaHistory?: () => void;
    onSelectDay?: (date: string) => void;
    onSelectSession?: (item: FocusedOverviewSessionItem) => void;
    onSelectTimeCell?: (cell: LocalTimeCell) => void;
    presentSessionItem?: (item: FocusedOverviewSessionItem) => FocusedOverviewSessionItem;
    providers?: readonly ProviderStatusView[];
    result: FocusedOverviewResult;
    /** What `result` answers, which differs from the URL while another period or filter set loads. */
    resultScope: OverviewResultScope;
    totalSessionCount: number;
  }

  const unchangedSessionItem = (item: FocusedOverviewSessionItem): FocusedOverviewSessionItem => item;

  let {
    activity,
    draggedWindowPreview = null,
    modelsHref,
    onClearFilters = () => undefined,
    onOpenModels,
    onOpenQuotaHistory,
    onSelectDay = () => undefined,
    onSelectSession = () => undefined,
    onSelectTimeCell = () => undefined,
    presentSessionItem = unchangedSessionItem,
    providers = [],
    result,
    resultScope,
    totalSessionCount,
  }: Props = $props();

  const executiveModel = $derived(
    buildExecutiveOverviewModel({
      // The period and filters the result on screen answers, never the URL's: while another period
      // loads, or after its refresh failed, the last committed result stays here and is judged on
      // the query its previous summary was aggregated for.
      ...executivePeriodFor(resultScope, result),
      executive: result.view.executive,
      previousSummary: result.view.previousSummary,
      summary: result.summary,
      topItems: result.view.topSessions,
      totalSessionCount,
    }),
  );
</script>

<div class={overviewGrid} data-report-overview data-report-revision={result.revision}>
  <ExecutiveOverview
    {...activity === undefined ? {} : { activity }}
    {draggedWindowPreview}
    model={executiveModel}
    {modelsHref}
    {onClearFilters}
    {onOpenModels}
  />
  {#if executiveModel.emptyState === null}
    <section aria-labelledby="overview-investigate-title" class={investigation}>
      <header>
        <h2 id="overview-investigate-title">Investigate</h2>
        <p>Open the sessions, rhythms, and token structure behind the executive answer.</p>
      </header>
      <Records
        {onSelectDay}
        {onSelectSession}
        {presentSessionItem}
        records={result.view.records}
        topSessions={result.view.topSessions}
      />
      <div
        class={css({
          display: 'grid',
          gridTemplateColumns: { base: 'minmax(0, 1fr)', xl: 'minmax(0, 1fr) minmax(0, 1fr)' },
          gap: '24px',
          alignItems: 'start',
          minW: 0,
        })}
      >
        <ActivityHeatmap heatmap={result.view.heatmap} {onSelectDay} />
        <TokenAnatomy summary={result.summary} />
      </div>
      <section aria-labelledby="advanced-analysis-title" class={advancedAnalysis} data-overview-advanced-analysis>
        <header class={advancedAnalysisHeader}>
          <h3 id="advanced-analysis-title">Advanced analysis</h3>
          <span class={advancedAnalysisHeaderText}
            >{result.view.advancedSummary?.summary ?? 'Session shape and weekly/hourly activity'}</span
          >
        </header>
        <div class={advancedAnalysisContent}>
          {#if result.view.advancedSummary}
            <div class={twoColumns}>
              {#if result.view.advancedSummary.hasSessionShape}
                <SessionShape {onSelectSession} {presentSessionItem} shape={result.view.sessionShape} />
              {/if}
              {#if result.view.advancedSummary.hasPunchcard}
                <Punchcard {onSelectTimeCell} punchcard={result.view.punchcard} />
              {/if}
            </div>
          {:else}
            <p class={emptyPanel}>No advanced analysis is available for these filters.</p>
          {/if}
        </div>
      </section>
    </section>
  {/if}
  {#if providers.length > 0}
    <div class={sectionDivider}>
      <ProviderStatus {...onOpenQuotaHistory === undefined ? {} : { onOpenHistory: onOpenQuotaHistory }} {providers} />
    </div>
  {/if}
</div>
