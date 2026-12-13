<script lang="ts">
  import { css, cx } from '@ai-usage/design-system/css';
  import {
    HarnessBadge,
    panel,
    panelHeader,
    panelSub,
    panelTitle,
    recordCard,
    recordLabel,
    recordSub,
    recordsGrid,
    recordsGridTriple,
    recordValue,
    topList,
    topMoney,
    topRank,
    topRow,
    topTitle,
  } from '@ai-usage/design-system/svelte';
  import type { FocusedOverviewRecords, FocusedOverviewSessionItem } from '@ai-usage/report-core/focused-report-query';
  import { fmtCount, fmtDateOnly, fmtDuration, fmtNum } from '../../../foundation/presentation/format';
  import {
    apiValueMarkerFacts,
    apiValuePresentation,
    sessionsWithoutTokenCountersLabel,
  } from '../../../foundation/presentation/report-value';
  import { sessionDurationSemantics } from '../../../foundation/session/session-analysis-model';
  import { activityValue } from './view-model';

  const recordActionLabel = css({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '8px',
  });
  const disclosureIcon = css({
    color: 'accent',
    fontSize: '15px',
    fontWeight: 700,
    lineHeight: 1,
  });
  const srOnly = css({ srOnly: true });
  const sessionContext = css({
    display: 'block',
    color: 'muted',
    fontSize: '12px',
    fontWeight: 500,
    lineHeight: 1.6,
    mt: '4px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  });
  /**
   * The row's title cell. Only the name and its context line sit in the two-line clamp of `topTitle`; the campaign
   * line stays outside it, so its count and its sessions without token counters (ADR 0118) are never cut off.
   */
  const topTitleCell = css({ display: 'grid', minW: 0 });
  /** The Top session card's line for sessions without token counters: `recordSub`'s look without its two-line clamp. */
  const recordMention = css({ color: 'muted', fontSize: '12px', overflowWrap: 'anywhere' });
  const campaignContext = css({
    display: 'block',
    color: 'muted',
    fontSize: '12px',
    fontWeight: 500,
    lineHeight: 1.5,
    overflowWrap: 'anywhere',
  });

  const unchangedItem = (item: FocusedOverviewSessionItem): FocusedOverviewSessionItem => item;
  let {
    onSelectDay = () => undefined,
    onSelectSession = () => undefined,
    presentSessionItem = unchangedItem,
    records,
    topSessions,
  }: {
    onSelectDay?: (date: string) => void;
    onSelectSession?: (item: FocusedOverviewSessionItem) => void;
    presentSessionItem?: (item: FocusedOverviewSessionItem) => FocusedOverviewSessionItem;
    records: FocusedOverviewRecords | null;
    topSessions: readonly FocusedOverviewSessionItem[];
  } = $props();
  const presentedRecords = $derived(
    records
      ? {
          ...records,
          longest: records.longest ? presentSessionItem(records.longest) : null,
          topCost: records.topCost ? presentSessionItem(records.topCost) : null,
        }
      : null,
  );
  // "Longest session" is a recorded duration whose meaning differs per harness, and
  // a campaign's is the root session's alone (plan 052). The card names which.
  const longestSemantics = $derived(
    presentedRecords?.longest
      ? sessionDurationSemantics(
          presentedRecords.longest.row.source?.harnessKey,
          presentedRecords.longest.kind === 'campaign' && presentedRecords.longest.sessionCount > 1,
        )
      : null,
  );
  // A marker cannot sit inside these buttons, so a non-exact value's explanation joins the button's
  // hidden text; the visible ≥ or — keeps signalling it and the drawer the button opens repeats it.
  const valueExplanation = (item: FocusedOverviewSessionItem): string =>
    apiValueMarkerFacts(item)
      .map(({ description, label }) => `${label}: ${description} `)
      .join('');
  // Sessions without token counters are named in words inside the button, so they join its accessible name (ADR 0118).
  const missingCounters = (item: FocusedOverviewSessionItem): string | null =>
    sessionsWithoutTokenCountersLabel(item.unmeasuredSessions, item.sessionCount);
  const campaignLine = (item: FocusedOverviewSessionItem): string => {
    const line = `Campaign · ${fmtCount(item.sessionCount, 'session')}`;
    const missing = missingCounters(item);
    return missing === null ? line : `${line} · ${missing}`;
  };
  const presentedTopSessions = $derived(topSessions.map(presentSessionItem));
  const topCostRepeatsFirstSession = $derived.by((): boolean => {
    const topCost = presentedRecords?.topCost;
    const firstSession = presentedTopSessions[0];
    return Boolean(
      topCost && firstSession && topCost.kind === firstSession.kind && topCost.row.rowId === firstSession.row.rowId,
    );
  });
  const recordCount = $derived(
    presentedRecords
      ? [
          presentedRecords.topCost !== null && !topCostRepeatsFirstSession,
          presentedRecords.longest !== null,
          presentedRecords.busiest !== null,
          presentedRecords.streak > 0 && presentedRecords.streakEnd !== null,
        ].filter(Boolean).length
      : 0,
  );
</script>

{#if presentedRecords}
  <div class={recordCount === 3 ? recordsGridTriple : recordsGrid} data-record-count={recordCount} data-records-grid>
    {#if presentedRecords.topCost !== null && !topCostRepeatsFirstSession}
      <button class={recordCard} onclick={() => onSelectSession(presentedRecords.topCost!)} type="button">
        <span class={srOnly}
          >Open details for top session {presentedRecords.topCost.label}.
          {valueExplanation(presentedRecords.topCost)}</span
        >
        <span class={cx(recordLabel, recordActionLabel)}
          >Top session <span aria-hidden="true" class={disclosureIcon}>→</span></span
        >
        <span class={recordValue}>{apiValuePresentation(presentedRecords.topCost).label}</span>
        <span class={recordSub}>{presentedRecords.topCost.label}</span>
        {#if missingCounters(presentedRecords.topCost)}
          <span class={recordMention} data-record-mention>{missingCounters(presentedRecords.topCost)}</span>
        {/if}
      </button>
    {/if}
    {#if presentedRecords.longest !== null}
      <button class={recordCard} onclick={() => onSelectSession(presentedRecords.longest!)} type="button">
        <span class={srOnly}
          >Open details for longest session {presentedRecords.longest.label} ({longestSemantics?.metricLabel}).
        </span>
        <span class={cx(recordLabel, recordActionLabel)}
          >Longest session <span aria-hidden="true" class={disclosureIcon}>→</span></span
        >
        <span class={recordValue}>{fmtDuration(presentedRecords.longest.durationMs)}</span>
        <span class={recordSub} data-longest-session-semantic title={longestSemantics?.metricHint}
          >{presentedRecords.longest.label}
          · {longestSemantics?.metricLabel}</span
        >
      </button>
    {/if}
    {#if presentedRecords.busiest !== null}
      {@const busiest = activityValue(presentedRecords.busiest)}
      <button class={recordCard} onclick={() => onSelectDay(presentedRecords.busiest!.date)} type="button">
        <span class={srOnly}>Open activity for {fmtDateOnly(presentedRecords.busiest.date)}. </span>
        <span class={cx(recordLabel, recordActionLabel)}
          >Busiest day <span aria-hidden="true" class={disclosureIcon}>→</span></span
        >
        <span class={recordValue}>{busiest.label}</span>
        <span class={recordSub}
          >{fmtDateOnly(presentedRecords.busiest.date)}
          · {fmtCount(presentedRecords.busiest.sessions, 'session')}</span
        >
        {#if busiest.mention}
          <span class={recordMention} data-record-mention>{busiest.mention}</span>
        {/if}
      </button>
    {/if}
    {#if presentedRecords.streak > 0 && presentedRecords.streakEnd !== null}
      <button class={recordCard} onclick={() => onSelectDay(presentedRecords.streakEnd!)} type="button">
        <span class={srOnly}>Open activity for streak ending {fmtDateOnly(presentedRecords.streakEnd)}. </span>
        <span class={cx(recordLabel, recordActionLabel)}
          >Streak <span aria-hidden="true" class={disclosureIcon}>→</span></span
        >
        <span class={recordValue}
          >{fmtNum(presentedRecords.streak)} {presentedRecords.streak === 1 ? 'day' : 'days'}</span
        >
        <span class={recordSub}>consecutive days with sessions, ending {fmtDateOnly(presentedRecords.streakEnd)}</span>
      </button>
    {/if}
  </div>
{/if}

{#if presentedTopSessions.length > 0}
  <section class={panel}>
    <header class={panelHeader}>
      <h3 class={panelTitle}>Top sessions</h3>
      <p class={panelSub}>
        The five highest estimated API-equivalent values for sessions or campaigns in range — click to inspect
      </p>
    </header>
    <div class={topList}>
      {#each presentedTopSessions as item, index (item.row.rowId)}
        <button class={topRow} onclick={() => onSelectSession(item)} type="button">
          <span class={srOnly}>Open details for {item.label}. {valueExplanation(item)}</span>
          <span class={topRank}>{index + 1}</span>
          <span class={topTitleCell}>
            <span class={topTitle}>
              {item.label}
              <span class={sessionContext}>{item.row.projectLabel} · {fmtDateOnly(item.row.date)}</span>
            </span>
            {#if item.kind === 'campaign'}
              <span class={campaignContext} data-campaign-line>{campaignLine(item)}</span>
            {/if}
          </span>
          <HarnessBadge name={item.harness} />
          <span class={topMoney}
            >{apiValuePresentation(item).label} <span aria-hidden="true" class={disclosureIcon}>→</span></span
          >
        </button>
      {/each}
    </div>
  </section>
{/if}
