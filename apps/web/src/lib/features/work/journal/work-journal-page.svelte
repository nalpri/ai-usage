<script lang="ts">
  import { css } from '@ai-usage/design-system/css';
  import { Notice } from '@ai-usage/design-system/svelte';
  import type { WorkJournalEntryWire } from '@ai-usage/web-contract/work';
  import { createQuery } from '@tanstack/svelte-query';
  import { onMount, tick } from 'svelte';
  import { browser } from '$app/env';
  import { workJournalQueryOptions } from '../../../query/options/work-journal';
  import { LIVE_LOCAL_READ_INTERVAL_MS } from '../../../query/policies';
  import { useOptionalWebQueryRpcContext } from '../../../query/rpc-context.svelte';
  import { ssrUnavailableClient } from '../../../rpc/ssr-placeholder';
  import { createWorkJournalClient, type WorkJournalClient } from '../../../rpc/work-journal-client';
  import WorkspaceHeader from '../../shell/workspace-header.svelte';
  import WorkReadFailure from '../work-read-failure.svelte';
  import {
    workButton,
    workChipButton,
    workChipCount,
    workInput,
    workRowList,
    workSectionCount,
    workSectionTitle,
  } from '../work-styles';
  import JournalEntry from './journal-entry.svelte';
  import ProjectSwatch from './project-swatch.svelte';
  import type { WorkJournalPageData } from './work-journal-load';
  import {
    filterJournalEntries,
    groupJournalDays,
    isJournalFiltered,
    type JournalFilter,
    journalClock,
    journalProjectSlot,
    journalProjectSlots,
    journalProjectTally,
    journalSourceText,
    NO_JOURNAL_FILTER,
    steadyJournalOrder,
  } from './work-journal-model';

  let { data }: { data: WorkJournalPageData } = $props();

  const rpc = browser ? useOptionalWebQueryRpcContext()?.rpc : undefined;
  const client: WorkJournalClient =
    rpc === undefined ? ssrUnavailableClient<WorkJournalClient>('Work Journal') : createWorkJournalClient(rpc.work);
  const options = () => workJournalQueryOptions(client, { browser, enabled: browser && rpc !== undefined });
  const journalQuery = createQuery(options);
  const journal = $derived(journalQuery.data);
  const failure = $derived.by(() => {
    if (journalQuery.error !== null) {
      return journalQuery.error.message;
    }
    return journal === undefined ? data.failure : null;
  });

  let timeZone = $state('UTC');
  onMount(() => {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  });
  let content: HTMLElement | null = $state(null);

  let filter: JournalFilter = $state(NO_JOURNAL_FILTER);
  const filtered = $derived(isJournalFiltered(filter));
  const entries = $derived(journal?.entries ?? []);
  const slots = $derived(journal === undefined ? new Map<string, number>() : journalProjectSlots(journal));
  const slotOf = (entry: WorkJournalEntryWire): number | null =>
    entry.project === null ? null : journalProjectSlot(slots, entry.project);
  const projects = $derived(journalProjectTally(entries, slots));
  const yourMoveCount = $derived(entries.filter((entry) => entry.status?.kind === 'your-move').length);

  // The order the Now rows were last shown in: a session that keeps writing keeps its place.
  let nowShown: readonly string[] = [];
  const writtenNow = $derived.by(() => {
    const steady = steadyJournalOrder(
      nowShown,
      entries.filter((entry) => entry.writtenNow),
    );
    nowShown = steady.map((entry) => entry.id);
    return filterJournalEntries(steady, filter);
  });
  const days = $derived(
    journal === undefined
      ? []
      : groupJournalDays(
          filterJournalEntries(
            entries.filter((entry) => !entry.writtenNow),
            filter,
          ),
          journal.generatedAt,
          timeZone,
        ),
  );
  const shownCount = $derived(writtenNow.length + days.reduce((sum, day) => sum + day.entries.length, 0));
  const workers = $derived(filterJournalEntries(journal?.workers ?? [], filter));
  const failedSources = $derived(journal?.sources.filter((source) => source.outcome === 'failed') ?? []);
  const refreshSeconds = LIVE_LOCAL_READ_INTERVAL_MS / 1000;

  let copied: { readonly message: string; readonly tone: 'error' | 'success' } | null = $state(null);
  const copy = async (text: string, what: string) => {
    // Cleared first, so copying the same thing twice announces it twice.
    copied = null;
    await tick();
    try {
      await navigator.clipboard.writeText(text);
      copied = { message: `${what} copied. Nothing was run.`, tone: 'success' };
    } catch {
      copied = { message: 'The clipboard is unavailable. Select the text and copy it instead.', tone: 'error' };
    }
  };

  const page = css({ display: 'grid', gap: '28px', minW: 0, pb: '48px' });
  const toolbar = css({ display: 'grid', gap: '10px', minW: 0 });
  const controls = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 12px', minW: 0 });
  const search = css({ flex: '1 1 240px', maxW: '360px', fontSize: '13px' });
  const chips = css({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '6px',
    minW: 0,
    m: 0,
    p: 0,
    border: '0',
  });
  const tally = css({ m: 0, color: 'muted', fontSize: '12px', lineHeight: 1.6 });
  const alert = css({ m: 0, color: 'ink', fontSize: '13px', fontWeight: 600 });
  const section = css({ display: 'grid', gap: '10px', minW: 0 });
  const sectionHead = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '4px 10px', m: 0 });
  const sectionNote = css({ color: 'muted', fontSize: '12px' });
  const empty = css({ m: 0, color: 'muted', fontSize: '13px' });
  const emptyBlock = css({ display: 'grid', gap: '10px', justifyItems: 'start' });
  const backLink = css({
    color: 'accent',
    minH: '44px',
    display: 'inline-flex',
    alignItems: 'center',
    textDecoration: 'underline',
    _focusVisible: { outline: '2px solid token(colors.accent)', outlineOffset: '2px' },
  });
  const folded = css({
    display: 'grid',
    gap: '10px',
    minW: 0,
    '& > summary': {
      cursor: 'pointer',
      color: 'ink',
      fontSize: '13px',
      minH: '44px',
      display: 'flex',
      alignItems: 'center',
      _focusVisible: { outline: '2px solid token(colors.accent)', outlineOffset: '2px' },
    },
  });
  const sourceText = css({
    display: 'grid',
    gap: '6px',
    color: 'muted',
    fontSize: '12px',
    lineHeight: 1.6,
    maxW: '72ch',
  });
  const sourceList = css({ display: 'grid', gap: '2px', listStyle: 'none', p: 0, m: 0 });
  const plainLine = css({ m: 0 });
  const visuallyHidden = css({ srOnly: true });
</script>

{#snippet rows(
  list: readonly WorkJournalEntryWire[],
  generatedAt: string,
  when: 'age' | 'clock',
)}
  <ul class={workRowList}>
    {#each list as entry (entry.id)}
      <JournalEntry {client} colourSlot={slotOf(entry)} {entry} {generatedAt} onCopy={copy} {timeZone} {when} />
    {/each}
  </ul>
{/snippet}

<div class={page} data-work-journal>
  <WorkspaceHeader
    description="Your sessions by when they last wrote, read live from this machine. Nothing is stored."
    eyebrow="Work"
    heading="Journal"
  >
    {#snippet actions()}
      <a class={backLink} href="/work"><span aria-hidden="true">←</span>&nbsp;Work</a>
    {/snippet}
  </WorkspaceHeader>

  <div tabindex="-1" bind:this={content}>
    {#if failure !== null && journal === undefined}
      <WorkReadFailure
        caveat="This does not establish that nothing was written."
        label="The Journal"
        message={failure}
        reads={() => [options()]}
        recoveredFocus={() => content}
      />
    {/if}

    {#if journal !== undefined}
      <div class={page}>
        <div class={toolbar}>
          {#if failure !== null}
            <p class={alert} role="status">The latest refresh failed: {failure} This is the previous read.</p>
          {/if}
          {#each failedSources as source (source.key)}
            <p class={alert} data-journal-source-failed={source.key}>{journalSourceText(source)}</p>
          {/each}
          <div class={controls}>
            <input
              aria-label="Search sessions"
              class="{workInput} {search}"
              oninput={(event) => {
                filter = { ...filter, search: event.currentTarget.value };
              }}
              placeholder="Search titles and status"
              type="search"
              value={filter.search}
            >
            {#if projects.length > 0}
              <fieldset class={chips}>
                <legend class={visuallyHidden}>Show one project</legend>
                {#each projects as project (project.key)}
                  <button
                    aria-pressed={filter.project === project.key}
                    class={workChipButton}
                    data-journal-project={project.key}
                    onclick={() => {
                      filter = { ...filter, project: filter.project === project.key ? null : project.key };
                    }}
                    type="button"
                  >
                    <ProjectSwatch colourSlot={project.slot} shape="dot" />
                    {project.name}
                    <span class={workChipCount}>{project.count}</span>
                  </button>
                {/each}
              </fieldset>
            {/if}
            {#if yourMoveCount > 0}
              <button
                aria-pressed={filter.yourMoveOnly}
                class={workChipButton}
                data-journal-your-move-filter
                onclick={() => {
                  filter = { ...filter, yourMoveOnly: !filter.yourMoveOnly };
                }}
                type="button"
              >
                Your move
                <span class={workChipCount}>{yourMoveCount}</span>
              </button>
            {/if}
          </div>
          <p class={tally} data-journal-tally>
            {#if filtered}
              {shownCount}
              of {entries.length} sessions shown.
            {:else}
              {entries.length} {entries.length === 1 ? 'session' : 'sessions'} in the last {journal.windowDays} days.
            {/if}
            Read at <time datetime={journal.generatedAt}>{journalClock(journal.generatedAt, timeZone)}</time>.
            {#if journal.omittedEntries > 0}
              {journal.omittedEntries}
              more sessions are beyond the Journal’s bound.
            {/if}
          </p>
        </div>

        <section aria-labelledby="journal-now-heading" class={section}>
          <h2 class={sectionHead} id="journal-now-heading">
            <span class={workSectionTitle}>Now</span>
            <span class={workSectionCount}>{writtenNow.length}</span>
            <span class={sectionNote}>a record in the last three minutes</span>
          </h2>
          {#if writtenNow.length === 0}
            <p class={empty}>
              {filtered
                ? 'No session written in the last three minutes matches.'
                : 'Nothing was written in the last three minutes.'}
            </p>
          {:else}
            {@render rows(writtenNow, journal.generatedAt, 'age')}
          {/if}
        </section>

        {#each days as day (day.key)}
          <section aria-labelledby="journal-day-{day.key}" class={section}>
            <h2 class={sectionHead} id="journal-day-{day.key}">
              <span class={workSectionTitle}>{day.label}</span>
              <span class={workSectionCount}>{day.entries.length}</span>
            </h2>
            {@render rows(day.entries, journal.generatedAt, 'clock')}
          </section>
        {/each}

        {#if filtered && shownCount === 0}
          <div class={emptyBlock}>
            <p class={empty}>No session matches. The search reads titles, project names and status text.</p>
            <button
              class={workButton}
              onclick={() => {
                filter = NO_JOURNAL_FILTER;
              }}
              type="button"
            >
              Show every session
            </button>
          </div>
        {/if}

        {#if workers.length > 0}
          <details class={folded} data-journal-workers>
            <summary>Workers launched by other sessions ({workers.length})</summary>
            {@render rows(workers, journal.generatedAt, 'clock')}
          </details>
        {/if}

        <details class={folded} data-journal-sources>
          <summary>What was read, and what “written” means</summary>
          <section aria-label="Sources" class={sourceText}>
            <p class={plainLine}>
              The page reads the session lists again every {refreshSeconds} s while it is visible. A session’s time is
              the last dated record in its transcript. It does not say whether the session is still at work: one that
              stopped stays under Now for up to three minutes, and one that thinks for a long time without writing
              leaves it.
            </p>
            <ul class={sourceList}>
              {#each journal.sources as source (source.key)}
                <li data-journal-source={source.key}>{journalSourceText(source)}</li>
              {/each}
            </ul>
          </section>
        </details>
      </div>
    {/if}
  </div>
</div>

<Notice
  autoHideMs={4000}
  data-journal-toast
  message={copied?.message ?? null}
  onDismiss={() => {
    copied = null;
  }}
  placement="floating"
  tone={copied?.tone ?? 'success'}
/>
