<!--
  The ridgeline scene fed by the report's activity range. Mounted once by the shell, so its one query
  observer never remounts on navigation. The range is decoration: no data, an unavailable report, a
  failed read or demo mode simply draw no range, never an error region.
-->
<script lang="ts">
  import { createQuery } from '@tanstack/svelte-query';
  import { browser } from '$app/env';
  import type { RuntimeMode } from '../../foundation/runtime-mode';
  import { type ActivityRangeQueryClient, activityRangeQueryOptions } from '../../query/options/activity-range';
  import { useOptionalWebQueryRpcContext } from '../../query/rpc-context.svelte';
  import { createReportClient } from '../../rpc/report-client';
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
  // Demo mode answers every `/rpc` path with a 404: it never asks.
  const query = createQuery(() => activityRangeQueryOptions(client, { browser: browser && runtimeMode !== 'demo' }));
</script>

<RidgelineScene activity={query.data?.days} {content} />
