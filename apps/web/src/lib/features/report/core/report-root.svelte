<script lang="ts">
  import { page, shell } from '@ai-usage/design-system/svelte';
  import { onDestroy, onMount, untrack } from 'svelte';
  import { browser, dev } from '$app/env';
  import { page as pageState } from '$app/state';
  import { askUntilReadEnds, createRetainedQueryFailure } from '../../../query/retained-failure.svelte';
  import { useOptionalWebQueryRpcContext } from '../../../query/rpc-context.svelte';
  import { activeReportTab, reportDestinationHeading } from '../../shell/navigation';
  import { useSourceControl } from '../../sources/context.svelte';
  import { createSyntheticReportRuntime } from '../composition/focused-report-e2e-fixture';
  import ReportDestinationOwner from '../composition/report-destination-owner.svelte';
  import type { ReportPageData } from './report-bootstrap';
  import { createReportClients } from './report-clients';
  import ReportHeader from './report-header.svelte';
  import { provideReportIdentityChannel } from './report-identity-context.svelte';
  import { createHydratedReportBootstrapQuery } from './report-query.svelte';
  import { liveReportShellModel } from './report-view-model';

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
  // A bootstrap Retry still pending when this report leaves stops asking (`askUntilReadEnds`).
  let mounted = true;
  onDestroy(() => {
    mounted = false;
  });
  const rpc = useOptionalWebQueryRpcContext()?.rpc;
  const sourceControl = useSourceControl();
  // The build-time dev guard keeps fixture data and its in-memory client out of production.
  const clients = untrack(() =>
    createReportClients({
      browser,
      mode: data.mode,
      publicationRevision: () => sourceControl.state().publication?.revision,
      rpc,
      synthetic: dev ? createSyntheticReportRuntime : undefined,
    }),
  );
  const liveQuery = createHydratedReportBootstrapQuery(clients.reportClient, () => browser);
  const liveResult = $derived(liveQuery.data);
  // Query clears the failure of a bootstrap without data while it asks again; the refusal and its Retry
  // stay shown until an answer settles, so Retry never trades them for "Updating report…".
  const liveFailure = createRetainedQueryFailure(() => liveQuery);
  // SvelteKit 3 types `page.url` as read-only; the shared URL helpers take a URL.
  const pageUrl = $derived(new URL(pageState.url.href));
  const model = $derived({ ...liveReportShellModel(liveResult), isDemo: clients.presentation.isDemo });
</script>

<main class={page} data-hydrated={hydrated ? 'true' : 'false'} data-route-shell="report" bind:this={reportElement}>
  <div class={shell}>
    <ReportHeader
      generatedAt={model.generatedAt}
      hasReportData={model.hasReportData}
      heading={reportDestinationHeading(activeReportTab(pageUrl))}
      isDemo={model.isDemo}
      showFreshness={liveResult === undefined}
    />
    <ReportDestinationOwner
      {clients}
      liveError={liveFailure.current}
      {liveResult}
      mode={data.mode}
      {model}
      onRetryBootstrap={async () => {
        // Retry only asks the server again: the retained failure stays visible, and ReportStatus keeps
        // its Retry busy until this settles. A bootstrap request already in flight (a tab's hover
        // prefetch asks the same bootstrap) is joined, not cancelled and sent again; if a publication
        // then cancels it and asks again, the new request is joined too, until the bootstrap read ends.
        const join = () => liveQuery.refetch({ cancelRefetch: false });
        await askUntilReadEnds(join, join, () => mounted);
      }}
    />
  </div>
</main>
