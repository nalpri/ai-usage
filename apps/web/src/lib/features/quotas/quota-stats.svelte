<script lang="ts">
  import { css, cx } from '@ai-usage/design-system/css';
  import { fmtCount, fmtMeasuredDuration, fmtPct } from '../../foundation/presentation/format';
  import type { QuotaSeries } from '../report/provider-quota-history-model';
  import { instant, planName, shortDate } from './display';
  import { muted, row } from './styles';

  let { series }: { series: QuotaSeries } = $props();
  const metrics = css({
    display: 'grid',
    alignItems: 'center',
    gridTemplateColumns: { base: 'minmax(82px, 1.65fr) 1fr 1.15fr .7fr', md: 'minmax(195px, 2fr) 1fr 1fr 1fr 1fr' },
    gap: { base: '1', md: '4' },
    py: '2',
    textAlign: 'right',
  });
  const hideNarrow = css({ display: { base: 'none', md: 'inline' } });
  const entry = css({
    display: 'flex',
    gap: { base: '0', md: '2' },
    alignItems: { base: 'flex-start', md: 'baseline' },
    textAlign: 'left',
    flexDirection: { base: 'column', md: 'row' },
  });
  const sr = css({ srOnly: true });
  const value = css({ fontSize: 'title', fontWeight: 'semibold', color: 'ink' });
  const box = css({ display: 'grid', gap: '2', mt: '5' });
</script>
<div class={box}>
  <div aria-hidden="true" class={cx(metrics, muted)}>
    <span class={css({ textAlign: 'left' })}>Plan</span><span>Avg. unused</span><span>Scheduled</span><span>Early</span
    ><span class={hideNarrow}>At limit</span>
  </div>
  {#if series.statsFrom}
    <span class={muted} data-quota-stats-from={series.statsFrom}
      >Statistics start {shortDate(series.statsFrom)}. Older readings are kept once per hour, too sparse to measure
      resets or time at the limit.</span
    >
  {/if}
  {#each series.plans as plan}
    {@const stats = plan.stats}
    <details data-quota-plan={plan.plan ?? ''}>
      <summary
        class={cx(metrics, muted, css({ cursor: 'pointer', borderRadius: 'sm', _hover: { bg: 'surfaceMuted' } }))}
      >
        <span class={entry}
          ><strong class={value}>{planName(plan.plan)} <span aria-hidden="true" class={muted}>⌄</span></strong
          ><span>{shortDate(plan.from)} – {shortDate(plan.to)}</span></span
        >
        <strong class={value}
          ><span class={sr}>Average unused </span>{stats?.unused == null ? '—' : fmtPct(stats.unused)}</strong
        >
        <span class={value}><span class={sr}>Scheduled resets </span>{stats?.scheduled ?? '—'}</span>
        <span class={value}><span class={sr}>Early drops </span>{stats?.early ?? '—'}</span>
        <span class={cx(value, hideNarrow)}
          ><span class={sr}>At limit </span>{stats ? fmtMeasuredDuration(stats.fullMs) : '—'}</span
        >
      </summary>
      {#if stats}
        <div class={cx(muted, css({ display: 'grid', gap: '2', py: '2' }))}>
          <div class={row}>
            {#if stats.unused !== null}
              <strong>{((stats.unused * stats.scheduled) / 100).toFixed(2)} unused windows</strong>
            {/if}
            {fmtCount(stats.saturations, 'time')}
            at 100% · {fmtMeasuredDuration(stats.fullMs)} at limit · {stats.excluded} uncertain ·
            {fmtCount(stats.gaps, 'gap')}
          </div>
          <span>Unused quota is estimated at scheduled resets with readings within 15 minutes on both sides.</span>
          {#each stats.changes.filter((change) => change.kind === 'scheduled').reverse() as change}
            <div>
              {instant(change.before.resetAt ?? change.after.firstObservedAt)}
              · {fmtPct(100 - (change.before.usedPercent ?? 100))} left · read
              {fmtMeasuredDuration(Date.parse(change.before.resetAt ?? '') - Date.parse(change.before.lastObservedAt))}
              before reset
            </div>
          {/each}
        </div>
      {:else}
        <p class={cx(muted, css({ py: '2' }))}>No readings at full resolution for this plan.</p>
      {/if}
    </details>
  {/each}
</div>
