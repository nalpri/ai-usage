<script lang="ts" module>
  import { css } from '@ai-usage/design-system/css';
  import type { WorkJournalEntryWire } from '@ai-usage/web-contract/work';

  const LAST_WRITE_WORDS: Readonly<Record<WorkJournalEntryWire['lastWriteSource'], string>> = {
    'app registry': 'the app’s registry, no transcript found',
    'last turn': 'the app’s last turn, no transcript found',
    'sub-agent transcript': 'a sub-agent’s transcript',
    transcript: 'its transcript',
  };

  const row = css({ borderBottom: '1px solid token(colors.line)', _last: { borderBottom: '0' }, minW: 0 });
  const summary = css({
    display: 'grid',
    gridTemplateColumns: {
      base: '52px 3px minmax(0, 1fr) 16px',
      md: '60px 3px minmax(0, 1fr) minmax(120px, 220px) 16px',
    },
    columnGap: '12px',
    px: { base: '12px', md: '16px' },
    py: '11px',
    cursor: 'pointer',
    listStyle: 'none',
    '&::-webkit-details-marker': { display: 'none' },
    _hover: { bg: 'surfaceMuted' },
    _focusVisible: { outline: '2px solid token(colors.accent)', outlineOffset: '-2px' },
  });
  const when = css({
    color: 'muted',
    fontSize: '12px',
    lineHeight: '20px',
    textStyle: 'numeric',
    whiteSpace: 'nowrap',
  });
  const age = css({ color: 'muted', fontSize: '12px', lineHeight: '20px', whiteSpace: 'nowrap' });
  const main = css({ display: 'grid', gap: '2px', minW: 0 });
  // A closed row keeps each line to one; the open row shows them whole.
  const title = css({
    color: 'ink',
    fontSize: '14px',
    fontWeight: 550,
    lineHeight: '20px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    'details[open] > summary &': { whiteSpace: 'normal', overflowWrap: 'anywhere' },
  });
  const line = css({
    color: 'muted',
    fontSize: '13px',
    lineHeight: '18px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    'details[open] > summary &': { whiteSpace: 'normal', overflowWrap: 'anywhere' },
  });
  const move = css({ color: 'ink' });
  const narrowMeta = css({
    display: { base: 'block', md: 'none' },
    color: 'muted',
    fontSize: '12px',
    lineHeight: '18px',
  });
  const aside = css({
    display: { base: 'none', md: 'grid' },
    gap: '2px',
    alignContent: 'start',
    justifyItems: 'end',
    minW: 0,
  });
  const project = css({
    color: 'ink',
    fontSize: '12px',
    lineHeight: '20px',
    maxW: 'full',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    'details[open] > summary &': { whiteSpace: 'normal', overflowWrap: 'anywhere' },
  });
  const quiet = css({ color: 'muted', fontSize: '12px', lineHeight: '18px' });
  const chevron = css({
    color: 'faint',
    fontSize: '12px',
    lineHeight: '20px',
    textAlign: 'center',
    _motionSafe: { transition: 'transform 120ms ease' },
    'details[open] > summary &': { transform: 'rotate(90deg)' },
  });
  const detail = css({
    display: 'grid',
    gap: '14px',
    pl: { base: '12px', md: '103px' },
    pr: { base: '12px', md: '16px' },
    pt: '2px',
    pb: '16px',
    minW: 0,
  });
  const facts = css({
    display: 'grid',
    gridTemplateColumns: { base: 'minmax(0, 1fr)', sm: '132px minmax(0, 1fr)' },
    gap: { base: '2px', sm: '6px 20px' },
    m: 0,
    fontSize: '13px',
    lineHeight: '20px',
    '& dt': { color: 'muted', mt: { base: '6px', sm: 0 } },
    '& dd': { m: 0, color: 'ink', overflowWrap: 'anywhere', minW: 0 },
  });
  const inlineList = css({ display: 'flex', flexWrap: 'wrap', gap: '2px 14px', listStyle: 'none', p: 0, m: 0 });
  const stackList = css({ display: 'grid', gap: '2px', listStyle: 'none', p: 0, m: 0 });
  const link = css({
    color: 'accent',
    textDecoration: 'underline',
    _focusVisible: { outline: '2px solid token(colors.accent)', outlineOffset: '2px' },
  });
  const path = css({ fontFamily: 'mono', fontSize: '12px' });
  const marked = css({ display: 'inline-flex', alignItems: 'center', gap: '6px' });
  const resumeBlock = css({ display: 'grid', gap: '8px', minW: 0 });
  const command = css({
    display: 'block',
    p: '10px 12px',
    borderRadius: 'sm',
    bg: 'surfaceMuted',
    color: 'ink',
    fontFamily: 'mono',
    fontSize: '12px',
    lineHeight: '18px',
    overflowWrap: 'anywhere',
    whiteSpace: 'pre-wrap',
    userSelect: 'all',
  });
  const actions = css({ display: 'flex', flexWrap: 'wrap', gap: '8px' });
  const visuallyHidden = css({ srOnly: true });
</script>

<script lang="ts">
  import { ProviderMark } from '@ai-usage/design-system/svelte';
  import { createQuery } from '@tanstack/svelte-query';
  import { browser } from '$app/env';
  import { workJournalSessionQueryOptions } from '../../../query/options/work-journal';
  import type { WorkJournalClient } from '../../../rpc/work-journal-client';
  import { workButton } from '../work-styles';
  import JournalSessionCard from './journal-session-card.svelte';
  import { sessionCardCoversPullRequests } from './journal-session-model';
  import ProjectSwatch from './project-swatch.svelte';
  import {
    journalClock,
    journalDateTime,
    journalNowAge,
    journalPullRequestKey,
    journalPullRequestWords,
  } from './work-journal-model';

  /**
   * One session of the Journal: a row that says when, what and for which project, and opens in place
   * on what the session left (status, pull requests, directory), on what the report holds about it
   * (its card, read while the row is open) and on the command that takes it up again.
   */
  let {
    client,
    colourSlot,
    entry,
    generatedAt,
    onCopy,
    timeZone,
    when: whenShown,
  }: {
    client: Pick<WorkJournalClient, 'session'>;
    colourSlot: number | null;
    entry: WorkJournalEntryWire;
    generatedAt: string;
    onCopy: (text: string, what: string) => void;
    timeZone: string;
    /** `age` for a session written inside the Now window, `clock` for a dated one. */
    when: 'age' | 'clock';
  } = $props();

  let open = $state(false);
  let details = $state<HTMLDetailsElement>();
  // A row the reader opened before the page hydrated is already open and its toggle event is gone:
  // the element is read once when it mounts, then the event keeps the state.
  $effect(() => {
    if (details?.open) {
      open = true;
    }
  });
  const cliSessionId = $derived(entry.resume?.cliSessionId ?? null);
  // The card is a store read: asked only while the row is open, and only for a known CLI session.
  const session = createQuery(() =>
    workJournalSessionQueryOptions(client, cliSessionId ?? '', {
      browser,
      enabled: open && cliSessionId !== null,
    }),
  );
  // The card's pull requests carry their observed state: once it lists every one the registry names, the
  // registry's bare list is redundant. Until then both show, so a pull request newer than the report stays in sight.
  const cardListsPullRequests = $derived(
    session.data !== undefined && sessionCardCoversPullRequests(session.data, entry.pullRequests),
  );

  const pullRequestWords = $derived(journalPullRequestWords(entry));
  const surface = $derived(entry.surface === 'desktop' ? 'Claude Desktop' : 'Claude terminal');
  const subAgentLine = $derived.by(() => {
    if (whenShown !== 'age' || entry.subAgents.length === 0) {
      return null;
    }
    const noun = entry.subAgents.length === 1 ? 'sub-agent' : 'sub-agents';
    const names = entry.subAgents.map((agent) => agent.description).join(', ');
    return `${entry.subAgents.length} ${noun} wrote in the last 3 min: ${names}`;
  });
</script>

{#snippet pullRequest(
  item: WorkJournalEntryWire['pullRequests']['open'][number],
  state: string,
)}
  {#if item.url === null}
    #{item.number} {state}
  {:else}
    <a class={link} href={item.url} rel="noreferrer" target="_blank"
      >#{item.number}<span class={visuallyHidden}>{' '}(pull request, opens in a new tab)</span></a
    >
    {state}
  {/if}
{/snippet}

<li class={row} data-journal-entry={entry.id}>
  <details
    ontoggle={(event) => {
      open = event.currentTarget.open;
    }}
    bind:this={details}
  >
    <summary class={summary}>
      {#if whenShown === 'age'}
        <span class={age}>{journalNowAge(entry.lastWriteAt, generatedAt)}</span>
      {:else}
        <time class={when} datetime={entry.lastWriteAt}>{journalClock(entry.lastWriteAt, timeZone)}</time>
      {/if}
      <ProjectSwatch {colourSlot} shape="spine" />
      <span class={main}>
        <span class={title}>{entry.title}</span>
        {#if entry.status?.kind === 'your-move'}
          <span class="{line} {move}" data-journal-your-move><strong>Your move:</strong> {entry.status.text}</span>
        {:else if entry.status?.kind === 'detail'}
          <span class={line}>{entry.status.text}</span>
        {/if}
        {#if subAgentLine !== null}
          <span class={line}>{subAgentLine}</span>
        {/if}
        <span class={narrowMeta}
          >{entry.project ?? 'No project'}{pullRequestWords === null ? '' : `, ${pullRequestWords}`}</span
        >
      </span>
      <span class={aside}>
        <span class={project}>{entry.project ?? 'No project'}</span>
        {#if pullRequestWords !== null}
          <span class={quiet}>{pullRequestWords}</span>
        {/if}
      </span>
      <span aria-hidden="true" class={chevron}>›</span>
    </summary>

    <div class={detail}>
      <dl class={facts}>
        {#if pullRequestWords !== null && !cardListsPullRequests}
          <dt>Pull requests</dt>
          <dd>
            <ul class={inlineList}>
              {#each entry.pullRequests.open as item, index (journalPullRequestKey(item, index))}
                <li>{@render pullRequest(item, 'open')}</li>
              {/each}
              {#each entry.pullRequests.merged as item, index (journalPullRequestKey(item, index))}
                <li>{@render pullRequest(item, 'merged')}</li>
              {/each}
              {#if entry.pullRequests.other > 0}
                <li>{entry.pullRequests.other} closed</li>
              {/if}
            </ul>
          </dd>
        {/if}
        {#if entry.subAgents.length > 0}
          <dt>Sub-agents</dt>
          <dd>
            <ul aria-label="Sub-agents with a record in the last three minutes" class={stackList}>
              {#each entry.subAgents as agent, index (index)}
                <li>{agent.description}{agent.agentType === null ? '' : ` (${agent.agentType})`}</li>
              {/each}
            </ul>
          </dd>
        {/if}
        {#if entry.resume?.directory != null}
          <dt>Directory</dt>
          <dd class={path}>{entry.resume.directory}</dd>
        {/if}
        <dt>Last record</dt>
        <dd>
          <time datetime={entry.lastWriteAt}>{journalDateTime(entry.lastWriteAt, timeZone)}</time>, read from
          {LAST_WRITE_WORDS[entry.lastWriteSource]}
        </dd>
        <dt>Session</dt>
        <dd>
          <span class={marked}><ProviderMark name="claude" size={12} />{surface}</span>
        </dd>
      </dl>

      {#if open && cliSessionId !== null}
        <JournalSessionCard
          card={session.data}
          failure={session.data === undefined && session.error !== null ? session.error.message : null}
          onRetry={() => {
            session.refetch();
          }}
          retrying={session.isFetching}
          {timeZone}
        />
      {/if}

      {#if entry.resume === null}
        <p class={quiet}>No CLI session is known for this session, so there is no command to resume it.</p>
      {:else}
        {@const resume = entry.resume}
        <div class={resumeBlock}>
          <code class={command}>{resume.command}</code>
          <div class={actions}>
            <button class={workButton} onclick={() => onCopy(resume.command, 'Resume command')} type="button">
              Copy resume command
            </button>
            {#if resume.directory !== null}
              {@const directory = resume.directory}
              <button class={workButton} onclick={() => onCopy(directory, 'Directory')} type="button">
                Copy directory
              </button>
            {/if}
          </div>
        </div>
      {/if}
    </div>
  </details>
</li>
