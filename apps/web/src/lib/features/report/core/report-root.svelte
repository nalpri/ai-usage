<script lang="ts">
  import { page, shell } from '@ai-usage/design-system/svelte';
  import { onMount } from 'svelte';
  import { browser } from '$app/env';
  import { page as pageState } from '$app/state';
  import { createRetainedQueryFailure } from '../../../query/retained-failure.svelte';
  import { activeReportTab, reportDestinationHeading } from '../../shell/navigation';
  import ReportDestinationOwner from '../composition/report-destination-owner.svelte';
  import type { ReportPageData } from './report-bootstrap';
  import ReportHeader from './report-header.svelte';
  import { provideReportIdentityChannel } from './report-identity-context.svelte';
  import { createHydratedReportBootstrapQuery } from './report-query.svelte';
  import { liveReportShellModel, syntheticReportShellModel } from './report-view-model';

  let { data }: { data: ReportPageData } = $props();
  let hydrated = $state(false);
  let reportElement = $state<HTMLElement>();
  provideReportIdentityChannel((identity) => {
    if (!reportElement) {
      return;
    }
    if (!identity) {
      reportElement.removeAttribute('data-report-revision');
      reportElement.removeAttribute('data-request-fingerprint');
      return;
    }
    reportElement.setAttribute('data-report-revision', identity.revision);
    reportElement.setAttribute('data-request-fingerprint', identity.requestFingerprint);
  });
  onMount(() => {
    hydrated = true;
  });
  const liveQuery = createHydratedReportBootstrapQuery(() => browser && data.mode === 'live');
  const liveResult = $derived(liveQuery.data);
  // Query clears the failure of a bootstrap without data while it asks again; the refusal and its Retry
  // stay shown until an answer settles, so Retry never trades them for "Updating report…".
  const liveFailure = createRetainedQueryFailure(() => liveQuery);
  // SvelteKit 3 types `page.url` as read-only; the shared URL helpers take a URL.
  const pageUrl = $derived(new URL(pageState.url.href));
  const model = $derived(
    data.mode === 'live' ? liveReportShellModel(liveResult) : syntheticReportShellModel(data.mode, data.payload),
  );
</script>

<main class={page} data-hydrated={hydrated ? 'true' : 'false'} data-route-shell="report" bind:this={reportElement}>
  <div class={shell}>
    <ReportHeader
      generatedAt={model.generatedAt}
      hasReportData={model.hasReportData}
      heading={reportDestinationHeading(activeReportTab(pageUrl))}
      isDemo={model.isDemo}
      showFreshness={data.mode !== 'live' || liveResult === undefined}
    />
    <ReportDestinationOwner
      liveError={liveFailure.current}
      liveFetching={liveQuery.fetchStatus !== 'idle'}
      {liveResult}
      mode={data.mode}
      {model}
      onRetryBootstrap={async () => {
        // Retry only asks the server again: the retained failure stays visible, and ReportStatus keeps
        // its Retry busy while the bootstrap is being fetched. A bootstrap request already in flight (a
        // tab's hover prefetch asks the same bootstrap) is joined, not cancelled and sent again; if a
        // publication then cancels it and asks again, the joined promise settles early, and the busy
        // Retry follows the fetch instead of the promise.
        await liveQuery.refetch({ cancelRefetch: false });
      }}
    />
  </div>
</main>
