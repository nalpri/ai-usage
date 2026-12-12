<!--
  The ridgeline scene fed by the activity range of the app-wide selection the address carries (ADR
  0121). Mounted once by the shell, so its one query observer never remounts on navigation; a change
  of period or filter is a new selection, and the previous relief stays on screen until the next one
  arrives. The relief is decoration: no data, an unavailable report, a failed read or demo mode simply
  draw none, never an error region.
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
  import { sceneRelief } from './ridgeline-relief';
  import RidgelineScene from './ridgeline-scene.svelte';

  let { content, runtimeMode }: { content: HTMLElement | undefined; runtimeMode: RuntimeMode } = $props();
  const rpc = useOptionalWebQueryRpcContext()?.rpc;
  const client: ActivityRangeQueryClient = {
    getReportActivityRange: async (...parameters) => {
      if (!rpc) {
        throw new Error('The shared browser RPC context is unavailable.');
      }
      return await createReportClient(rpc).getReportActivityRange(...parameters);
    },
  };
  // SvelteKit 3 types `page.url` as read-only; the shared URL helpers take a URL.
  const selection = $derived(activitySelectionForPage(page.route.id, new URL(page.url.href)));
  // Demo mode answers every `/rpc` path with a 404: it never asks.
  const query = createQuery(() =>
    activityRangeQueryOptions(client, selection, { browser: browser && runtimeMode !== 'demo' }),
  );
  const relief = $derived(sceneRelief(query.data));
</script>

<RidgelineScene {content} {relief} />
