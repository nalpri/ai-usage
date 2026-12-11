<script lang="ts">
  import { css } from '@ai-usage/design-system/css';
  import type { WorkJournalSessionOutput, WorkJournalSessionPullRequestWire } from '@ai-usage/web-contract/work';
  import { fmtCount, fmtNum } from '../../../foundation/presentation/format';
  import { workButton } from '../work-styles';
  import {
    isSessionCardEmpty,
    sessionBranchSpan,
    sessionDetailHref,
    sessionPeerWords,
    sessionPullRequestFold,
    sessionPullRequestKey,
    sessionPullRequestNeedsAuthor,
    sessionPullRequestWords,
    sessionSpanWords,
    sessionVolumeWords,
  } from './journal-session-model';
  import { journalDateTime } from './work-journal-model';

  /**
   * What the usage store holds about one Journal session (ADR 0120): its volume, the branches it
   * recorded with their pull requests and the other sessions on them, and the sessions launched
   * from it. The entry reads it while it is open; the store is collected, so it can lag the Journal.
   */
  let {
    card,
    failure: failureMessage,
    onRetry,
    retrying,
    timeZone,
  }: {
    /** `undefined` while the first read is pending or after it failed. */
    card: WorkJournalSessionOutput | undefined;
    /** The message of a failed read with no card to show; `null` otherwise. */
    failure: string | null;
    onRetry: () => void;
    retrying: boolean;
    timeZone: string;
  } = $props();

  const facts = css({
    display: 'grid',
    gridTemplateColumns: { base: 'minmax(0, 1fr)', sm: '132px minmax(0, 1fr)' },
    gap: { base: '2px', sm: '10px 20px' },
    m: 0,
    fontSize: '13px',
    lineHeight: '20px',
    '& dt': { color: 'muted', mt: { base: '8px', sm: 0 } },
    '& dd': { m: 0, color: 'ink', overflowWrap: 'anywhere', minW: 0 },
  });
  const quiet = css({ m: 0, color: 'muted', fontSize: '12px', lineHeight: '18px' });
  const failure = css({ display: 'grid', gap: '8px', justifyItems: 'start' });
  const failureText = css({ m: 0, color: 'ink', fontSize: '13px' });
  const figure = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '2px 10px' });
  const value = css({ fontSize: '20px', lineHeight: '24px', fontWeight: 600, fontVariantNumeric: 'tabular-nums' });
  const muted = css({ color: 'muted' });
  const list = css({ display: 'grid', gap: '10px', listStyle: 'none', p: 0, m: 0 });
  const tight = css({ display: 'grid', gap: '2px', listStyle: 'none', p: 0, m: 0 });
  const branchRow = css({ display: 'grid', gap: '2px', minW: 0 });
  const branchHead = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '2px 10px' });
  const branchName = css({ fontWeight: 600 });
  const path = css({ fontFamily: 'mono', fontSize: '12px', color: 'muted' });
  const attention = css({ fontWeight: 600 });
  const link = css({
    color: 'accent',
    textDecoration: 'underline',
    _focusVisible: { outline: '2px solid token(colors.accent)', outlineOffset: '2px' },
  });
  const folded = css({
    '& > summary': {
      cursor: 'pointer',
      color: 'muted',
      width: 'fit-content',
      _focusVisible: { outline: '2px solid token(colors.accent)', outlineOffset: '2px' },
    },
    '&[open] > summary': { mb: '4px' },
  });
  const visuallyHidden = css({ srOnly: true });
</script>

{#snippet pullRequest(
  item: WorkJournalSessionPullRequestWire,
)}
  {#if item.url === null}
    #{item.number}
  {:else}
    <a class={link} href={item.url} rel="noreferrer" target="_blank"
      >#{item.number}<span class={visuallyHidden}>{' '}(pull request, opens in a new tab)</span></a
    >
  {/if}
  <span class={sessionPullRequestNeedsAuthor(item) ? attention : muted}>{sessionPullRequestWords(item)}</span>
  {#if item.title !== null && item.title !== ''}
    <span class={muted}>{item.title}</span>
  {/if}
{/snippet}

<section aria-label="What the report holds about this session" data-journal-session-card>
  {#if card === undefined && failureMessage !== null}
    <div class={failure}>
      <p class={failureText} role="alert">
        {failureMessage}
        This does not establish that the report holds nothing about the session.
      </p>
      <button aria-disabled={retrying} class={workButton} onclick={() => !retrying && onRetry()} type="button">
        Retry
      </button>
    </div>
  {:else if card === undefined}
    <p class={quiet} role="status">Reading the report…</p>
  {:else if isSessionCardEmpty(card)}
    <p class={quiet} data-journal-session-absent>
      The report holds nothing about this session yet. It is collected by the engine, so it can lag what the Journal
      reads live from disk.
    </p>
  {:else}
    <dl class={facts}>
      {#if card.report === null}
        <dt>Volume</dt>
        <dd class={muted} data-journal-session-absent>
          Not in the report yet: the engine has not collected this session’s usage.
        </dd>
      {:else}
        {@const report = card.report}
        {@const own = sessionVolumeWords(report.own)}
        {@const span = sessionSpanWords(report)}
        <dt>Volume</dt>
        <dd>
          <div class={figure}>
            <span class={value}>{own.output}</span>
            <span>output tokens</span>
          </div>
          <div class={muted}>{own.tokens}</div>
          {#if own.value !== null}
            <div>{own.value} at API prices, a measure of volume and not a bill</div>
          {/if}
          {#if own.valueNote !== null}
            <div class={muted}>{own.valueNote}</div>
          {/if}
          <div class={muted}>
            {fmtCount(report.own.calls, 'call')}{report.turns === null
              ? ''
              : `, ${fmtCount(report.turns, 'turn')}`}{span === null ? '' : `, over ${span}`}
          </div>
          <a class={link} href={sessionDetailHref(report.rowId)}>Open this session in the report</a>
        </dd>
        {#if report.subAgents.count > 0}
          {@const agents = sessionVolumeWords(report.subAgents.volume)}
          <dt>Sub-agents</dt>
          <dd>
            <div>
              {fmtNum(report.subAgents.count)}
              {report.subAgents.count === 1 ? 'sub-agent' : 'sub-agents'}, {agents.output} output tokens more{agents.value ===
              null
                ? ''
                : `, ${agents.value} at API prices`}
            </div>
            <div class={muted}>{agents.tokens}</div>
            {#if report.subAgents.measured < report.subAgents.count}
              <div class={muted}>Counted over the first {fmtNum(report.subAgents.measured)} sub-agents only.</div>
            {/if}
            {#if agents.valueNote !== null}
              <div class={muted}>{agents.valueNote}</div>
            {/if}
          </dd>
        {/if}
      {/if}

      {#if card.branches.length > 0}
        <dt>Branches</dt>
        <dd>
          {#if card.repository !== null}
            <div class={muted}>
              {fmtCount(card.branches.length + card.omittedBranches, 'branch', 'branches')}
              recorded in {card.repository}{card.branchesPartial ? '; the record is incomplete' : ''}
            </div>
          {/if}
          <ul class={list} data-journal-session-branches>
            {#each card.branches as branch (branch.name)}
              {@const seen = sessionBranchSpan(branch, timeZone)}
              {@const peers = sessionPeerWords(branch)}
              <li class={branchRow}>
                <div class={branchHead}>
                  <span class={branchName}>{branch.name}</span>
                  {#if seen !== null}
                    <span class={muted}>{seen}</span>
                  {/if}
                  {#if branch.shared}
                    <span class={muted}>shared branch</span>
                  {/if}
                </div>
                {#if branch.directory !== null}
                  <div class={path}>{branch.directory}</div>
                {/if}
                {#if branch.pullRequests.length > 0}
                  <ul class={tight}>
                    {#each branch.pullRequests as item (sessionPullRequestKey(item))}
                      <li>{@render pullRequest(item)}</li>
                    {/each}
                  </ul>
                {/if}
                {#if peers !== null}
                  <div class={muted}>{peers}</div>
                  <ul class={tight}>
                    {#each branch.peers as peer, index (index)}
                      <li>
                        {#if peer.rowId === null}
                          {peer.title ?? 'Untitled session'}
                        {:else}
                          <a class={link} href={sessionDetailHref(peer.rowId)}>{peer.title ?? 'Untitled session'}</a>
                        {/if}
                        <span class={muted}
                          >{peer.harness}{peer.startedAt === null
                            ? ''
                            : `, ${journalDateTime(peer.startedAt, timeZone)}`}</span
                        >
                      </li>
                    {/each}
                  </ul>
                {/if}
              </li>
            {/each}
          </ul>
          {#if card.omittedBranches > 0}
            <div class={muted}>{fmtCount(card.omittedBranches, 'older branch', 'older branches')} not listed.</div>
          {/if}
        </dd>
      {/if}

      {#if card.pullRequests.length > 0}
        {@const fold = sessionPullRequestFold(card.pullRequests)}
        <dt>Other pull requests</dt>
        <dd>
          {#if fold.shown.length > 0}
            <ul class={tight}>
              {#each fold.shown as item (sessionPullRequestKey(item))}
                <li>{@render pullRequest(item)}</li>
              {/each}
            </ul>
          {/if}
          {#if fold.foldedWords !== null}
            <details class={folded} data-journal-session-settled>
              <summary>{fold.foldedWords}</summary>
              <ul class={tight}>
                {#each fold.folded as item (sessionPullRequestKey(item))}
                  <li>{@render pullRequest(item)}</li>
                {/each}
              </ul>
            </details>
          {/if}
        </dd>
      {/if}

      {#if card.launchedFrom !== null}
        <dt>Launched from</dt>
        <dd>{card.launchedFrom.title ?? 'Untitled session'}</dd>
      {/if}

      {#if card.launchedCount > 0}
        <dt>Launched</dt>
        <dd>
          <div class={muted}>
            {fmtCount(card.launchedCount, 'session')}
            launched from this one{card.launched.length < card.launchedCount
              ? `, ${card.launched.length} listed:`
              : ':'}
          </div>
          <ul class={tight} data-journal-session-launched>
            {#each card.launched as launch, index (index)}
              <li>
                {launch.title ?? 'Untitled session'}
                {#if launch.createdAt !== null}
                  <span class={muted}>{journalDateTime(launch.createdAt, timeZone)}</span>
                {/if}
              </li>
            {/each}
          </ul>
        </dd>
      {/if}
    </dl>
    {#if card.desktopRefused > 0}
      <p class={quiet} data-journal-session-refused>
        {fmtCount(card.desktopRefused, 'Claude Desktop record')}
        of this session could not be read by this version: directories, pull requests or launched sessions may be
        missing above.
      </p>
    {/if}
    {#if card.reportGeneratedAt !== null}
      <p class={quiet}>
        From the report generated
        <time datetime={card.reportGeneratedAt}>{journalDateTime(card.reportGeneratedAt, timeZone)}</time>.
      </p>
    {/if}
  {/if}
</section>
