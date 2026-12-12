<script lang="ts">
  import { css } from '@ai-usage/design-system/css';
  import WorkspaceHeader from '../../shell/workspace-header.svelte';
  import { reportFreshnessLabel, reportFreshnessTime } from './report-view-model';

  let {
    generatedAt,
    hasReportData,
    heading = 'Usage overview',
    isDemo,
    showFreshness = true,
  }: {
    generatedAt: string | null;
    hasReportData: boolean;
    heading?: string;
    isDemo: boolean;
    showFreshness?: boolean;
  } = $props();

  const freshness = css({
    alignItems: 'center',
    display: 'flex',
    flexWrap: 'wrap',
    gap: '8px 12px',
    color: 'muted',
    fontSize: 'body',
    lineHeight: 1.5,
  });
</script>

<WorkspaceHeader {heading}>
  {#snippet meta()}
    {#if showFreshness || isDemo}
      <div class={freshness}>
        {#if isDemo}
          <span>Demo data</span>
        {/if}
        {#if showFreshness}
          <span
            data-report-freshness
            title="When the stored report was last assembled from collected usage. It changes only when the data changes, not when you navigate."
          >
            {#if hasReportData && generatedAt}
              Data as of <time datetime={generatedAt}>{reportFreshnessTime(generatedAt)}</time>
            {:else}
              {reportFreshnessLabel(generatedAt, hasReportData)}
            {/if}
          </span>
        {/if}
      </div>
    {/if}
  {/snippet}
</WorkspaceHeader>
