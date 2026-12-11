<script lang="ts">
  import { css } from '@ai-usage/design-system/css';
  import type { WorkJournalEntryWire } from '@ai-usage/web-contract/work';
  import { createQuery } from '@tanstack/svelte-query';
  import { onMount } from 'svelte';
  import { browser } from '$app/env';
  import { workJournalQueryOptions } from '../../../query/options/work-journal';
  import { LIVE_LOCAL_READ_INTERVAL_MS } from '../../../query/policies';
  import { useOptionalWebQueryRpcContext } from '../../../query/rpc-context.svelte';
  import { ssrUnavailableClient } from '../../../rpc/ssr-placeholder';
  import { createWorkJournalClient, type WorkJournalClient } from '../../../rpc/work-journal-client';
  import WorkspaceHeader from '../../shell/workspace-header.svelte';
  import WorkReadFailure from '../work-read-failure.svelte';
  import ProjectBadge from './project-badge.svelte';
  import type { WorkJournalPageData } from './work-journal-load';
  import {
    groupJournalDays,
    journalAge,
    journalClock,
    journalProjectSlot,
    journalProjectSlots,
    journalPullRequestCounts,
    journalPullRequestKey,
    journalSourceText,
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

  const writtenNow = $derived(journal?.entries.filter((entry) => entry.writtenNow) ?? []);
  const days = $derived(
    journal === undefined
      ? []
      : groupJournalDays(
          journal.entries.filter((entry) => !entry.writtenNow),
          journal.generatedAt,
          timeZone,
        ),
  );
  const slots = $derived(journal === undefined ? new Map<string, number>() : journalProjectSlots(journal));
  const slotOf = (entry: WorkJournalEntryWire): number | null =>
    entry.project === null ? null : journalProjectSlot(slots, entry.project);
  const refreshSeconds = LIVE_LOCAL_READ_INTERVAL_MS / 1000;

  const page = css({ display: 'grid', gap: '24px', minW: 0, pb: '48px' });
  const provenance = css({ display: 'grid', gap: '4px', color: 'muted', fontSize: '12px', lineHeight: 1.6 });
  const sourceList = css({ display: 'flex', flexWrap: 'wrap', gap: '4px 16px', listStyle: 'none', p: 0, m: 0 });
  const sourceFailed = css({ color: 'ink', fontWeight: 600 });
  const section = css({ display: 'grid', gap: '12px', minW: 0 });
  const sectionHeading = css({ textStyle: 'sectionTitle', color: 'ink', display: 'flex', gap: '8px' });
  const count = css({ color: 'muted', fontWeight: 400 });
  const cards = css({
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 320px), 1fr))',
    gap: '12px',
    listStyle: 'none',
    p: 0,
    m: 0,
  });
  const card = css({
    display: 'grid',
    gap: '8px',
    p: '16px',
    border: '1px solid token(colors.line)',
    borderRadius: 'md',
    bg: 'surface',
    minW: 0,
  });
  const title = css({ color: 'ink', fontSize: '15px', fontWeight: 600, overflowWrap: 'anywhere', m: 0 });
  const meta = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 12px', minW: 0 });
  const muted = css({ color: 'muted', fontSize: '12px' });
  const written = css({ color: 'ink', fontSize: '12px', fontWeight: 600 });
  const link = css({
    color: 'accent',
    fontSize: '12px',
    textDecoration: 'underline',
    _focusVisible: { outline: '2px solid token(colors.accent)', outlineOffset: '2px' },
  });
  const yourMove = css({
    m: 0,
    pl: '10px',
    borderLeft: '3px solid token(colors.ink)',
    color: 'ink',
    fontSize: '13px',
    overflowWrap: 'anywhere',
  });
  const detail = css({ m: 0, color: 'muted', fontSize: '13px', overflowWrap: 'anywhere' });
  const agents = css({ display: 'grid', gap: '4px', m: 0, pl: '18px', color: 'muted', fontSize: '12px' });
  const log = css({ display: 'grid', listStyle: 'none', p: 0, m: 0, borderTop: '1px solid token(colors.line)' });
  const logEntry = css({
    display: 'grid',
    gridTemplateColumns: '48px minmax(0, 1fr)',
    gap: '12px',
    py: '10px',
    borderBottom: '1px solid token(colors.line)',
  });
  const time = css({ color: 'muted', fontFamily: 'mono', fontSize: '12px', pt: '2px' });
  const entryBody = css({ display: 'grid', gap: '4px', minW: 0 });
  const empty = css({ color: 'muted', fontSize: '13px', m: 0 });
  const backLink = css({
    color: 'accent',
    minH: '44px',
    display: 'inline-flex',
    alignItems: 'center',
    textDecoration: 'underline',
    _focusVisible: { outline: '2px solid token(colors.accent)', outlineOffset: '2px' },
  });
  const visuallyHidden = css({ srOnly: true });
  const plainLine = css({ m: 0 });
  const folded = css({ '& summary': { cursor: 'pointer', color: 'ink', fontSize: '14px', minH: '44px' } });
</script>

{#snippet pullRequests(
  entry: WorkJournalEntryWire,
)}
  {#each entry.pullRequests.open as pullRequest, index (journalPullRequestKey(pullRequest, index))}
    {#if pullRequest.url === null}
      <span class={muted}>#{pullRequest.number} open</span>
    {:else}
      <a class={link} href={pullRequest.url} rel="noreferrer" target="_blank"
        >#{pullRequest.number}
        open{' '}<span class={visuallyHidden}>(pull request, opens in a new tab)</span></a
      >
    {/if}
  {/each}
  {#each journalPullRequestCounts(entry) as words (words)}
    <span class={muted}>{words}</span>
  {/each}
{/snippet}

{#snippet status(
  entry: WorkJournalEntryWire,
)}
  {#if entry.status?.kind === 'your-move'}
    <p class={yourMove} data-journal-your-move><strong>Your move:</strong> {entry.status.text}</p>
  {:else if entry.status?.kind === 'detail'}
    <p class={detail}>{entry.status.text}</p>
  {/if}
{/snippet}

{#snippet facts(
  entry: WorkJournalEntryWire,
)}
  <ProjectBadge colourSlot={slotOf(entry)} name={entry.project} />
  <span class={muted}>{entry.surface === 'desktop' ? 'Claude Desktop' : 'Claude terminal'}</span>
  {@render pullRequests(entry)}
{/snippet}

{#snippet logList(
  entries: readonly WorkJournalEntryWire[],
  generatedAt: string,
)}
  <ul class={log}>
    {#each entries as entry (entry.id)}
      <li class={logEntry}>
        <time class={time} datetime={entry.lastWriteAt} title={journalAge(entry.lastWriteAt, generatedAt)}
          >{journalClock(entry.lastWriteAt, timeZone)}</time
        >
        <div class={entryBody}>
          <span class={title}>{entry.title}</span>
          <div class={meta}>{@render facts(entry)}</div>
          {@render status(entry)}
        </div>
      </li>
    {/each}
  </ul>
{/snippet}

<div class={page} data-work-journal>
  <WorkspaceHeader
    description="What the harnesses wrote, read live from this machine's files. Nothing here is stored."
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
        <section aria-label="Sources" class={provenance}>
          <p class={plainLine}>
            Read at <time datetime={journal.generatedAt}>{journalClock(journal.generatedAt, timeZone)}</time>, refreshed
            every {refreshSeconds} s while this page is visible. "Written" is the age of the last record in a
            transcript; it does not say whether a session is still at work.
          </p>
          <ul class={sourceList}>
            {#each journal.sources as source (source.key)}
              <li class={source.outcome === 'failed' ? sourceFailed : undefined} data-journal-source={source.key}>
                {journalSourceText(source)}
              </li>
            {/each}
          </ul>
          {#if journal.omittedEntries > 0}
            <p class={plainLine}>{journal.omittedEntries} more sessions are beyond the Journal’s bound.</p>
          {/if}
          {#if failure !== null}
            <p class={plainLine} role="status">The latest refresh failed: {failure} This is the previous read.</p>
          {/if}
        </section>

        <section aria-labelledby="journal-now-heading" class={section}>
          <h2 class={sectionHeading} id="journal-now-heading">Now <span class={count}>({writtenNow.length})</span></h2>
          {#if writtenNow.length === 0}
            <p class={empty}>Nothing was written in the last three minutes.</p>
          {:else}
            <ul class={cards}>
              {#each writtenNow as entry (entry.id)}
                <li>
                  <article aria-labelledby="journal-now-{entry.id}" class={card}>
                    <h3 class={title} id="journal-now-{entry.id}">{entry.title}</h3>
                    <p class={plainLine}>
                      <span class={written}>written {journalAge(entry.lastWriteAt, journal.generatedAt)}</span>
                    </p>
                    <div class={meta}>{@render facts(entry)}</div>
                    {@render status(entry)}
                    {#if entry.subAgents.length > 0}
                      <ul aria-label="Sub-agents written in the last three minutes" class={agents}>
                        {#each entry.subAgents as agent, index (index)}
                          <li>
                            {agent.description}{agent.agentType === null ? '' : ` · ${agent.agentType}`}
                            — written
                            {journalAge(agent.writtenAt, journal.generatedAt)}
                          </li>
                        {/each}
                      </ul>
                    {/if}
                  </article>
                </li>
              {/each}
            </ul>
          {/if}
        </section>

        {#each days as day (day.key)}
          <section aria-labelledby="journal-day-{day.key}" class={section}>
            <h2 class={sectionHeading} id="journal-day-{day.key}">
              {day.label} <span class={count}>({day.entries.length})</span>
            </h2>
            {@render logList(day.entries, journal.generatedAt)}
          </section>
        {/each}

        {#if journal.workers.length > 0}
          <details class={folded}>
            <summary>Workers launched by other sessions ({journal.workers.length})</summary>
            {@render logList(journal.workers, journal.generatedAt)}
          </details>
        {/if}
      </div>
    {/if}
  </div>
</div>
