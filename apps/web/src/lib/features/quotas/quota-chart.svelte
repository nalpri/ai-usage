<script lang="ts">
  import { css, cx } from '@ai-usage/design-system/css';
  import { stableSeriesColor } from '@ai-usage/design-system/svelte';
  import { DAY_MS } from '../../foundation/date-range';
  import { fmtDate, fmtPct } from '../../foundation/presentation/format';
  import type { ProviderQuotaHistoryWindow, QuotaEvent, QuotaSeries } from '../report/provider-quota-history-model';
  import { instant, pct, planName, resetLabel, tickLabel } from './display';
  import { peakUsage } from './peaks';
  import { buildPlot, horizontal, readingAt, SCALE } from './plot';
  import { heading, muted, row, switcher, toggle, tone, warn } from './styles';

  let {
    series,
    now,
    events,
    selected,
    window,
    partial,
    cursor = $bindable(),
    onSelect,
  }: {
    series: QuotaSeries;
    now: Date;
    events: QuotaEvent[];
    selected: QuotaEvent | undefined;
    window: ProviderQuotaHistoryWindow;
    partial: boolean;
    cursor: number | null;
    onSelect: (at: string) => void;
  } = $props();
  const start = $derived(Date.parse(window.from));
  const duration = $derived(Date.parse(window.to) - start);
  const deadline = $derived(resetLabel(series, now));
  const plot = $derived(buildPlot(series.points, window, partial));
  const peaks = $derived(peakUsage(plot.rows, window));
  const allowPeaks = $derived(duration > DAY_MS * 2);
  let mode = $state<'curve' | 'peak'>();
  const bars = $derived(allowPeaks && (mode ? mode === 'peak' : duration > 8 * DAY_MS));
  const slots = $derived(peaks.periods);
  const peakWidth = $derived(SCALE / slots.length);
  const position = (iso: string) => horizontal(iso, window) / SCALE;
  const focus = $derived(selected ? Date.parse(selected.at) : null);
  const focusIndex = $derived(slots.findIndex((item) => focus !== null && item.from <= focus && focus <= item.to));
  const inspected = $derived.by(() => {
    const at = cursor;
    if (at !== null) {
      return slots.find((item) => item.from <= at && at <= item.to);
    }
  });
  const hint = $derived.by(() => {
    if (cursor === null) {
      return '';
    }
    const at = new Date(cursor).toISOString();
    if (!bars) {
      const point = readingAt(plot.rows, cursor, partial);
      return [instant(at), point ? pct(point.usedPercent) : 'No reading', point?.plan ? planName(point.plan) : null]
        .filter(Boolean)
        .join(' · ');
    }
    if (!inspected) {
      return '';
    }
    const day = tickLabel(inspected.from, DAY_MS * 2);
    const high = inspected.top?.usedPercent;
    if (high == null) {
      return `${day} · No reading`;
    }
    const range = inspected.low === high ? pct(high) : `${pct(inspected.low)} – ${pct(high)}`;
    const plans = [...inspected.plans].map(planName).join(' / ');
    return [day, range, plans].join(' · ');
  });
  const slotAt = (ratio: number) => slots[Math.min(slots.length - 1, Math.floor(ratio * slots.length))];
  function inspect(event: PointerEvent) {
    if (!(event.currentTarget instanceof HTMLElement)) {
      return;
    }
    const box = event.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width));
    cursor = bars ? (slotAt(ratio)?.from ?? null) : Math.round(start + duration * ratio);
  }
  function nearest(event: MouseEvent) {
    if (!(event.currentTarget instanceof HTMLElement)) {
      return;
    }
    const box = event.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width));
    const period = slotAt(x);
    const near = events.find((item) => {
      if (bars) {
        return period && Date.parse(item.at) >= period.from && Date.parse(item.at) <= period.to;
      }
      return Math.abs(position(item.at) - x) * box.width < 12;
    });
    if (near) {
      onSelect(near.at);
    }
  }
  const limit = $derived(bars ? slots.length - 1 : 1440);
  function changePosition(value: number) {
    cursor = bars ? (slots[value]?.from ?? null) : Math.round(start + (duration * value) / limit);
  }
  const last = $derived(Math.min(start + duration, Date.parse(series.last.lastObservedAt)));
  const inputValue = $derived(
    bars
      ? slots.findIndex((item) => item.from <= (cursor ?? last) && item.to >= (cursor ?? last))
      : Math.round((((cursor ?? last) - start) / duration) * limit),
  );
  const marker = $derived(cursor ?? focus);
  const current = $derived(marker === null ? null : readingAt(plot.rows, marker, partial));
  const ticks = $derived(duration > 450 * DAY_MS ? 4 : 6);
  const canvas = css({
    position: 'relative',
    height: { base: '150px', md: '190px' },
    minW: 0,
    _focusWithin: { outline: '2px solid token(colors.accent)', outlineOffset: '4px' },
  });
  const input = css({ position: 'absolute', inset: 0, w: 'full', h: 'full', opacity: 0, cursor: 'crosshair', m: 0 });
  const dot = css({
    position: 'absolute',
    w: '7px',
    h: '7px',
    bg: 'currentColor',
    borderRadius: 'full',
    transform: 'translate(-50%,-50%)',
    pointerEvents: 'none',
  });
  const axis = css({
    display: 'flex',
    justifyContent: 'space-between',
    fontSize: 'label',
    color: 'muted',
    '& > span:nth-child(even)': { display: { base: 'none', md: 'inline' } },
  });
  const label = css({
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',
    color: 'muted',
    fontSize: 'label',
    textAlign: 'right',
    my: '-2',
  });
</script>
<article data-quota-series={series.windowId} style:--quota-color={stableSeriesColor(series.last.providerKey)}>
  <div class={heading}>
    <div class={row}>
      {#if series.currentPercent !== null}
        <strong class={cx(tone(series.last.providerKey), css({ fontSize: 'section' }))}
          >{pct(series.currentPercent)}
          used</strong
        >
        <span class={muted}>{fmtPct(100 - series.currentPercent)} left</span>
        {#if deadline}
          <strong>{deadline.label}</strong><span class={muted}>{deadline.countdown}</span>
        {:else}
          <span class={muted}>Next reset unknown</span>
        {/if}
      {:else}
        <span class={muted}>Last seen {pct(series.last.usedPercent)} · {fmtDate(series.last.lastObservedAt)}</span>
      {/if}
    </div>
    {#if allowPeaks}
      <div class={switcher}>
        <button
          aria-pressed={bars}
          class={toggle}
          onclick={() => {
            mode = 'peak';
            cursor = null;
          }}
          type="button"
        >
          Peak by {peaks.unit}
        </button>
        <button
          aria-pressed={!bars}
          class={toggle}
          onclick={() => {
            mode = 'curve';
            cursor = null;
          }}
          type="button"
        >
          Readings
        </button>
      </div>
    {/if}
  </div>
  {#if !plot.runs.length}
    <p class={muted}>No measured usage in this period.</p>
  {:else}
    <div
      class={css({ display: 'grid', gridTemplateColumns: 'auto minmax(0,1fr)', columnGap: '3', rowGap: '3', pt: '1' })}
    >
      <div></div>
      <div class={cx(muted, css({ minH: '6' }))}>
        {#if cursor !== null}
          {hint}
        {:else if bars}
          {slots.filter((item) => item.top).length}
          / {slots.length} {peaks.unit}s observed
        {:else if plot.gaps.length}
          Blank spaces · No readings
        {/if}
      </div>
      <div aria-hidden="true" class={label}><span>100%</span><span>50%</span><span>0%</span></div>
      <div class={cx(canvas, tone(series.last.providerKey))}>
        <svg
          aria-hidden="true"
          data-chart-mode={bars ? 'peak' : 'readings'}
          data-quota-chart
          height="100%"
          overflow="visible"
          preserveAspectRatio="none"
          viewBox="0 0 1000 100"
          width="100%"
        >
          {#each [0, 50, 100] as y}
            <line
              class={muted}
              opacity="0.2"
              stroke="currentColor"
              vector-effect="non-scaling-stroke"
              x1="0"
              x2="1000"
              y1={y}
              y2={y}
            ></line>
          {/each}
          {#if bars}
            {#each slots as item, i}
              {#if item.top && item.top.usedPercent !== null}
                {@const h = Math.max(1.5, item.top.usedPercent)}
                <rect
                  fill="currentColor"
                  height={h}
                  opacity={item === inspected || (!inspected && i === focusIndex) ? 1 : 0.66}
                  rx={Math.min(1.8, peakWidth * 0.15)}
                  width={peakWidth * 0.76}
                  x={(i + 0.12) * peakWidth}
                  y={100 - h}
                ></rect>
              {/if}
            {/each}
          {:else}
            {#each plot.runs as run}
              <path d={`${run.path} V 100 H ${run.from} Z`} fill="currentColor" fill-opacity="0.1"></path>
              <path
                d={run.path}
                fill="none"
                stroke="currentColor"
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="2.5"
                vector-effect="non-scaling-stroke"
              ></path>
            {/each}
          {/if}
        </svg>
        {#if !bars}
          {#each plot.runs as run}
            {#if run.from === run.to}
              <span class={dot} style:left={`${run.to / 10}%`} style:top={`${run.level}%`}></span>
            {/if}
          {/each}
          {#if marker !== null && current?.usedPercent != null}
            <span
              class={cx(dot, cursor === null ? warn : undefined)}
              style:left={`${(100 * (marker - start)) / duration}%`}
              style:top={`${100 - current.usedPercent}%`}
            ></span>
          {/if}
        {/if}
        <input
          aria-label={`Inspect ${series.label} usage`}
          aria-valuetext={hint || instant(new Date(last).toISOString())}
          class={input}
          max={limit}
          min="0"
          onblur={() => (cursor = null)}
          onclick={nearest}
          onfocus={() => (cursor = last)}
          oninput={(e) => changePosition(e.currentTarget.valueAsNumber)}
          onpointerleave={() => (cursor = null)}
          onpointermove={inspect}
          step="1"
          type="range"
          value={inputValue}
        >
      </div>
      <div></div>
      <div class={axis}>
        {#each Array.from({ length: ticks + 1 }, (_, i) => i) as i}
          <span>{tickLabel(start + (duration * i) / ticks, duration)}</span>
        {/each}
      </div>
    </div>
  {/if}
</article>
