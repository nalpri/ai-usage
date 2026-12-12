<!--
  The ridgeline scene fed by the activity range of the app-wide selection the address carries (ADR
  0121). Mounted once by the shell, so its one query observer never remounts on navigation; a change
  of period or filter is a new selection, and the previous relief stays on screen until the next one
  arrives. A missing or stale response offers no interaction.
-->
<script lang="ts">
  import { createQuery } from '@tanstack/svelte-query';
  import { browser } from '$app/env';
  import { page } from '$app/state';
  import type { RuntimeMode } from '../../foundation/runtime-mode';
  import { type ActivityRangeQueryClient, activityRangeQueryOptions } from '../../query/options/activity-range';
  import { useOptionalWebQueryRpcContext } from '../../query/rpc-context.svelte';
  import { createReportClient } from '../../rpc/report-client';
  import { activitySelectionForPage } from './activity-range-load';
  import type { AnalysisToolbar } from './analysis-toolbar';
  import { sceneRelief } from './ridgeline-relief';
  import RidgelineScene from './ridgeline-scene.svelte';

  let {
    analysis,
    pending,
    content,
    runtimeMode,
  }: {
    pending: boolean;
    analysis: AnalysisToolbar | undefined;
    content: HTMLElement | undefined;
    runtimeMode: RuntimeMode;
  } = $props();
  const rpc = useOptionalWebQueryRpcContext()?.rpc;
  const campaigns = $derived(
    runtimeMode === 'demo' && (page.route.id === '/campaigns' || page.route.id === '/observatory'),
  );
  const activityClient = (campaignFixture: boolean): ActivityRangeQueryClient => ({
    getReportActivityRange: async (...parameters) => {
      if (runtimeMode === 'demo') {
        // Keep the synthetic report and its grouping code out of the live shell's initial bundle.
        // The demo never requests /rpc or reads local history.
        const { syntheticActivityRange } = await import('../report/composition/synthetic-activity-range');
        return { ok: true, range: syntheticActivityRange(parameters[0], 'demo', campaignFixture) };
      }
      if (!rpc) {
        throw new Error('The shared browser RPC context is unavailable.');
      }
      return await createReportClient(rpc).getReportActivityRange(...parameters);
    },
  });
  // SvelteKit 3 types `page.url` as read-only; the shared URL helpers take a URL.
  const selection = $derived.by(() => {
    const filters = activitySelectionForPage(page.route.id, new URL(page.url.href));
    // Campaigns keeps its previous list visible while Apply new data is pending.
    // Bind the scene to that list even if the next publication is already available.
    if (runtimeMode === 'live' && analysis?.activityRevision) {
      return { ...filters, revision: analysis.activityRevision };
    }
    return filters;
  });
  const query = createQuery(() =>
    activityRangeQueryOptions(activityClient(campaigns), selection, { browser, campaignFixture: campaigns }),
  );
  const range = $derived(selection.revision && query.data?.revision !== selection.revision ? undefined : query.data);
  const relief = $derived(sceneRelief(range));
</script>

<RidgelineScene {analysis} {content} pending={pending || query.isPlaceholderData || query.isError} {range} {relief} />
