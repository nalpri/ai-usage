<script lang="ts">
  import { css } from '@ai-usage/design-system/css';
  import { ghostButton, page as pageClass, shell } from '@ai-usage/design-system/svelte';
  import { createQuery } from '@tanstack/svelte-query';
  import { untrack } from 'svelte';
  import { browser } from '$app/env';
  import { page } from '$app/state';
  import { reportBootstrapQueryOptions } from '../../query/options/report';
  import { useOptionalWebQueryRpcContext } from '../../query/rpc-context.svelte';
  import { createReportClient } from '../../rpc/report-client';
  import { ssrUnavailableClient } from '../../rpc/ssr-placeholder';
  import LinkedFilters from '../report/breakdown/linked-filters.svelte';
  import { destinationHref } from '../shell/navigation';
  import WorkspaceHeader from '../shell/workspace-header.svelte';
  import type { ObservatoryPageData } from './observatory-load';
  import {
    observatoryFixtureDate,
    observatoryFixtureRevision,
    observatoryQueryOptions,
    observatoryRequest,
  } from './observatory-query';
  import TokenFlow from './token-flow.svelte';

  let { data }: { data: ObservatoryPageData } = $props();
  const rpc = useOptionalWebQueryRpcContext()?.rpc;
  const client = untrack(() =>
    browser && rpc
      ? createReportClient(rpc)
      : ssrUnavailableClient<ReturnType<typeof createReportClient>>('observatory'),
  );
  const bootstrap = createQuery(() => ({
    ...reportBootstrapQueryOptions(client, { browser }),
    enabled: browser && data.mode === 'live',
  }));
  const manifest = $derived(bootstrap.data?.manifest ?? null);
  const revision = $derived(data.mode === 'live' ? manifest?.revision : observatoryFixtureRevision);
  const generatedAt = $derived(manifest?.generatedAt ?? observatoryFixtureDate);
  const request = $derived(observatoryRequest(new URL(page.url.href), revision ?? 'pending-observatory', generatedAt));
  const query = createQuery(() => ({
    ...observatoryQueryOptions(client, request, data.mode),
    enabled: browser && Boolean(revision),
  }));
  const flow = $derived(query.data?.tokenFlow);
  const content = css({ display: 'grid', gap: '24px', minW: 0 });
  const muted = css({ color: 'muted', fontSize: '13px', overflowWrap: 'anywhere' });
</script>
<main class={pageClass}>
  <div class={shell}>
    <WorkspaceHeader
      description="Follow observed tokens across projects, models and sessions."
      eyebrow="Observed tokens"
      heading="Observatory"
    />
    <div class={content}>
      {#if revision}
        <LinkedFilters
          {client}
          dateDomain={bootstrap.data?.bootstrap.dateDomain ?? null}
          {generatedAt}
          machines={bootstrap.data?.bootstrap.filterOptions.machine ?? []}
          mode={data.mode}
          {revision}
          timeZone={bootstrap.data?.bootstrap.support.timeZone}
        />
      {/if}
      <div><a class={ghostButton} href={destinationHref(page, '/campaigns')}>Explore campaigns</a></div>
      {#if data.mode !== 'live'}
        <p class={muted}>Synthetic demonstration · no local history is read.</p>
      {/if}
      {#if query.error || bootstrap.error}
        <p role="alert">{query.error?.message ?? bootstrap.error?.message ?? 'The report revision is unavailable.'}</p>
        <button
          class={ghostButton}
          onclick={async () => {
            await bootstrap.refetch();
            await query.refetch();
          }}
          type="button"
        >
          Retry observatory
        </button>
      {:else if flow}
        <p class={muted}>
          Report captured {generatedAt}. The diagram uses all matching recorded sessions. Automated reviews follow the
          selected origin filters. Tokens do not measure cost or current activity.
        </p>
        {#if bootstrap.data && bootstrap.data.bootstrap.support.omittedRows > 0}
          <p class={muted} role="status">
            The report omitted {bootstrap.data.bootstrap.support.omittedRows} rows before filtering. Coverage is
            incomplete.
          </p>
        {/if}
        {#each query.data?.context.warnings ?? [] as warning}
          <p class={muted} role="status">{warning.message}</p>
        {/each}
        <TokenFlow {flow} />
      {:else}
        <p role="status">Loading the report revision…</p>
      {/if}
    </div>
  </div>
</main>
