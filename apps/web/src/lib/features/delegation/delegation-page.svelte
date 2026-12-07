<script lang="ts">
  import { css } from '@ai-usage/design-system/css';
  import { page, shell } from '@ai-usage/design-system/svelte';
  import { useQueryClient } from '@tanstack/svelte-query';
  import { untrack } from 'svelte';
  import { browser } from '$app/env';
  import { goto } from '$app/navigation';
  import { invalidateDelegationSettings } from '../../query/options/delegation';
  import { createRetainedQueryFailure, retainedServerFailureFor } from '../../query/retained-failure.svelte';
  import { DelegationSettingsReadError } from '../../rpc/delegation-client';
  import UnavailableRegion from '../shell/unavailable-region.svelte';
  import WorkspaceHeader from '../shell/workspace-header.svelte';
  import type { DelegationPageData } from './delegation-load';
  import { DELEGATION_DESCRIPTION, type DelegationSection, delegationSectionHref } from './delegation-model';
  import {
    createDelegationPageClientForBrowser,
    createHydratedDelegationSettingsQuery,
  } from './delegation-query.svelte';
  import DelegationWorkbench from './delegation-workbench.svelte';

  let { data }: { data: DelegationPageData } = $props();
  const queryClient = useQueryClient();
  const settingsQuery = createHydratedDelegationSettingsQuery(browser);
  const client = createDelegationPageClientForBrowser(browser);
  // A failed re-read keeps the settings on screen (Query keeps a query's data through a failed fetch),
  // and with them every draft the workbench holds.
  const settings = $derived(settingsQuery.data);
  // A Retry clears the error of a read without data while it asks again; the failure, its region and its
  // focused Retry stay until the read answers.
  const browserFailure = createRetainedQueryFailure(() => settingsQuery);
  // The document load's failure, shown while the browser has not read the settings yet, then dropped for
  // good. Only a document load carries one, and a document load mounts a new page. The settings have one
  // identity, so the request both sides name is a constant.
  const SETTINGS_READ = 'delegation-settings';
  let serverFailure = $state.raw(
    untrack(() => (data.settingsFailure === null ? null : { ...data.settingsFailure, request: SETTINGS_READ })),
  );
  const shownServerFailure = $derived(retainedServerFailureFor(serverFailure, SETTINGS_READ, settingsQuery.status));
  $effect.pre(() => {
    if (shownServerFailure === null) {
      serverFailure = null;
    }
  });
  // The message the page shows today: a defined failure (demo boundary, incompatible store) keeps the
  // server's message; the client gives anything else fixed text.
  const failure = $derived.by<string | null>(() => {
    const error = browserFailure.current;
    if (error instanceof DelegationSettingsReadError) {
      return error.message;
    }
    if (error) {
      return 'The request did not complete.';
    }
    return shownServerFailure?.message ?? null;
  });
  const retrySettings = async (): Promise<void> => {
    await settingsQuery.refetch({ throwOnError: true });
  };
  // A Retry that answers removes the failure block and its focused Retry; the focus goes to the section
  // the reader is in, which the workbench shows once the settings are read.
  let pageElement = $state<HTMLElement>();
  const activeSection = (): HTMLElement | null =>
    pageElement?.querySelector<HTMLElement>('[data-delegation-workbench] [role="tab"][aria-selected="true"]') ?? null;

  // The active section lives in the URL: the server reads it for the first render, and a tab change
  // replaces the address (no history entry, focus kept), so a reload or a shared link lands on it. Not a
  // shallow goto: the shell re-replaces the history entry from `page.url`, which a shallow goto leaves
  // unchanged, so the address would revert.
  let section = $state<DelegationSection>(untrack(() => data.section));
  $effect(() => {
    section = data.section;
  });
  const changeSection = async (next: DelegationSection): Promise<void> => {
    if (next === section) {
      return;
    }
    section = next;
    await goto(delegationSectionHref(next), { replace: true, reset: false });
  };
  const reload = async (): Promise<void> => {
    await invalidateDelegationSettings(queryClient);
  };

  const pageStack = css({ display: 'grid', gap: '16px', maxW: '1280px', minW: 0 });
  const panel = css({
    p: '18px',
    border: '1px solid token(colors.line)',
    borderRadius: 'md',
    bg: 'surfaceMuted',
    color: 'muted',
  });
  const failureStack = css({ display: 'grid', gap: '8px', color: 'ink', fontSize: '13px' });
</script>

<div class={shell} data-query-state={data.queryState.dehydratedState.queries.length > 0 ? 'hydrated' : 'deferred'}>
  <main
    class={page}
    data-delegation-hydrated={browser ? 'true' : 'false'}
    data-delegation-revision={settings?.revision ?? ''}
    data-route-shell="delegation"
    bind:this={pageElement}
  >
    <WorkspaceHeader description={DELEGATION_DESCRIPTION} eyebrow="Read-only reviews" heading="Delegation" />
    <div class={pageStack}>
      <!-- One block for the failure, apart from the workbench: a failed re-read shows it above the settings
           it keeps, and the region (with its focused Retry) stays mounted until a read answers. -->
      {#if failure !== null}
        <div class={failureStack} data-delegation-settings-failure>
          <p role="alert">Delegation settings could not be read: {failure}</p>
          <UnavailableRegion label="Delegation settings" onRetry={retrySettings} recoveredFocus={activeSection} />
        </div>
      {/if}
      {#if settings}
        <DelegationWorkbench {client} onReload={reload} onSectionChange={changeSection} {section} {settings} />
      {:else if failure === null}
        <section aria-live="polite" class={panel}>Loading delegation settings…</section>
      {/if}
    </div>
  </main>
</div>
