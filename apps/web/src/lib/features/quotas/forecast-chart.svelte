<script lang="ts">
  import { css, cx } from '@ai-usage/design-system/css';
  import { ProviderMark, stableSeriesColor } from '@ai-usage/design-system/svelte';
  import { isHarnessKey } from '@ai-usage/report-core/harness-metadata';
  import { DAY_MS } from '../../foundation/date-range';
  import { fmtMeasuredDuration } from '../../foundation/presentation/format';
  import type { ProviderQuotaHistoryWindow } from '../report/provider-quota-history-model';
  import { axisTicks, type ComparisonItem, type ComparisonLayout, chartLayout, valueAt } from './comparison';
  import { instant, pct, resetLabel } from './display';
  import { muted, row, tone, warn } from './styles';

  let {
    items,
    window,
    active,
    selectedAt,
    select,
  }: {
    items: ComparisonItem[];
    window: ProviderQuotaHistoryWindow;
    active: string;
    selectedAt: string;
    select: (item: ComparisonItem, at?: string) => void;
  } = $props();
  type Line = ComparisonLayout['lines'][number];
  const layout = $derived(chartLayout(items, window));
  const now = $derived(new Date(window.to));
  const name = (line: ComparisonItem) => {
    if (line.series.scope === 'model') {
      return `${line.label} · ${line.series.label}`;
    }
    return line.label;
  };
  const kinds = { early: 'Early drop', scheduled: 'Scheduled reset', uncertain: 'Uncertain reset' };
  const selectedChange = $derived(items[0]?.series.stats.changes.find((c) => c.after.firstObservedAt === selectedAt));
  const firstLimit = $derived(
    layout.lines
      .filter((l) => l.projection && l.projection.demand > 100)
      .sort((a, b) => a.projection!.hit! - b.projection!.hit!)[0],
  );
  const levels = $derived([0, 50, 100, 150, 200, 250].filter((value) => value <= layout.max));
  const top = (value: number) => `${100 - (100 * value) / layout.max}%`;
  const pos = (x: number) => `${x * 100}%`;
  const at = (ms: number) => instant(new Date(ms).toISOString());
  const split = $derived(pos(layout.split));
  const hasFuture = $derived(layout.split < 1);
  let width = $state(800);
  const ticks = $derived(axisTicks(layout, width));
  let cursor = $state<number | null>(null);
  const inspected = $derived(cursor === null ? null : layout.inspect(cursor));
  const readings = $derived(layout.lines.map((line) => (inspected === null ? null : valueAt(line, inspected))));
  const phase = $derived.by(() => {
    if (inspected === null || inspected > layout.now) {
      return 'Projected';
    }
    if (layout.lines.some((line) => line.projection && inspected! > line.projection.start)) {
      return 'Estimated values marked ≈';
    }
    return 'Observed';
  });
  function readout(i: number) {
    const value = readings[i];
    if (value == null) {
      return '—';
    }
    const p = layout.lines[i]?.projection;
    if (p && inspected !== null && inspected <= layout.now && inspected > p.start) {
      return `≈ ${pct(value)}`;
    }
    return pct(value);
  }
  const hint = $derived(
    inspected === null
      ? 'Now'
      : [at(inspected), phase, ...layout.lines.map((l, i) => `${name(l)} ${readout(i)}`)].join(' · '),
  );
  function inspect(event: PointerEvent) {
    if (event.currentTarget instanceof HTMLElement) {
      const box = event.currentTarget.getBoundingClientRect();
      cursor = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width));
    }
  }
  function showDeadline(line: Line) {
    if (!line.reset || width < 720 || (line.projection?.demand ?? 0) < layout.max * 0.32) {
      return false;
    }
    const x = layout.future(line.reset);
    return layout.lines.every(
      (other) => other === line || !other.reset || Math.abs(x - layout.future(other.reset)) * width > 145,
    );
  }
  function outlook(line: Line) {
    const p = line.projection;
    if (line.series.currentPercent === 100) {
      return 'At limit';
    }
    if (line.series.blocked) {
      return 'Blocked by provider';
    }
    if (!p) {
      return line.series.estimated ? 'Moving reset' : 'Insufficient data';
    }
    if (p.hit !== null && p.hit < p.end) {
      return `Limit ≈ ${at(p.hit)}`;
    }
    if (p.hit !== null) {
      return 'At limit on reset';
    }
    return `${pct(100 - p.demand)} left at reset`;
  }
  const chart = css({
    position: 'relative',
    mt: '8',
    ml: '44px',
    mr: '3',
    mb: '11',
    height: { base: '222px', md: 'clamp(210px, calc(100dvh - 568px), 294px)' },
    minW: 0,
    fontSize: 'label',
    isolation: 'isolate',
    color: 'muted',
  });
  const anchor = css({ position: 'absolute', transform: 'translate(-50%,-50%)', pointerEvents: 'none' });
  const dot = css({
    w: '9px',
    h: '9px',
    borderRadius: 'full',
    bg: 'currentColor',
    boxShadow: '0 0 0 2px token(colors.canvas)',
  });
  const pin = css({
    position: 'absolute',
    w: '1px',
    bottom: '0',
    bg: 'currentColor',
    opacity: 0.36,
    pointerEvents: 'none',
  });
  const hit = css({ w: '12px', h: '12px', borderRadius: 'full', bg: 'canvas', border: '3px solid currentColor' });
  const input = css({
    position: 'absolute',
    inset: 0,
    width: 'full',
    height: 'full',
    m: 0,
    opacity: 0,
    cursor: 'crosshair',
  });
  const mark = css({
    position: 'absolute',
    transform: 'translate(-50%,-50%)',
    display: 'grid',
    placeItems: 'center',
    w: '24px',
    h: '24px',
    '&[aria-pressed=true]': { outline: '2px solid currentColor', zIndex: 1 },
    cursor: 'pointer',
    borderRadius: 'full',
    _hover: { bg: 'surfaceMuted' },
    _focusVisible: { outline: '2px solid token(colors.accent)' },
  });
  const tag = css({
    position: 'absolute',
    whiteSpace: 'nowrap',
    top: '-28px',
    transform: 'translateX(-50%)',
    color: 'accent',
    fontWeight: 'semibold',
  });
  const summary = css({
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))',
    gap: '2',
  });
  const summaryButton = css({
    display: 'grid',
    minW: 0,
    cursor: 'pointer',
    textAlign: 'left',
    p: '2',
    gap: '1',
    borderRadius: 'sm',
    _hover: { bg: 'surfaceMuted' },
    '&[aria-pressed=true]': { bg: 'surfaceMuted' },
    _focusVisible: { outline: '2px solid token(colors.accent)' },
  });
  const compactRow = css({ display: 'flex', alignItems: 'center', gap: '2', flexWrap: 'wrap', fontSize: 'bodySm' });
  const number = css({ marginInlineStart: 'auto', fontSize: 'title', fontWeight: 'semibold' });
</script>

{#snippet clock()}
  <svg
    aria-hidden="true"
    fill="none"
    height="16"
    stroke="currentColor"
    stroke-linecap="round"
    stroke-width="1.7"
    viewBox="0 0 16 16"
    width="16"
  >
    <circle class={css({ fill: 'canvas' })} cx="8" cy="8" r="6.5"></circle>
    <path d="M8 4.5 V8 L10.5 9.5"></path>
  </svg>
{/snippet}
<article aria-label="Consumption through next reset" data-quota-series={active}>
  <div class={cx(row, muted, css({ minH: { base: '12', md: '6' } }))}>
    {#if inspected !== null}
      <span>{at(inspected)} · {phase}</span>
      {#each layout.lines as line, i (line.provider)}
        <strong class={tone(line.provider)} style:--quota-color={stableSeriesColor(line.provider)}
          >{name(line)} {readout(i)}</strong
        >
      {/each}
    {:else if selectedChange && items[0]}
      {@const current = items[0]}
      <strong class={tone(current.provider)} style:--quota-color={stableSeriesColor(current.provider)}
        >{name(current)}
        · {kinds[selectedChange.kind]}</strong
      >
      <strong class={css({ color: 'ink' })}
        >{pct(selectedChange.before.usedPercent)}
        → {pct(selectedChange.after.usedPercent)}</strong
      >
      <span>{instant(selectedChange.before.lastObservedAt)} – {instant(selectedChange.after.firstObservedAt)}</span>
      <button
        aria-label="Close reset preview"
        class={css({ cursor: 'pointer', fontSize: 'title', px: '2' })}
        onclick={() => select(current)}
        type="button"
      >
        ×
      </button>
    {:else}
      <span class={compactRow}
        ><svg aria-hidden="true" height="4" width="22">
          <path d="M0 2 H22" stroke="currentColor" stroke-width="2.5"></path>
        </svg
        >Used</span
      >
      {#if hasFuture}
        <span class={compactRow}
          ><svg aria-hidden="true" height="4" width="22">
            <path d="M0 2 H22" stroke="currentColor" stroke-dasharray="6 3" stroke-width="2.5"></path>
          </svg
          >Projected demand</span
        >
      {/if}
      <span class={compactRow}>{@render clock()}Reset</span>
      <span class={compactRow}><span aria-hidden="true" class={warn}>◆</span>Early drop</span>
    {/if}
  </div>
  <div class={chart} bind:clientWidth={width}>
    {#if hasFuture}
      <div
        class={css({ position: 'absolute', insetBlock: '0', right: '0', bg: 'chart.c3', opacity: 0.065 })}
        style:left={split}
      ></div>
    {/if}
    {#if layout.max > 100}
      <div
        class={css({ position: 'absolute', insetInline: '0', top: '0', bg: 'status.warn', opacity: 0.045 })}
        style:height={top(100)}
      ></div>
      {#if firstLimit?.projection?.hit && width > 830 && layout.max >= 150 && firstLimit.label.length < 25}
        {@const p = firstLimit.projection}
        <div
          class={css({
            position: 'absolute',
            top: '4',
            left: '4',
            display: 'grid',
            gap: '1',
            bg: 'canvas',
            px: '3',
            py: '2',
            borderRadius: 'sm',
          })}
        >
          <div
            class={cx(compactRow, tone(firstLimit.provider))}
            style:--quota-color={stableSeriesColor(firstLimit.provider)}
          >
            {#if isHarnessKey(firstLimit.provider)}
              <ProviderMark name={firstLimit.provider} size={16} />
            {/if}
            <strong
              >{firstLimit.label}{firstLimit.series.label === 'Weekly' ? '' : ` · ${firstLimit.series.label}`}</strong
            >
            <span class={warn}>Projected +{pct(p.demand - 100)} over quota</span>
          </div>
          <strong class={css({ fontSize: 'title', fontWeight: 'semibold', color: 'ink' })}
            >100% around {at(p.hit!)}</strong
          >
        </div>
      {:else}
        <span class={cx(warn, css({ position: 'absolute', left: '2', top: '1' }))}>Above quota</span>
      {/if}
    {/if}
    {#each levels as level}
      <div
        class={css({ position: 'absolute', insetInline: '0', h: '1px', bg: 'currentColor', zIndex: -1 })}
        style:opacity={level === 100 ? 0.45 : 0.16}
        style:top={top(level)}
      ></div>
      <span
        class={css({
          position: 'absolute',
          right: 'calc(100% + 10px)',
          whiteSpace: 'nowrap',
          transform: 'translateY(-50%)',
        })}
        style:top={top(level)}
        >{level}%</span
      >
    {/each}
    <div
      class={css({ position: 'absolute', top: '-4px', bottom: '0', width: '1px', bg: 'accent' })}
      style:left={split}
    ></div>
    <span class={tag} style:left={split} style:transform={hasFuture ? undefined : 'translateX(-100%)'}>Now</span>
    <svg
      aria-hidden="true"
      data-chart-mode="forecast"
      data-quota-chart
      height="100%"
      overflow="visible"
      preserveAspectRatio="none"
      viewBox={`0 ${100 - layout.max} 1000 ${layout.max}`}
      width="100%"
    >
      {#each layout.lines as line (line.provider)}
        {@const p = line.projection}
        <g
          class={tone(line.provider)}
          fill="none"
          stroke="currentColor"
          stroke-linecap="round"
          stroke-linejoin="round"
          stroke-width={line.series.windowId === active && line.series.key === items[0]?.series.key ? 2.8 : 2.1}
          style:--quota-color={stableSeriesColor(line.provider)}
        >
          <g transform={`scale(${layout.split},1)`}>
            {#each line.plot.runs as run}
              <path d={run.path} vector-effect="non-scaling-stroke"></path>
            {/each}
          </g>
          {#if p}
            <path
              d={layout
                .vertices(p)
                .map((v, i) => `${i ? 'L' : 'M'}${v.x * 1000} ${100 - v.value}`)
                .join(' ')}
              data-projection={line.provider}
              stroke-dasharray="6 6"
              vector-effect="non-scaling-stroke"
            ></path>
          {/if}
        </g>
      {/each}
    </svg>
    {#each layout.lines as line, i (line.provider)}
      {@const p = line.projection}
      <div class={tone(line.provider)} style:--quota-color={stableSeriesColor(line.provider)}>
        {#if line.series.last.usedPercent !== null}
          <span
            class={cx(anchor, dot)}
            style:left={pos(layout.past(line.series.last.lastObservedAt))}
            style:top={top(line.series.last.usedPercent)}
          ></span>
        {/if}
        {#if line.reset !== null}
          {@const x = pos(layout.future(line.reset))}
          {@const y = top(p ? Math.min(p.demand, layout.max) : 0)}
          <div class={pin} style:left={x} style:top={y}></div>
          <span class={anchor} style:left={x} style:top={y}>{@render clock()}</span>
          {#if showDeadline(line)}
            <span
              class={css({
                position: 'absolute',
                bottom: '3',
                bg: 'canvas',
                px: '1',
                py: '0.5',
                fontSize: 'label',
                borderRadius: 'sm',
                pointerEvents: 'none',
                whiteSpace: 'nowrap',
              })}
              style:left={x}
              style:transform={layout.future(line.reset) > 0.88 ? 'translateX(-100%)' : undefined}
              >{at(line.reset)}</span
            >
          {/if}
          {#if p &&
            width > 480 &&
            p.used !== 100 &&
            layout.lines.every(
              (other) =>
                !other.projection ||
                other === line ||
                Math.abs(layout.future(other.projection.end) - layout.future(p.end)) * width > 105 ||
                Math.abs(p.demand - other.projection.demand) > 0.12 * layout.max,
            )}
            <strong
              class={css({
                position: 'absolute',
                whiteSpace: 'nowrap',
                pointerEvents: 'none',
                bg: 'canvas',
                borderRadius: 'sm',
                px: '1',
                fontSize: 'bodySm',
              })}
              style:left={x}
              style:top={y}
              style:transform={layout.future(p.end) > 0.8
                ? 'translate(calc(-100% - 12px), -50%)'
                : 'translate(12px, -50%)'}
              >{p.demand > layout.max ? '↑ ' : ''}{pct(p.demand)}</strong
            >
          {/if}
        {/if}
        {#if p?.hit && p.demand > 100}
          <span class={cx(anchor, hit)} style:left={pos(layout.position(p.hit))} style:top={top(100)}></span>
        {/if}
        {#if cursor !== null && readings[i] != null && readings[i] <= layout.max}
          <span class={cx(anchor, dot)} style:left={pos(cursor)} style:top={top(readings[i])}></span>
        {/if}
      </div>
    {/each}
    {#if cursor !== null}
      <div class={pin} style:left={pos(cursor)} style:top="0"></div>
    {/if}
    <div
      class={css({
        position: 'absolute',
        inset: 0,
        _focusWithin: { outline: '2px solid token(colors.accent)', outlineOffset: '6px' },
      })}
    >
      <input
        aria-label="Inspect quota history and forecast"
        aria-valuetext={hint}
        class={input}
        max="1000"
        min="0"
        onblur={() => (cursor = null)}
        onfocus={() => (cursor = layout.split)}
        oninput={(e) => (cursor = e.currentTarget.valueAsNumber / 1000)}
        onpointerleave={() => (cursor = null)}
        onpointermove={inspect}
        step="1"
        type="range"
        value={Math.round((cursor ?? layout.split) * 1000)}
      >
    </div>
    {#each layout.lines as line (line.provider)}
      {#each line.series.stats.changes as change (change.after.firstObservedAt)}
        {@const when = change.after.firstObservedAt}
        {@const kind = kinds[change.kind]}
        {@const text = `${name(line)} · ${kind} · ${instant(change.before.lastObservedAt)} – ${instant(when)} · ${pct(change.before.usedPercent)} → ${pct(change.after.usedPercent)}`}
        <button
          aria-label={text}
          aria-pressed={line.series.key === items[0]?.series.key && selectedAt === when}
          class={cx(mark, tone(line.provider))}
          onclick={() => select(line, when)}
          title={text}
          type="button"
          style:--quota-color={stableSeriesColor(line.provider)}
          style:left={pos(layout.past(when))}
          style:top={top(change.after.usedPercent ?? 0)}
        >
          {#if change.kind === 'scheduled'}
            {@render clock()}
          {:else}
            <span
              class={cx(
                css({ bg: 'canvas', fontSize: 'title', lineHeight: 1, borderRadius: 'full' }),
                change.kind === 'early' && warn,
              )}
              >{change.kind === 'early' ? '◆' : '◇'}</span
            >
          {/if}
        </button>
      {/each}
    {/each}
    {#each ticks as tick (tick.x)}
      <span
        class={css({ position: 'absolute', top: 'calc(100% + 12px)', whiteSpace: 'nowrap' })}
        style:left={pos(tick.x)}
        style:transform={`translateX(${-50 * (1 + Number(tick.x === 1) - Number(tick.x === 0))}%)`}
        >{tick.text}</span
      >
    {/each}
  </div>
  <div class={summary}>
    {#each layout.lines.toSorted(
      (a, b) => (a.reset ?? Number.POSITIVE_INFINITY) - (b.reset ?? Number.POSITIVE_INFINITY),
    ) as line (line.provider)}
      {@const p = line.projection}
      {@const deadline = resetLabel(line.series, now)}
      <button
        aria-pressed={line.series.key === items[0]?.series.key}
        class={cx(summaryButton, tone(line.provider))}
        data-forecast-summary={line.provider}
        onclick={() => select(line)}
        type="button"
        style:--quota-color={stableSeriesColor(line.provider)}
      >
        <span class={compactRow}>
          {#if isHarnessKey(line.provider)}
            <ProviderMark name={line.provider} size={16} />
          {/if}
          <strong>{line.label}</strong>
          {#if line.series.label !== 'Weekly'}
            <span class={muted}>{line.series.label}</span>
          {/if}
          <strong class={number}
            >{pct(line.series.currentPercent)}
            {#if p && p.used < 100}
              → {pct(p.demand)}
            {/if}</strong
          >
        </span>
        <span class={compactRow}>
          <span class={muted} title={deadline?.countdown}>{deadline?.label ?? 'Reset unknown'}</span>
        </span>
        <strong class={line.series.blocked || (p && p.demand > 100) ? warn : css({ color: 'ink', fontSize: 'body' })}
          >{outlook(line)}</strong
        >
      </button>
    {/each}
  </div>
  <details class={cx(muted, css({ mt: '2', fontSize: 'bodySm' }))}>
    <summary class={css({ cursor: 'pointer', w: 'fit-content' })}>How the forecast works</summary>
    <p>
      Dashed lines extend the average pace of this cycle, up to seven days of selected history. Above 100% shows demand
      beyond the limit. Blank intervals have no readings. Time scales change at Now.
    </p>
    {#each layout.lines as line (line.provider)}
      {@const p = line.projection}
      {#if p && p.elapsed > 0}
        {@const short = line.series.last.group === '5h'}
        <p>
          {name(line)}
          · {(p.rate * (short ? DAY_MS / 24 : DAY_MS)).toFixed(1)} percentage points per {short ? 'hour' : 'day'} over
          {fmtMeasuredDuration(p.elapsed)}
          · Last read {at(p.start)}
        </p>
      {/if}
    {/each}
  </details>
</article>
