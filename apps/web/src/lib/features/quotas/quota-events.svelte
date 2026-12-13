<script lang="ts">
  import { css, cx } from '@ai-usage/design-system/css';
  import type { ResetTimeline } from '@ai-usage/web-contract/report';
  import { fmtDate, fmtPct } from '../../foundation/presentation/format';
  import { button } from '../report/breakdown/styles';
  import type { QuotaEvent } from '../report/provider-quota-history-model';
  import { changeLabel, instant, pct } from './display';
  import { link, muted, row, warn } from './styles';

  let {
    canAnalyse,
    events,
    selected,
    onSelect,
    timeline,
  }: {
    canAnalyse: boolean;
    events: QuotaEvent[];
    selected: QuotaEvent | undefined;
    onSelect: (at: string) => void;
    timeline: ResetTimeline | undefined;
  } = $props();
  const index = $derived(events.findIndex((item) => item.at === selected?.at));
  const inline = css({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '3', minW: 0 });
  const disclosures = css({ cursor: 'pointer', w: 'fit-content' });
</script>
{#snippet announcement(
  entry: ResetTimeline['events'][number],
)}
  <div class={cx(row, muted)}>
    {instant(entry.announcedAt)}
    · {entry.kind === 'banked' ? 'Saved reset announcement' : 'Public reset announcement'}
    {#if entry.url}
      <a class={link} href={entry.url} rel="noreferrer" target="_blank">View post</a>
    {/if}
  </div>
{/snippet}
{#if (canAnalyse && selected) || timeline}
  <section aria-label="Reset history" class={css({ display: 'grid', gap: '2' })}>
    {#if canAnalyse && selected}
      <div class={inline}>
        <strong>Resets</strong>
        {#if events.length > 1}
          <div class={css({ display: 'inline-flex', alignItems: 'center', gap: '2' })}>
            <button
              aria-label="Earlier reset"
              class={button}
              disabled={index >= events.length - 1}
              onclick={() => onSelect(events[index + 1]!.at)}
              type="button"
            >
              ←
            </button>
            <span class={muted}>{events.length - index} / {events.length}</span>
            <button
              aria-label="Later reset"
              class={button}
              disabled={index <= 0}
              onclick={() => onSelect(events[index - 1]!.at)}
              type="button"
            >
              →
            </button>
          </div>
        {/if}
        <span>{instant(selected.at)}</span>
        <div aria-live="polite" class={inline}>
          <strong class={selected.changes.some((item) => item.change.kind === 'early') ? warn : muted}
            >{changeLabel(selected)}</strong
          >
          {#each selected.changes as { change, label }}
            <strong
              >{#if selected.changes.length > 1}
                {label}
                ·
              {/if}
              {pct(change.before.usedPercent)}
              → {pct(change.after.usedPercent)}</strong
            >
            {#if change.gap}
              <span class={muted}
                >Between {instant(change.before.lastObservedAt)} and {instant(change.after.firstObservedAt)}</span
              >
            {/if}
          {/each}
        </div>
        {#each selected.announcements as item (item.id)}
          {#if item.url}
            <a class={link} href={item.url} rel="noreferrer" target="_blank">Announcement ↗</a>
          {:else}
            <span class={muted}>Announcement in interval</span>
          {/if}
        {/each}
      </div>
      {#key selected.at}
        <details class={muted}>
          <summary class={disclosures}>Reset details</summary>
          {#each selected.changes as { change, label }}
            <p>
              {label}
              · Last reading {fmtDate(change.before.lastObservedAt)} · Previous deadline
              {change.before.resetAt ? fmtDate(change.before.resetAt) : 'unknown'}
              · {change.recovered} percentage points recovered
            </p>
            {#if change.usedBeforeDeadline !== null}
              <p>At least {fmtPct(change.usedBeforeDeadline)} used before the original deadline.</p>
            {/if}
          {/each}
          {#each selected.announcements as item (item.id)}
            {@render announcement(item)}
          {/each}
          {#if selected.announcements.length}
            <p>Announced during this interval. Eligibility and cause are unconfirmed.</p>
          {/if}
        </details>
      {/key}
    {/if}
    {#if timeline}
      <div class={cx(inline, muted)}>
        <details>
          <summary class={disclosures}>Public announcements ({timeline.events.length})</summary>
          {#each timeline.events as item (item.id)}
            {@render announcement(item)}
          {:else}
            <span>No announcements in this period.</span>
          {/each}
        </details>
        <span
          >Data: <a class={link} href="https://codex-reset.com/" rel="noreferrer" target="_blank">codex-reset.com</a> ·
          {timeline.stale ? 'Cached' : 'Checked'} {fmtDate(timeline.checkedAt)}</span
        >
      </div>
    {/if}
  </section>
{/if}
